import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countVisibleChars, rawOffsetFromVisible, visibleUnits } from "../../src/core/text/offsets";
import { SourceRegistry } from "../../src/sources/registry";
import { loadPreferences } from "../../src/state/preferences";
import { AppStore } from "../../src/state/store";
import { registryService } from "../support/books-service";
import { DB, fileBlob, fingerprint, tally } from "./env";

/*
 * V4 beta.1 QA, the manual builder (docs/validation/V4_BETA1_QA.md): links made by hand through the store (pickLine, pickAnchor,
 * setRangeEnd, createFromDraft) on REAL lines of the official database, exported, and each exported record checked against the text:
 * the lines (1-based in the file), path_2, the type, the range, and the anchor — the generator's own count of visible characters up to
 * `start` and `end` (core/text/offsets.ts, the port of HtmlCharCounter) must give back the words that were chosen.
 *
 *   OTZARIA_DB=… BETA1_OUT=<folder> npx vitest run --config vitest.validation.config.ts tests/validation/beta1-manual.test.ts
 */
const OUT = process.env.BETA1_OUT;
// both books are the library's own (pninimToOtzaria), not Sefaria's: a link between two Sefaria books is refused (export/sefaria-both), and a quote in a title cannot be a file name
const COMMENTARY = "המאיר לארץ על ארצות החיים";
const BASE = "ארצות החיים";

