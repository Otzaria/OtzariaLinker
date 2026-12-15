import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SourceBook, SourceLine } from "../../src/core/books";
import type { BookRef, Link } from "../../src/core/links/model";
import type { LineFacts, ValidationContext } from "../../src/core/links/validate";
import { planExport } from "../../src/formats/links-json/export";
import { suggestionLinks } from "../../src/linking/approve";
import { decodeText } from "../../src/core/text/decode";
import { sourceTitleFromLinksFileName, titleFromPath2 } from "../../src/core/links/titles";
import { parseLinksJson } from "../../src/formats/links-json/parse";
import type { Suggestion } from "../../src/linking/automatic";
import type { PatternOptions } from "../../src/linking/automatic/pattern";
import { linePairKey, mergeSuggestions, type MergeItem } from "../../src/linking/merge";
import { planMaxLink } from "../../src/linking/plan";
import { SourceRegistry } from "../../src/sources/registry";
import { citationsJob } from "../../src/workers/citations-job";
import { engineJob } from "../../src/workers/engine-job";
import { maxlinkJob } from "../../src/workers/maxlink-job";
import { DB, fileBlob, fingerprint, gitBlobs, gitFiles, LIBRARY, oracle, tally, tmpDir, cleanupTmp } from "./env";

/*
 * V4 beta.1 QA (docs/validation/V4_BETA1_QA.md): the automatic engines on REAL pairs of the official database (and the library's
 * footnote books), every suggestion checked structurally, and a stratified sample (engine x confidence) written WITH the text of both
 * lines, to be judged by reading. Nothing is written to the database or the library; the output goes to BETA1_OUT only.
 *
 *   OTZARIA_DB=… OTZARIA_LIBRARY=… BETA1_OUT=<folder> npx vitest run --config vitest.validation.config.ts tests/validation/beta1-sample.test.ts
 *   BETA1_STRIDE      the pair sample's stride through each stratum (default 7919: pairs the main and the held-out samples do not hold)
 *   BETA1_PAIRS       pairs per run of the oracle (default 36)
 *   BETA1_CITE        the books the citations engine scans, ";" separated
 *   BETA1_PER         per engine and confidence: "certain:high:possible" sample sizes, e.g. "30:20:10" (default)
 *   BETA1_DETERMINISM how many pairs are run twice to compare the output (default 6)
 */
const OUT = process.env.BETA1_OUT;
const STRIDE = process.env.BETA1_STRIDE ?? "7919";
const PAIRS = process.env.BETA1_PAIRS ?? "36";
const CITE = (process.env.BETA1_CITE ?? "מסילת ישרים;ספר החינוך;משנה ברורה;ערוך השולחן;ספר המצוות לרמב\"ם;כוזרי;שערי תשובה לרבינו יונה;חובות הלבבות").split(";");
const PER = (process.env.BETA1_PER ?? "30:20:10").split(":").map(Number) as [number, number, number];
const DETERMINISM = Number(process.env.BETA1_DETERMINISM ?? 6);

interface Pair { commentary: number; base: number; origin: string; top: string; sefaria: boolean; gold: number; titles: [string, string]; lines: [number, number] }
type GoldRow = [number, string, number, number | null, number, number | null, boolean, number?];

const PATTERN_PAIRS: readonly { source: string; target: string; options: PatternOptions }[] = [
  { source: "מחצית השקל על אורח חיים", target: "מגן אברהם", options: { preset: "siman-seif-sk" } },
  { source: "מחצית השקל על אורח חיים", target: "מגן אברהם", options: { preset: "siman-seif-sk", position: "start", carry: true } },
  { source: "תוספות יום טוב על משנה ברכות", target: "משנה ברכות", options: { preset: "perek-mishna" } },
  { source: "לחם משנה על משנה תורה, הלכות שבת", target: "משנה תורה, הלכות שבת", options: { preset: "perek-halacha" } },
  { source: 'גליון הש"ס על ברכות', target: "ברכות", options: { preset: "daf" } },
  { source: "ביאור הלכה", target: "שולחן ערוך, אורח חיים", options: { preset: "siman-seif" } },
];
const MAXLINK_BOOKS = ["תוספות יום טוב על משנה ברכות", "ברטנורא על משנה ברכות", 'רש"י על בראשית'];

