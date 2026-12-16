import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { SourceBook, SourceLine } from "../../src/core/books";
import type { BookRef } from "../../src/core/links/model";
import { visibleUnits } from "../../src/core/text/offsets";
import type { Suggestion } from "../../src/linking/automatic";
import type { PatternOptions } from "../../src/linking/automatic/pattern";
import { SourceRegistry } from "../../src/sources/registry";
import { citationsJob } from "../../src/workers/citations-job";
import { engineJob } from "../../src/workers/engine-job";
import { DB, fileBlob, fingerprint } from "./env";

/*
 * V4 precision re-sample (docs/validation/V4_PRECISION_RESAMPLE.md): an independent, narrow sample of the "certain" and "high"
 * suggestions of the pattern and citations engines, on a NEW seed and on books/pairs the earlier rounds did not read. The output is two
 * files per engine: `<engine>.judge.jsonl` (what a reader needs: the source line around the reference, the place the engine chose, the
 * target line as the database holds it, NO confidence and NO rule) and `<engine>.key.jsonl` (n → tier, rules, run), so a judge reads
 * blind to the tier. The database is opened read-only (a file-backed Blob); its fingerprint is compared before and after.
 *
 *   OTZARIA_DB=<seforim.db> RESAMPLE_OUT=<folder> RESAMPLE=citations|pattern [RESAMPLE_SEED=…] \
 *     npx vitest run --config vitest.validation.config.ts tests/validation/precision-resample.test.ts
 *   RESAMPLE_BOOKS   citations: books of 200-6000 lines (default 36) + RESAMPLE_BIG books of 6000-16000 lines (default 4)
 *   RESAMPLE_N       "certain:high" sizes of the sample per engine (default "90:40")
 *   RESAMPLE_MODE    "rr" (default): round-robin over the runs, plus a few "targeted" per rare rule set, so every book/pair is read;
 *                    "prop": a plain random draw over everything the engine produced (every suggestion equally likely), no extras,
 *                    for a rate that weighs a book by its size
 */
const OUT = process.env.RESAMPLE_OUT;
const WHICH = process.env.RESAMPLE ?? "";
const SEED = process.env.RESAMPLE_SEED ?? "resample-2026-12-15-r3";
const OLD_SEED = "stab-c-2026-12-15"; // the seed of tests/integration/linking/citations/spot-check.local.test.ts: its 60 books are skipped
const MODE = process.env.RESAMPLE_MODE ?? "rr";
const [N_CERTAIN, N_HIGH] = (process.env.RESAMPLE_N ?? "90:40").split(":").map(Number) as [number, number];
const sha = (seed: string, t: string) => createHash("sha1").update(`${seed}:${t}`).digest("hex");

const PATTERN_PAIRS: readonly { source: string; target: string; options: PatternOptions }[] = [
  { source: "טורי זהב על שולחן ערוך אורח חיים", target: "שולחן ערוך, אורח חיים", options: { preset: "siman-seif" } },
  { source: "שפתי כהן על שולחן ערוך יורה דעה", target: "שולחן ערוך, יורה דעה", options: { preset: "siman-seif" } },
  { source: "באר היטב אורח חיים", target: "שולחן ערוך, אורח חיים", options: { preset: "siman-seif" } },
  { source: "פתחי תשובה על שולחן ערוך אבן העזר", target: "שולחן ערוך, אבן העזר", options: { preset: "siman-seif" } },
  { source: "שער הציון", target: "משנה ברורה", options: { preset: "siman-seif-sk" } },
  { source: "משנה ברורה", target: "שולחן ערוך, אורח חיים", options: { preset: "siman-seif" } },
  { source: "נתיבות המשפט, ביאורים על שולחן ערוך חושן משפט", target: "שולחן ערוך, חושן משפט", options: { preset: "siman-seif" } },
  { source: "באר הגולה על שולחן ערוך יורה דעה", target: "שולחן ערוך, יורה דעה", options: { preset: "siman-seif" } },
  { source: "פלתי על שולחן ערוך יורה דעה", target: "שולחן ערוך, יורה דעה", options: { preset: "siman-seif" } },
  { source: "תוספות יום טוב על משנה שבת", target: "משנה שבת", options: { preset: "perek-mishna" } },
  { source: "תוספות יום טוב על משנה כתובות", target: "משנה כתובות", options: { preset: "perek-mishna" } },
  { source: "כסף משנה על משנה תורה, הלכות שבת", target: "משנה תורה, הלכות שבת", options: { preset: "perek-halacha" } },
  { source: "מגיד משנה על משנה תורה, הלכות מכירה", target: "משנה תורה, הלכות מכירה", options: { preset: "perek-halacha" } },
  { source: "משנה למלך על משנה תורה, הלכות אישות", target: "משנה תורה, הלכות אישות", options: { preset: "perek-halacha" } },
  { source: 'גליון הש"ס על שבת', target: "שבת", options: { preset: "daf" } },
];