describe.runIf(DB && OUT)("beta.1 QA: links made by hand, exported, checked against the text", () => {
  const before = DB ? fingerprint(DB) : "";
  const report: Record<string, unknown> = {};
  beforeAll(() => mkdirSync(OUT!, { recursive: true }));
  afterAll(() => {
    writeFileSync(join(OUT!, "manual.json"), JSON.stringify(report, null, 1));
    if (DB) expect(fingerprint(DB)).toBe(before);
  });

  it("40 word-anchored links and 12 ranges", async () => {
    const reg = new SourceRegistry();
    const store = new AppStore(registryService(reg), { save: () => undefined }, loadPreferences(null));
    await store.openFiles([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
    store.exportPurpose.value = "private";
    const find = (t: string) => [...store.books.value.values()].find((b) => b.title === t && b.origin !== "personal")!;
    const [comm, base] = [find(COMMENTARY), find(BASE)];
    await store.lines.load(comm.key, 0, 2400);
    await store.lines.load(base.key, 0, 760);
    const content = (key: string, from: number, to: number) => {
      const out: number[] = [];
      for (let i = from; i < to; i++) {
        const l = store.lines.peek(key, i);
        if (l && l.heading === null && l.existsInDb && l.anchorText.replace(/<[^>]*>/g, "").trim().length > 40) out.push(i);
      }
      return out;
    };
    // lines that carry markup are the interesting ones: the anchor's raw offset skips the tags
    // the file's source is the BASE: the generator keeps a word anchor only on the source of a commentary link (DH_ANCHOR_DIRECTION.md)
    const srcLines = content(base.key, 0, 760);
    const tagged = srcLines.filter((i) => /<[^>]+>|&[a-z]+;/.test(store.lines.peek(base.key, i)!.anchorText));
    const baseLines = content(comm.key, 0, 2400);
    const pickFrom = [...tagged.filter((_, i) => i % 7 === 0).slice(0, 25), ...srcLines.filter((_, i) => i % 23 === 0).slice(0, 15)];
    const made: { line: number; t: number; first: number; last: number; words: string }[] = [];
    for (const [n, line] of pickFrom.entries()) {
      const raw = store.lines.peek(base.key, line)!.anchorText;
      const units = visibleUnits(raw);
      const text = units.map((u) => raw.slice(u.start, u.end)).join("");
      // a word of the visible text, by its position among the words
      const words = [...text.matchAll(/\S+/g)];
      if (words.length < 4) continue;
      const w = words[(n * 3) % Math.min(words.length, 12)]!;
      const [vs, ve] = [w.index!, w.index! + w[0].length];
      const rawStart = rawOffsetFromVisible(raw, vs);
      const rawEnd = rawOffsetFromVisible(raw, ve);
      const t = baseLines[(n * 5) % baseLines.length]!;
      store.clearPicks();
      store.pickAnchor("source", base.key, line, { rawStart, rawEnd, text: w[0] });
      store.pickLine("target", comm.key, t);
      const link = store.createFromDraft();
      expect(link, `line ${line} → ${t}: not created: ${store.draftProblems.value.map((p) => `${p.code} ${p.message}`).join(" | ")} ${JSON.stringify(store.pick.source.value)}`).not.toBeNull();
      made.push({ line, t, first: vs, last: ve, words: w[0] });
    }
    // ranges on the target: lines t..t+2, no anchor
    const ranged: { line: number; t: number; e: number }[] = [];
    for (const line of srcLines.filter((l) => !pickFrom.includes(l)).slice(0, 12)) {
      const t = baseLines[(line * 3) % (baseLines.length - 5)]!;
      store.clearPicks();
      store.pickLine("source", base.key, line);
      store.pickLine("target", comm.key, t);
      expect(store.setRangeEnd("target", t + 2)).toBe(true);
      expect(store.createFromDraft(), `range ${line}`).not.toBeNull();
      ranged.push({ line, t, e: t + 2 });
    }
    expect(store.allLinks.value.length).toBe(made.length + ranged.length);

    // the same lines again, and the same two lines the other way round: refused (one equality rule, AGENTS section 3)
    store.clearPicks();
    store.pickAnchor("source", base.key, made[0]!.line, { rawStart: 0, rawEnd: 1, text: "x" });
    store.pickLine("target", comm.key, made[0]!.t);
    const again = store.createFromDraft();
    report["sameLinesAgainRefused"] = again === null;

    // the library has its own file for this book: the user confirms that the project's file is the new one (the export dialog's checkbox)
    store.dbLinks.confirmNewFile(BASE);
    const plan = (await store.exchange.prepareExport())!;
    report["plan"] = { files: plan.files.map((f) => `${f.name} ${f.records}`), heldBack: plan.heldBack.length, heldCodes: tally(plan.heldBack.flatMap((h) => h.problems.map((p) => p.code))), counts: plan.counts };
    const file = plan.files.find((f) => f.name === `${BASE}_links.json`);
    expect(file, "no file").toBeDefined();
    const recs = JSON.parse(file!.text) as Record<string, unknown>[];
    expect(recs.length).toBe(made.length + ranged.length);

    const problems: string[] = [];
    const types = new Map<string, number>();
    for (const m of made) {
      const rec = recs.find((r) => r["line_index_1"] === m.line + 1 && r["line_index_2"] === m.t + 1 && r["start"] !== undefined);
      if (!rec) {
        problems.push(`no anchored record for ${m.line}→${m.t}`);
        continue;
      }
      types.set(String(rec["Conection Type"]), (types.get(String(rec["Conection Type"])) ?? 0) + 1);
      if (rec["path_2"] !== `${COMMENTARY}.txt`) problems.push(`${m.line}: path_2 ${String(rec["path_2"])}`);
      const raw = store.lines.peek(base.key, m.line)!.anchorText;
      const [s, e] = [Number(rec["start"]), Number(rec["end"])];
      // what the generator does: the number of visible characters before `start` and `end`
      const [vs, ve] = [countVisibleChars(raw, s), countVisibleChars(raw, e)];
      const got = visibleUnits(raw).slice(vs, ve).map((u) => raw.slice(u.start, u.end)).join("");
      if (vs !== m.first || ve !== m.last || got !== m.words) problems.push(`${m.line}: anchor ${vs}-${ve} "${got}" expected ${m.first}-${m.last} "${m.words}"`);
    }
    for (const r of ranged) {
      const rec = recs.find((x) => x["line_index_1"] === r.line + 1 && x["line_index_2"] === r.t + 1 && x["start"] === undefined);
      if (!rec) problems.push(`no range record for ${r.line}→${r.t}`);
      else if (rec["line_index_2_end"] !== r.e + 1) problems.push(`${r.line}: range end ${String(rec["line_index_2_end"])} expected ${r.e + 1}`);
    }
    report["manual"] = { anchored: made.length, ranged: ranged.length, types: Object.fromEntries(types), problems };
    expect(problems).toEqual([]);
  }, 1_200_000);
});