/** one record per suggestion, with the structural verdicts */
interface Row {
  engine: string;
  run: string;
  confidence: string;
  id: string;
  type: string;
  src: { book: string; line: number; end?: number };
  tgt: { book: string; line: number; end?: number };
  anchor?: { s: number; e?: number; label?: string };
  structural: string[];
  dbVerdict?: "agree" | "other" | "none";
  commentaryKey?: string;
  rules: string[];
  reasons: string[];
  warnings: string[];
  alternatives: number;
  /** merged suggestions only */
  engines?: string[];
}

const visible = (t: string): string =>
  t
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
const clip = (t: string, around: number | null, len = 260): string => {
  if (t.length <= len) return t;
  const at = around === null ? 0 : Math.max(0, Math.min(t.length - len, around - Math.floor(len / 3)));
  return `${at > 0 ? "…" : ""}${t.slice(at, at + len)}${at + len < t.length ? "…" : ""}`;
};
/** FNV-1a: a stable order for the draw */
function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

describe.runIf(DB && OUT)("beta.1 QA: the engines on real pairs, structural checks and a sample to read", () => {
  const before = DB ? fingerprint(DB) : "";
  let registry: SourceRegistry;
  let byId: Map<number, SourceBook>;
  const idOf = (key: string) => Number(key.slice(key.indexOf(":") + 1));
  const refOf = (b: SourceBook): BookRef => ({ key: b.key, title: b.title, origin: b.origin, ...(b.isBaseBook !== undefined && { isBaseBook: b.isBaseBook }) });
  const cache = new Map<string, SourceLine[]>();
  const regIds = new WeakMap<SourceRegistry, number>();
  let regCount = 0;
  const regId = (r: SourceRegistry): number => regIds.get(r) ?? (regIds.set(r, ++regCount), regCount);
  const rows: Row[] = [];
  /** the runs' suggestions in the sample's draw, kept with their registry (the library pairs have their own) */
  const pool: { row: Row; s: Suggestion; reg: SourceRegistry; commentary: string | null }[] = [];
  const meta: Record<string, unknown> = { errors: [] as string[] };
  const errors = meta["errors"] as string[];

  async function linesOf(reg: SourceRegistry, key: string): Promise<SourceLine[]> {
    const k = `${regId(reg)}:${key}`;
    let l = cache.get(k);
    if (!l) {
      l = await reg.lines(key, 0, Number.MAX_SAFE_INTEGER);
      if (cache.size > 4) cache.delete(cache.keys().next().value!);
      cache.set(k, l);
    }
    return l;
  }

  beforeAll(async () => {
    registry = new SourceRegistry();
    const opened = await registry.open([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
    byId = new Map(opened.sources[0]!.books.map((b) => [idOf(b.key), b]));
    mkdirSync(OUT!, { recursive: true });
  }, 600_000);
  afterAll(() => {
    cleanupTmp();
    expect(fingerprint(DB!)).toBe(before);
  });

  /** structural verdicts of one suggestion (empty = none). The generator drops a link to a heading line or past a book's end. */
  async function check(reg: SourceRegistry, s: Suggestion): Promise<string[]> {
    const bad: string[] = [];
    const [sl, tl] = [await linesOf(reg, s.source.book.key), await linesOf(reg, s.target.book.key)];
    const endOf = (x: { line: number; end?: number }) => x.end ?? x.line;
    for (const [name, side, ls] of [["source", s.source, sl], ["target", s.target, tl]] as const) {
      if (side.line < 0 || endOf(side) >= ls.length) bad.push(`${name}-out-of-range`);
      else {
        if (endOf(side) < side.line) bad.push(`${name}-end-before-start`);
        if (ls[side.line]!.heading !== null) bad.push(`${name}-is-heading`);
        if (!ls[side.line]!.existsInDb) bad.push(`${name}-line-not-in-db`);
      }
    }
    if (s.source.book.key === s.target.book.key && s.source.line === s.target.line) bad.push("self-link");
    if (s.anchor) {
      const line = sl[s.source.line];
      if (line) {
        const len = line.anchorText.length;
        if (s.anchor.rawStart < 0 || s.anchor.rawStart > len) bad.push("anchor-start-out-of-line");
        if (s.anchor.rawEnd !== undefined && (s.anchor.rawEnd > len || s.anchor.rawEnd <= s.anchor.rawStart)) bad.push("anchor-end-invalid");
      }
    }
    if (!s.heRef2) bad.push("empty-heRef2");
    if (!s.declaredType) bad.push("empty-type");
    return bad;
  }

  async function record(engine: string, run: string, reg: SourceRegistry, list: readonly Suggestion[], commentary: string | null, gold?: GoldRow[], bookOf?: (k: string) => number): Promise<void> {
    const seen = new Map<string, number>();
    for (const s of list) {
      const structural = await check(reg, s);
      const key = linePairKey(s);
      // two suggestions of one engine for the same two lines are one link twice (footnotes tell them apart by the anchor)
      const dupKey = engine === "footnotes" ? `${key}@${s.anchor?.rawStart}` : key;
      seen.set(dupKey, (seen.get(dupKey) ?? 0) + 1);
      if (seen.get(dupKey)! > 1) structural.push("duplicate-line-pair");
      let dbVerdict: Row["dbVerdict"];
      if (gold && commentary && bookOf) {
        const [c, o] = s.source.book.key === commentary ? [s.source, s.target] : [s.target, s.source];
        const mine = gold.filter((g) => g[1] === "COMMENTARY" && c.line >= g[2] && c.line <= (g[3] ?? g[2]));
        dbVerdict = mine.length === 0 ? "none" : mine.some((g) => g[4] <= (o.end ?? o.line) && (g[5] ?? g[4]) >= o.line) ? "agree" : "other";
      }
      const row: Row = {
        engine,
        run,
        confidence: s.confidence,
        id: s.id,
        type: s.declaredType,
        src: { book: s.source.book.title, line: s.source.line, ...(s.source.end !== undefined && { end: s.source.end }) },
        tgt: { book: s.target.book.title, line: s.target.line, ...(s.target.end !== undefined && { end: s.target.end }) },
        ...(s.anchor && { anchor: { s: s.anchor.rawStart, ...(s.anchor.rawEnd !== undefined && { e: s.anchor.rawEnd }), ...(s.anchor.label && { label: s.anchor.label }) } }),
        structural,
        ...(dbVerdict && { dbVerdict }),
        ...(commentary && { commentaryKey: commentary }),
        rules: [...s.rules],
        reasons: s.reasons.map((r) => r.text).slice(0, 3),
        warnings: s.warnings.map((r) => r.code),
        alternatives: s.alternatives.length,
      };
      rows.push(row);
      pool.push({ row, s, reg, commentary });
    }
  }

  it("headings and dibur-hamatchil on a fresh sample of commentary pairs (+ twice-run determinism)", async () => {
    const pairs = (JSON.parse(readFileSync(oracle("pairs", "pairs.json", PAIRS, "12000", "30000", "30", STRIDE), "utf8")) as { pairs: Pair[] }).pairs;
    meta["pairs"] = pairs.map((p) => `${p.titles[0]} → ${p.titles[1]} (${p.origin}, ${p.top}${p.sefaria ? ", sefaria" : ""}, gold ${p.gold})`);
    const q = join(tmpDir(), "gold-pairs.json");
    writeFileSync(q, JSON.stringify(pairs.map((p) => [p.commentary, p.base])));
    const gold = new Map((JSON.parse(readFileSync(oracle("gold", "gold.json", q), "utf8")) as { a: number; b: number | null; links: GoldRow[] }[]).map((g) => [`${g.a}:${g.b}`, g.links]));
    const det: Record<string, unknown>[] = [];
    let n = 0;
    for (const p of pairs) {
      const [c, b] = [byId.get(p.commentary)!, byId.get(p.base)!];
      for (const engine of ["headings", "dibur-hamatchil"] as const) {
        try {
          const t0 = performance.now();
          const r = await engineJob(registry, engine, refOf(c), refOf(b), {}, {});
          await record(engine, `${c.title} → ${b.title}`, registry, r.suggestions, c.key, gold.get(`${p.commentary}:${p.base}`) ?? [], idOf);
          if (n < DETERMINISM) {
            const again = await engineJob(registry, engine, refOf(c), refOf(b), {}, {});
            const same = JSON.stringify(r.suggestions) === JSON.stringify(again.suggestions) && JSON.stringify(r.notes) === JSON.stringify(again.notes) && JSON.stringify(r.unmatched) === JSON.stringify(again.unmatched);
            det.push({ engine, pair: `${c.title} → ${b.title}`, suggestions: r.suggestions.length, identicalTwice: same, ms: Math.round(performance.now() - t0) });
          }
        } catch (e) {
          errors.push(`${engine} ${c.title} → ${b.title}: ${String(e)}`);
        }
      }
      n++;
    }
    meta["determinism"] = det;
    expect(det.every((d) => d["identicalTwice"])).toBe(true);
  }, 3_600_000);

  it("pattern presets on real pairs", async () => {
    const byTitle = new Map([...byId.values()].filter((b) => b.origin !== "personal").map((b) => [b.title, b]));
    for (const p of PATTERN_PAIRS) {
      const [c, b] = [byTitle.get(p.source), byTitle.get(p.target)];
      if (!c || !b) {
        errors.push(`pattern: no ${p.source} / ${p.target}`);
        continue;
      }
      const r = await engineJob(registry, "pattern", refOf(c), refOf(b), p.options as Record<string, unknown>, {});
      await record("pattern", `${c.title} → ${b.title} ${JSON.stringify(p.options)}`, registry, r.suggestions, null);
    }
  }, 1_800_000);

  it("citations on whole books", async () => {
    const byTitle = new Map([...byId.values()].filter((b) => b.origin !== "personal").map((b) => [b.title, b]));
    for (const t of CITE) {
      const b = byTitle.get(t);
      if (!b) {
        errors.push(`citations: no book ${t}`);
        continue;
      }
      try {
        const r = await citationsJob(registry, refOf(b), {}, {});
        await record("citations", t, registry, r.suggestions, null);
      } catch (e) {
        errors.push(`citations ${t}: ${String(e)}`);
      }
    }
  }, 3_600_000);

  it("footnotes on library books with their notes book", async () => {
    if (!LIBRARY) return void errors.push("footnotes: no OTZARIA_LIBRARY");
    const sync = JSON.parse(readFileSync(join(LIBRARY, "manual_links_sync.json"), "utf8")) as { links_roots: { path: string; expected_state: string }[] };
    const roots = sync.links_roots.filter((r) => r.expected_state === "present").map((r) => r.path);
    const texts = gitFiles(LIBRARY, (p) => p.endsWith(".txt") && /\/ספרים\/אוצריא\//.test(p));
    const txtOf = (root: string, title: string) => texts.find((t) => t.path.startsWith(`${root.split("/")[0]}/`) && t.path.split("/").at(-1) === `${title}.txt`);
    const candidates: { main: (typeof texts)[number]; notes: (typeof texts)[number] }[] = [];
    for (const [f, bytes] of gitBlobs(LIBRARY, gitFiles(LIBRARY, (p) => p.endsWith("_links.json") && roots.some((r) => p.startsWith(`${r}/`))))) {
      const text = decodeText(bytes).text;
      if (!/"Conection Type"\s*:\s*"footnote/i.test(text)) continue;
      const recs = parseLinksJson(text).records.filter((r) => /^footnotes?$/i.test(r.connectionType.trim()));
      const byTarget = new Map<string, number>();
      for (const r of recs) byTarget.set(titleFromPath2(r.path_2), (byTarget.get(titleFromPath2(r.path_2)) ?? 0) + 1);
      const [target, n] = [...byTarget].sort((a, b) => b[1] - a[1])[0] ?? [];
      if (!target || !n || n < 20) continue;
      const root = roots.find((r) => f.path.startsWith(`${r}/`))!;
      const main = txtOf(root, sourceTitleFromLinksFileName(f.path)!);
      const notes = txtOf(root, target);
      if (main && notes) candidates.push({ main, notes });
    }
    meta["footnoteCandidates"] = candidates.length;
    const take = Math.min(24, candidates.length);
    const chosen = Array.from({ length: take }, (_, j) => candidates[Math.floor((j * candidates.length) / take)]!);
    for (const p of chosen) {
      const reg = new SourceRegistry();
      const blobs = [...gitBlobs(LIBRARY, [p.main, p.notes])].map(([f, b]) => ({ path: f.path.split("/").at(-1)!, blob: new Blob([new Uint8Array(b)]) }));
      const opened = await reg.open(blobs);
      const books = opened.sources.flatMap((s) => s.books);
      const main = books.find((b) => b.path === blobs[0]!.path)!;
      const notes = books.find((b) => b.path === blobs[1]!.path)!;
      try {
        const r = await engineJob(reg, "footnotes", refOf(main), refOf(notes), {}, {});
        await record("footnotes", `${main.title} → ${notes.title}`, reg, r.suggestions, null);
      } catch (e) {
        errors.push(`footnotes ${main.title}: ${String(e)}`);
      }
    }
  }, 1_800_000);

  it("max-link (merged) on three commentaries", async () => {
    const lib = [...byId.values()];
    const selected = MAXLINK_BOOKS.map((t) => lib.find((b) => b.title === t && b.origin !== "personal")?.key).filter((k): k is string => !!k);
    const plan = planMaxLink({ selected, library: lib });
    const res = await maxlinkJob(registry, plan.steps, {}, {});
    const byStep = new Map(plan.steps.map((s) => [s.id, s]));
    const items: MergeItem[] = res.items.flatMap((it) => (it.result?.suggestions ?? []).map((suggestion) => ({ suggestion, focus: byStep.get(it.stepId)!.source.key })));
    const db = new Set(res.dbLinkKeys);
    const merged = mergeSuggestions(items, { reference: db, existing: (s) => (db.has(linePairKey(s)) ? "db" : null) });
    meta["maxlink"] = { books: MAXLINK_BOOKS, steps: plan.steps.length, raw: items.length, merged: merged.suggestions.length, stats: merged.stats };
    // twice: merging is a function of the multiset of raw suggestions
    const again = mergeSuggestions([...items].reverse(), { reference: db, existing: (s) => (db.has(linePairKey(s)) ? "db" : null) });
    meta["maxlinkMergeOrderIndependent"] = JSON.stringify(merged.suggestions.map((s) => [s.id, s.confidence, s.source, s.target])) === JSON.stringify(again.suggestions.map((s) => [s.id, s.confidence, s.source, s.target]));
    const out: Suggestion[] = merged.suggestions;
    await record("maxlink", MAXLINK_BOOKS.join(" + "), registry, out, null);
    for (const x of pool.filter((p) => p.row.engine === "maxlink")) {
      const m = merged.suggestions.find((s) => s.id === x.s.id);
      if (m) x.row.engines = [...m.engines];
    }
  }, 3_600_000);

  it("the 'certain' suggestions of the commentary pairs, approved and exported for the library: written to export-ws2 (the library's validator reads them)", async () => {
    const runs = [...new Set(pool.filter((p) => (p.row.engine === "headings" || p.row.engine === "dibur-hamatchil") && p.reg === registry).map((p) => p.row.run))];
    const links: Link[] = [];
    const seen = new Set<string>();
    for (const run of runs)
      for (const p of pool.filter((x) => x.row.run === run && x.row.confidence === "certain" && x.row.structural.length === 0))
        for (const l of suggestionLinks(p.s, seen)) {
          const k = linePairKey(l);
          if (seen.has(k)) continue;
          seen.add(k);
          links.push(l);
        }
    const facts = new Map<string, readonly SourceLine[]>();
    for (const l of links) for (const b of [l.source.book, l.target.book]) if (!facts.has(b.key)) facts.set(b.key, await registry.lines(b.key, 0, Number.MAX_SAFE_INTEGER));
    const ctx = (purpose: "private" | "submission"): ValidationContext => ({
      line(book, index): LineFacts | undefined {
        const l = facts.get(book.key)?.[index];
        return l && { exists: l.existsInDb, heading: l.heading, anchorLength: l.anchorText.length };
      },
      lineCount: (book) => facts.get(book.key)?.length,
      purpose,
    });
    const out: Record<string, unknown> = { runs: runs.length, links: links.length };
    for (const purpose of ["submission", "private"] as const) {
      const plan = planExport(links, ctx(purpose));
      out[purpose] = { files: plan.files.length, written: plan.written.length, heldBack: plan.heldBack.length, warned: plan.warned.length, heldCodes: tally(plan.heldBack.flatMap((h) => h.problems.map((p) => p.code))), warnCodes: tally(plan.warned.flatMap((h) => h.problems.map((p) => p.code))) };
      for (const f of plan.files) {
        const p = join(OUT!, `export-ws2-${purpose}`, "links", f.name);
        mkdirSync(join(p, ".."), { recursive: true });
        writeFileSync(p, f.text);
      }
    }
    meta["approvedExport"] = out;
  }, 900_000);

  it("writes all.json (counts), and the sample with the text of both lines", async () => {
    // structural summary
    const summary: Record<string, Record<string, { n: number; structuralBad: number; dbAgree: number; dbOther: number; dbNone: number }>> = {};
    const badKinds: Record<string, number> = {};
    for (const r of rows) {
      const c = ((summary[r.engine] ??= {})[r.confidence] ??= { n: 0, structuralBad: 0, dbAgree: 0, dbOther: 0, dbNone: 0 });
      c.n++;
      if (r.structural.length) c.structuralBad++;
      for (const k of r.structural) badKinds[`${r.engine}/${r.confidence}/${k}`] = (badKinds[`${r.engine}/${r.confidence}/${k}`] ?? 0) + 1;
      if (r.dbVerdict === "agree") c.dbAgree++;
      else if (r.dbVerdict === "other") c.dbOther++;
      else if (r.dbVerdict === "none") c.dbNone++;
    }
    writeFileSync(join(OUT!, "summary.json"), JSON.stringify({ meta, summary, badKinds }, null, 1));
    writeFileSync(join(OUT!, "structural-bad.jsonl"), rows.filter((r) => r.structural.length).slice(0, 2000).map((r) => JSON.stringify(r)).join("\n"));

    // the draw: per engine and confidence, ordered by a hash of the id (stable); every engine is spread over its runs
    const sample: string[] = [];
    const levels = ["certain", "high", "possible"] as const;
    for (const engine of ["headings", "dibur-hamatchil", "footnotes", "citations", "pattern", "maxlink"]) {
      for (const [i, level] of levels.entries()) {
        const per = engine === "pattern" || engine === "maxlink" ? Math.ceil(PER[i]! * 0.7) : PER[i]!;
        const all = pool.filter((p) => p.row.engine === engine && p.row.confidence === level);
        const sorted = [...all].sort((a, b) => fnv(`${a.row.run}|${a.row.id}`) - fnv(`${b.row.run}|${b.row.id}`));
        // spread over runs: round-robin by run, in the hash order
        const byRun = new Map<string, typeof sorted>();
        for (const p of sorted) (byRun.get(p.row.run) ?? byRun.set(p.row.run, []).get(p.row.run)!).push(p);
        const picked: typeof sorted = [];
        const queues = [...byRun.values()];
        while (picked.length < per && queues.some((q) => q.length)) for (const q of queues) if (q.length && picked.length < per) picked.push(q.shift()!);
        for (const p of picked) {
          const { s, reg, row } = p;
          const at = async (key: string, i: number): Promise<SourceLine | undefined> => (await reg.lines(key, i, i))[0];
          const sLine = await at(s.source.book.key, s.source.line);
          const tLine = await at(s.target.book.key, s.target.line);
          const sText = visible(sLine?.anchorText ?? "");
          const tText = visible(tLine?.anchorText ?? "");
          const tEndText = s.target.end !== undefined && s.target.end > s.target.line ? visible((await at(s.target.book.key, s.target.end))?.anchorText ?? "") : undefined;
          const raw = sLine?.anchorText ?? "";
          const anchorWord = s.anchor ? visible(raw.slice(s.anchor.rawStart, s.anchor.rawEnd ?? s.anchor.rawStart + 40)) : undefined;
          const mSrc = s.matched?.source ? visible(raw.slice(s.matched.source.rawStart, s.matched.source.rawEnd)) : undefined;
          const tRaw = tLine?.anchorText ?? "";
          const mTgt = s.matched?.target ? visible(tRaw.slice(s.matched.target.rawStart, s.matched.target.rawEnd)) : undefined;
          const around = s.anchor ? visible(raw.slice(0, s.anchor.rawStart)).length : null;
          const aroundT = s.matched?.target ? visible(tRaw.slice(0, s.matched.target.rawStart)).length : null;
          sample.push(
            JSON.stringify({
              n: sample.length + 1,
              engine,
              confidence: level,
              run: row.run,
              id: row.id,
              type: s.declaredType,
              dbVerdict: row.dbVerdict ?? null,
              engines: row.engines ?? null,
              // the record direction (file source -> file target)
              source: { book: s.source.book.title, line: s.source.line + 1, ...(s.source.end !== undefined && { end: s.source.end + 1 }), heRef: sLine?.heRef ?? null, text: clip(sText, around) },
              target: { book: s.target.book.title, line: s.target.line + 1, ...(s.target.end !== undefined && { end: s.target.end + 1 }), heRef: tLine?.heRef ?? null, text: clip(tText, aroundT), ...(tEndText && { endText: clip(tEndText, 0, 120) }) },
              ...(anchorWord && { anchorWords: anchorWord }),
              ...(mSrc && { matchedSource: clip(mSrc, 0, 120) }),
              ...(mTgt && { matchedTarget: clip(mTgt, 0, 120) }),
              heRef2: s.heRef2,
              reasons: row.reasons,
              rules: row.rules,
              alternatives: row.alternatives,
            }),
          );
        }
      }
    }
    writeFileSync(join(OUT!, "sample.jsonl"), sample.join("\n"));
    appendFileSync(join(OUT!, "log.txt"), `sample ${sample.length} of ${rows.length} suggestions\n`);
    expect(errors).toEqual([]);
  }, 1_800_000);
});