interface Item {
  engine: "pattern" | "citations";
  run: string;
  s: Suggestion;
  stratum: string;
  /** the source line (anchorText) and the visible-text context of the cited words */
  src: string;
  sRef: string | null;
  tRef: string | null;
  tText: string;
  tHeading: string | null;
  tLast: string | null;
}

const strip = (html: string): string =>
  visibleUnits(html)
    .map((u) => html.slice(u.start, u.end))
    .join("");

/** the source line with the cited span in «», 100 visible chars before and 50 after */
function context(html: string, s: Suggestion): string {
  const units = visibleUnits(html);
  const m = /[@](\d+)-(\d+)>/.exec(s.id);
  const m2 = /[@](\d+)>/.exec(s.id);
  const a = s.anchor ?? (m ? { rawStart: Number(m[1]), rawEnd: Number(m[2]) } : m2 ? { rawStart: Number(m2[1]), rawEnd: undefined } : undefined);
  if (!a) return strip(html).slice(0, 160);
  const end = a.rawEnd ?? a.rawStart + 14;
  const pick = (f: (u: { start: number; end: number }) => boolean) =>
    units
      .filter(f)
      .map((u) => html.slice(u.start, u.end))
      .join("");
  const before = pick((u) => u.end <= a.rawStart).slice(-110);
  const words = pick((u) => u.start >= a.rawStart && u.end <= end);
  const after = pick((u) => u.start >= end).slice(0, 60);
  return `${before}«${words}»${after}`;
}

