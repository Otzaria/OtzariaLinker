import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import type { BookRef } from "../../../../src/core/links/model";
import { visibleUnits } from "../../../../src/core/text/offsets";
import { SourceRegistry } from "../../../../src/sources/registry";
import { citationsJob } from "../../../../src/workers/citations-job";
import { fileBlob } from "./file-blob";

/*
 * A spot check for a HUMAN to judge (issue #23, stabilisation round of 2026-12-15): random suggestions of the citations engine, each with the
 * words it anchored on in the source line, the label the engine gave the target, and the target line as the database holds it. Nothing is
 * judged here and no threshold is checked: the reader of SPOT_OUT decides whether the anchored words really cite that place and the target
 * line really is that place. The database is opened read-only (a file-backed Blob), as in real-db.local.test.ts:
 *   OTZARIA_DB=C:/ProgramData/otzaria/books/seforim.db SPOT_OUT=<file.json> [SPOT_SEED=…] [SPOT_BOOKS=60] [SPOT_CERTAIN=220] [SPOT_HIGH=80] \
 *     npx vitest run tests/integration/linking/citations/spot-check.local.test.ts
 * Books: SPOT_BOOKS random books of 200–6000 lines (smallest sha1(seed + title)); suggestions: SPOT_CERTAIN certain and SPOT_HIGH high ones,
 * the smallest sha1(seed + book + source line + anchor + target).
 */
const DB = process.env.OTZARIA_DB;
const OUT = process.env.SPOT_OUT;
const SEED = process.env.SPOT_SEED ?? "stab-c-2026-12-15";
const sha = (t: string) => createHash("sha1").update(`${SEED}:${t}`).digest("hex");
const strip = (html: string): string => visibleUnits(html).map((u) => html.slice(u.start, u.end)).join("");

describe.runIf(DB && OUT)("citations spot check (read-only)", () => {
  it("writes a random sample of suggestions with their source and target lines", async () => {
    const reg = new SourceRegistry();
    const opened = await reg.open([{ path: "seforim.db", blob: fileBlob(DB!) }]);
    const all = opened.sources[0]!.books;
    const pool = all.filter((b) => (b.lineCount ?? 0) >= 200 && (b.lineCount ?? 0) <= 6000).sort((a, b) => (sha(a.title) < sha(b.title) ? -1 : 1));
    const picked = pool.slice(0, Number(process.env.SPOT_BOOKS ?? 60));
    const rows: { book: string; level: string; key: string; line: number; at: [number, number] | null; target: BookRef; tline: number; tend: number | undefined; label: string; rules: readonly string[]; src: string }[] = [];
    for (const b of picked) {
      const r = await citationsJob(reg, { key: b.key, title: b.title, origin: b.origin }, {}, {});
      const lines = new Map((await reg.lines(b.key, 0, Number.MAX_SAFE_INTEGER)).map((l) => [l.index, l.anchorText] as const));
      process.stderr.write(`${new Date().toISOString()} ${b.title}: ${r.suggestions.length} suggestions\n`);
      for (const s of r.suggestions) {
        if (s.confidence !== "certain" && s.confidence !== "high") continue;
        const html = lines.get(s.source.line) ?? "";
        const units = visibleUnits(html);
        // the id names the cited span (raw offsets in the line) also when no anchor is written (a Sefaria book on either side)
        const m = /@(\d+)-(\d+)>/.exec(s.id);
        const a = s.anchor ?? (m ? { rawStart: Number(m[1]), rawEnd: Number(m[2]) } : undefined);
        // raw offsets → visible words: the units whose raw span lies inside [rawStart, rawEnd)
        const words = a ? units.filter((u) => u.start >= a.rawStart && u.end <= (a.rawEnd ?? a.rawStart)).map((u) => html.slice(u.start, u.end)).join("") : "";
        const before = a ? units.filter((u) => u.end <= a.rawStart).map((u) => html.slice(u.start, u.end)).join("").slice(-90) : strip(html).slice(0, 70);
        const after = a ? units.filter((u) => u.start >= (a.rawEnd ?? a.rawStart)).map((u) => html.slice(u.start, u.end)).join("").slice(0, 40) : "";
        rows.push({ book: b.title, level: s.confidence, key: sha(`${b.title}|${s.id}`), line: s.source.line, at: a ? [a.rawStart, a.rawEnd ?? a.rawStart] : null, target: s.target.book, tline: s.target.line, tend: s.target.end, label: s.heRef2, rules: s.rules, src: `${before}«${words}»${after}` });
      }
    }
    const take = (level: string, n: number) => rows.filter((x) => x.level === level).sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, n);
    const sample = [...take("certain", Number(process.env.SPOT_CERTAIN ?? 220)), ...take("high", Number(process.env.SPOT_HIGH ?? 80))];
    const out: unknown[] = [];
    for (const x of sample) {
      const tl = (await reg.lines(x.target.key, x.tline, x.tend ?? x.tline)) ?? [];
      const first = tl[0];
      out.push({
        book: x.book, level: x.level, line: x.line, src: x.src, label: x.label, rules: x.rules.slice(0, 3),
        target: x.target.title, tline: x.tline, tend: x.tend,
        // the target as the database holds it: the heRef of its first line (the place it IS) and the start of its text
        tRef: first?.heRef ?? null, tText: strip(first?.text ?? "").slice(0, 90), tHeading: first?.heading ?? null,
        tLast: tl.length > 1 ? tl.at(-1)!.heRef ?? null : undefined,
      });
    }
    writeFileSync(OUT!, JSON.stringify({ seed: SEED, books: picked.map((b) => b.title), suggestions: rows.length, sampled: out.length, items: out }, null, 1));
    console.log(`books ${picked.length}, certain/high suggestions ${rows.length}, sampled ${out.length}`);
  }, 3_600_000);
});