describe.runIf(DB && OUT && WHICH)("precision re-sample (read-only)", () => {
  const before = DB ? fingerprint(DB) : "";
  afterAll(() => {
    expect(fingerprint(DB!)).toBe(before);
  });

  async function open(): Promise<{ reg: SourceRegistry; books: SourceBook[] }> {
    const reg = new SourceRegistry();
    const opened = await reg.open([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
    return { reg, books: opened.sources[0]!.books };
  }
  const refOf = (b: SourceBook): BookRef => ({ key: b.key, title: b.title, origin: b.origin, ...(b.isBaseBook !== undefined && { isBaseBook: b.isBaseBook }) });

  async function describeItem(reg: SourceRegistry, engine: Item["engine"], run: string, s: Suggestion, lines: Map<number, string>, stratum: string): Promise<Item> {
    const tl = (await reg.lines(s.target.book.key, s.target.line, s.target.end ?? s.target.line)) ?? [];
    const first = tl[0];
    const sRef = ((await reg.lines(s.source.book.key, s.source.line, s.source.line)) ?? [])[0]?.heRef ?? null;
    return {
      engine,
      run,
      s,
      stratum,
      sRef,
      src: context(lines.get(s.source.line) ?? "", s),
      tRef: first?.heRef ?? null,
      tText: strip(first?.text ?? "").slice(0, 170),
      tHeading: first?.heading != null ? String(first.heading) : null,
      tLast: tl.length > 1 ? (tl.at(-1)!.heRef ?? null) : null,
    };
  }

  /**
   * The draw: sorted by a hash (stable), round-robin over runs (so one big book does not take the sample), per tier; then a few more
   * for every (tier, rule-set) the proportional draw left with fewer than 3, marked "targeted" (reported apart).
   */
  function draw(pool: { run: string; s: Suggestion }[]): { run: string; s: Suggestion; stratum: string }[] {
    const out: { run: string; s: Suggestion; stratum: string }[] = [];
    const chosen = new Set<string>();
    const key = (p: { run: string; s: Suggestion }) => `${p.run}|${p.s.id}`;
    for (const [tier, n] of [["certain", N_CERTAIN], ["high", N_HIGH]] as const) {
      const all = pool.filter((p) => p.s.confidence === tier).sort((a, b) => (sha(SEED, key(a)) < sha(SEED, key(b)) ? -1 : 1));
      const byRun = new Map<string, typeof all>();
      for (const p of all) (byRun.get(p.run) ?? byRun.set(p.run, []).get(p.run)!).push(p);
      // "prop": one queue, the hash order itself
      const queues = MODE === "prop" ? [all] : [...byRun.values()];
      let k = 0;
      while (k < n && queues.some((q) => q.length))
        for (const q of queues)
          if (q.length && k < n) {
            const p = q.shift()!;
            out.push({ ...p, stratum: MODE === "prop" ? "random" : "round-robin" });
            chosen.add(key(p));
            k++;
          }
    }
    const ruleKey = (p: { s: Suggestion }) => `${p.s.confidence}|${[...p.s.rules].filter((r) => !/^(pattern|citations)\.(tree|line|chapter-line|preset\.)/.test(r)).sort().join("+") || "-"}`;
    const have = new Map<string, number>();
    for (const o of out) have.set(ruleKey(o), (have.get(ruleKey(o)) ?? 0) + 1);
    const groups = new Map<string, typeof pool>();
    for (const p of pool) (groups.get(ruleKey(p)) ?? groups.set(ruleKey(p), []).get(ruleKey(p))!).push(p);
    let extras = 0;
    if (MODE === "prop") return out;
    for (const [rk, ps] of [...groups].sort((a, b) => a[1].length - b[1].length)) {
      const need = 3 - (have.get(rk) ?? 0);
      if (need <= 0 || extras >= 30) continue;
      for (const p of ps.filter((x) => !chosen.has(key(x))).sort((a, b) => (sha(SEED, key(a)) < sha(SEED, key(b)) ? -1 : 1)).slice(0, need)) {
        out.push({ ...p, stratum: "targeted" });
        chosen.add(key(p));
        extras++;
      }
    }
    return out;
  }

  function write(engine: string, items: Item[], extra: Record<string, unknown>): void {
    mkdirSync(OUT!, { recursive: true });
    // the order the judge reads: by a hash, so neither the tier nor the run is visible in the sequence
    const order = [...items].sort((a, b) => (sha(SEED, `ord|${a.run}|${a.s.id}`) < sha(SEED, `ord|${b.run}|${b.s.id}`) ? -1 : 1));
    const judge: string[] = [];
    const keyed: string[] = [];
    order.forEach((it, i) => {
      const n = i + 1;
      judge.push(
        JSON.stringify({
          n,
          src: it.src,
          srcBook: it.s.source.book.title,
          srcLine: it.s.source.line + 1,
          srcRef: it.sRef,
          chose: it.s.heRef2,
          tgtBook: it.s.target.book.title,
          tgtLine: it.s.target.line + 1,
          ...(it.s.target.end !== undefined && { tgtEnd: it.s.target.end + 1 }),
          tgtRef: it.tRef,
          ...(it.tLast && { tgtLastRef: it.tLast }),
          tgtText: it.tText,
          ...(engine === "pattern" && { read: it.s.reasons[0]?.text }),
          type: it.s.declaredType,
        }),
      );
      keyed.push(JSON.stringify({ n, engine, stratum: it.stratum, tier: it.s.confidence, run: it.run, id: it.s.id, rules: it.s.rules, score: it.s.score, warnings: it.s.warnings.map((w) => w.code) }));
    });
    writeFileSync(join(OUT!, `${engine}.judge.jsonl`), judge.join("\n"));
    writeFileSync(join(OUT!, `${engine}.key.jsonl`), keyed.join("\n"));
    writeFileSync(join(OUT!, `${engine}.summary.json`), JSON.stringify({ seed: SEED, sampled: items.length, ...extra }, null, 1));
  }

  it.runIf(WHICH === "citations")(
    "citations: random books the spot check did not read, certain and high",
    async () => {
      const { reg, books } = await open();
      const inRange = (lo: number, hi: number) => books.filter((b) => (b.lineCount ?? 0) >= lo && (b.lineCount ?? 0) <= hi && b.origin !== "personal");
      const old = new Set(inRange(200, 6000).sort((a, b) => (sha(OLD_SEED, a.title) < sha(OLD_SEED, b.title) ? -1 : 1)).slice(0, 60).map((b) => b.title));
      const byNew = (xs: SourceBook[]) => xs.filter((b) => !old.has(b.title)).sort((a, b) => (sha(SEED, a.title) < sha(SEED, b.title) ? -1 : 1));
      const picked = [...byNew(inRange(200, 6000)).slice(0, Number(process.env.RESAMPLE_BOOKS ?? 36)), ...byNew(inRange(6001, 16000)).slice(0, Number(process.env.RESAMPLE_BIG ?? 4))];
      const pool: { run: string; s: Suggestion }[] = [];
      const lineCache = new Map<string, Map<number, string>>();
      const perBook: Record<string, Record<string, number>> = {};
      const ruleCount: Record<string, number> = {};
      for (const b of picked) {
        const t0 = performance.now();
        const r = await citationsJob(reg, refOf(b), {}, {});
        const lines = new Map((await reg.lines(b.key, 0, Number.MAX_SAFE_INTEGER)).map((l: SourceLine) => [l.index, l.anchorText] as const));
        lineCache.set(b.key, lines);
        const c: Record<string, number> = {};
        for (const s of r.suggestions) {
          c[s.confidence] = (c[s.confidence] ?? 0) + 1;
          if (s.confidence === "certain" || s.confidence === "high") {
            pool.push({ run: b.title, s });
            for (const rule of s.rules) ruleCount[`${s.confidence}|${rule}`] = (ruleCount[`${s.confidence}|${rule}`] ?? 0) + 1;
          }
        }
        perBook[`${b.title} (${b.lineCount})`] = c;
        process.stderr.write(`${new Date().toISOString()} ${b.title}: ${r.suggestions.length} suggestions, ${Math.round(performance.now() - t0)} ms\n`);
      }
      const drawn = draw(pool);
      const items: Item[] = [];
      for (const d of drawn) items.push(await describeItem(reg, "citations", d.run, d.s, lineCache.get(d.s.source.book.key)!, d.stratum));
      write("citations", items, {
        books: picked.map((b) => `${b.title} (${b.lineCount})`),
        skippedOldBooks: old.size,
        pool: { certain: pool.filter((p) => p.s.confidence === "certain").length, high: pool.filter((p) => p.s.confidence === "high").length },
        perBook,
        ruleCount,
      });
      expect(items.length).toBeGreaterThan(0);
    },
    3_600_000,
  );

  it.runIf(WHICH === "pattern")(
    "pattern: commentary pairs the earlier rounds did not read, certain and high",
    async () => {
      const { reg, books } = await open();
      const byTitle = new Map(books.filter((b) => b.origin !== "personal").map((b) => [b.title, b]));
      const pool: { run: string; s: Suggestion }[] = [];
      const lineCache = new Map<string, Map<number, string>>();
      const perPair: Record<string, Record<string, number>> = {};
      const ruleCount: Record<string, number> = {};
      const missing: string[] = [];
      for (const p of PATTERN_PAIRS) {
        const [c, b] = [byTitle.get(p.source), byTitle.get(p.target)];
        if (!c || !b) {
          missing.push(`${p.source} → ${p.target}`);
          continue;
        }
        const run = `${c.title} → ${b.title} ${JSON.stringify(p.options)}`;
        const t0 = performance.now();
        const r = await engineJob(reg, "pattern", refOf(c), refOf(b), p.options as Record<string, unknown>, {});
        lineCache.set(c.key, new Map((await reg.lines(c.key, 0, Number.MAX_SAFE_INTEGER)).map((l: SourceLine) => [l.index, l.anchorText] as const)));
        const cnt: Record<string, number> = {};
        for (const s of r.suggestions) {
          cnt[s.confidence] = (cnt[s.confidence] ?? 0) + 1;
          if (s.confidence === "certain" || s.confidence === "high") {
            pool.push({ run, s });
            for (const rule of s.rules) ruleCount[`${s.confidence}|${rule}`] = (ruleCount[`${s.confidence}|${rule}`] ?? 0) + 1;
          }
        }
        perPair[run] = cnt;
        process.stderr.write(`${new Date().toISOString()} ${run}: ${r.suggestions.length} suggestions ${JSON.stringify(cnt)}, ${Math.round(performance.now() - t0)} ms\n`);
      }
      const drawn = draw(pool);
      const items: Item[] = [];
      for (const d of drawn) items.push(await describeItem(reg, "pattern", d.run, d.s, lineCache.get(d.s.source.book.key)!, d.stratum));
      write("pattern", items, { missing, pool: { certain: pool.filter((p) => p.s.confidence === "certain").length, high: pool.filter((p) => p.s.confidence === "high").length }, perPair, ruleCount });
      expect(items.length).toBeGreaterThan(0);
    },
    3_600_000,
  );
});
