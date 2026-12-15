import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Link } from "../../src/core/links/model";
import { visibleUnits } from "../../src/core/text/offsets";
import { SourceRegistry } from "../../src/sources/registry";
import { loadPreferences } from "../../src/state/preferences";
import { suggestionIdOfLink } from "../../src/state/suggestions";
import { AppStore } from "../../src/state/store";
import { registryService } from "../support/books-service";
import { DB, fileBlob, fingerprint } from "./env";

/*
 * V4 precision re-sample, the GROUP APPROVAL path (docs/validation/V4_PRECISION_RESAMPLE.md): the real AppStore on the real database
 * (read-only), a run of the pattern or citations engine on a real book or pair, then exactly what the button "אישור כל הוודאיות" does
 * (`approve(pendingAtLeast("certain"))`), then the export for both purposes through the same `prepareExport` the dialog uses.
 * Per run it checks and records:
 *   - every approved link came from a suggestion of tier "certain" (nothing rides along) and the count equals the preview;
 *   - what the bulk dialog's DEFAULT (certain + high, BULK_DEFAULT_LEVELS) would have approved instead;
 *   - the written links: type, direction (the source book owns the record), the anchor lies on visible-unit boundaries of the
 *     source line and covers a non-empty visible text, and the held-back / warned problems by code (validateExport);
 *   - the file records themselves parse as JSON with the generator's keys.
 * Output: `approve.json` (the numbers) and `approve-links.jsonl` (one row per approved suggestion: books, 1-based lines, rules) so the
 * rows a judge marked wrong can be matched to what a group approval would write.
 *
 * RESAMPLE_LIBRARY=<clone of otzaria-library> makes the run load the book's REAL `<title>_links.json` from that clone (read-only, the way the
 * user does before an export) when it has one; then the export is no longer held for "library file not loaded", and the file it writes is
 * compared with the library's: every record that was there must be unchanged, and only new records may be added.
 *   OTZARIA_DB=<seforim.db> RESAMPLE_OUT=<folder> RESAMPLE_APPROVE=1 \
 *     npx vitest run --config vitest.validation.config.ts tests/validation/precision-resample-approve.test.ts
 */
const OUT = process.env.RESAMPLE_OUT;
const ON = process.env.RESAMPLE_APPROVE;
const LIBRARY = process.env.RESAMPLE_LIBRARY;

/** "<title>_links.json" files of the library clone, by title (the `links` folders, to a small depth) */
function libraryLinkFiles(root: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string, depth: number) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name.endsWith("_links.json")) found.set(name.slice(0, -"_links.json".length), path);
      else if (depth < 3 && !name.startsWith(".") && statSync(path).isDirectory()) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

type Run = { kind: "pattern"; source: string; target: string; options: Record<string, unknown> } | { kind: "citations"; source: string };
const RUNS: readonly Run[] = [
  { kind: "pattern", source: "נתיבות המשפט, ביאורים על שולחן ערוך חושן משפט", target: "שולחן ערוך, חושן משפט", options: { preset: "siman-seif" } },
  { kind: "pattern", source: "כסף משנה על משנה תורה, הלכות שבת", target: "משנה תורה, הלכות שבת", options: { preset: "perek-halacha" } },
  { kind: "pattern", source: "שפתי כהן על שולחן ערוך יורה דעה", target: "שולחן ערוך, יורה דעה", options: { preset: "siman-seif" } },
  { kind: "pattern", source: "שער הציון", target: "משנה ברורה", options: { preset: "siman-seif-sk" } },
  { kind: "citations", source: "הגדה של פסח עדות המזרח" },
  { kind: "citations", source: "קרית מלך רב" },
  { kind: "citations", source: "ויקרא אברהם" },
];

describe.runIf(DB && OUT && ON)("precision re-sample: group approval (read-only)", () => {
  const before = DB ? fingerprint(DB) : "";
  afterAll(() => {
    expect(fingerprint(DB!)).toBe(before);
  });

  it("approving every certain suggestion writes only certain suggestions, in a valid export", { timeout: 3 * 3600_000 }, async () => {
    mkdirSync(OUT!, { recursive: true });
    let reg = new SourceRegistry();
    // a fresh store per run: the links and the loaded library files of one run never leak into the next
    const fresh = async () => {
      reg = new SourceRegistry();
      const s = new AppStore(registryService(reg), { save: () => {} }, loadPreferences(null));
      await s.openFiles([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
      return s;
    };
    let store = await fresh();
    const keyOf = (title: string) => {
      const b = [...store.books.value.values()].find((x) => x.title === title);
      if (!b) throw new Error(`book not found: ${title}`);
      return b.key;
    };
    const report: unknown[] = [];
    const rows: string[] = [];

    // the export holds a book whose library links file is not loaded when the database says the book has links of its own
    // (export/library-file-not-loaded), and every link between two Sefaria books (export/sefaria-both). To see the links a group
    // approval really WRITES, also run books of the library with neither mark: the flags of every run are in the report.
    const flags = (title: string) => {
      const b = [...store.books.value.values()].find((x) => x.title === title);
      return b ? `${b.origin}${b.hasSourceLinks ? ", has source links" : ""}` : "not found";
    };
    const libFiles = LIBRARY ? libraryLinkFiles(LIBRARY) : new Map<string, string>();
    const extra: Run[] = (process.env.RESAMPLE_APPROVE_BOOKS ?? "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((source) => ({ kind: "citations", source }));

    for (const r of [...RUNS, ...extra]) {
      store = await fresh();
      const label = r.kind === "pattern" ? `${r.source} → ${r.target}` : `citations: ${r.source}`;
      const libPath = libFiles.get(r.source);
      const original: string | undefined = libPath ? readFileSync(libPath, "utf8") : undefined;
      if (original !== undefined) await store.exchange.importLinksFile(`${r.source}_links.json`, original);
      const originalRecords = original !== undefined ? (JSON.parse(original) as Record<string, unknown>[]) : undefined;
      const ok = r.kind === "pattern" ? await store.suggestions.runEngine("pattern", keyOf(r.source), keyOf(r.target), r.options) : await store.suggestions.runCitations(keyOf(r.source));
      expect(ok, label).toBe(true);
      const run = store.suggestions.run.value!;
      const sugs = run.result.suggestions;
      const byTier: Record<string, number> = {};
      for (const s of sugs) byTier[s.confidence] = (byTier[s.confidence] ?? 0) + 1;
      const certain = new Map(sugs.filter((s) => s.confidence === "certain").map((s) => [s.id, s]));

      const bulkDefault = store.suggestions.bulkPreview({ levels: ["certain", "high"] });
      const certainOnly = store.suggestions.bulkPreview({ levels: ["certain"] });
      const ids = store.suggestions.pendingAtLeast("certain");
      expect(new Set(ids)).toEqual(new Set(certainOnly.ids));
      const unread = run.dbLinksUnread?.length ?? 0;
      const approved = store.suggestions.approve(ids);
      const links = store.allLinks.value.filter((l) => l.provenance === "auto");
      const foreign = links.filter((l) => !certain.has(suggestionIdOfLink(l.id) ?? ""));

      // what each written link must look like: type as declared, the source book owns it, the anchor sits on whole visible units
      const lineHtml = new Map<string, string>();
      const htmlOf = async (bookKey: string, line: number) => {
        const k = `${bookKey}:${line}`;
        if (!lineHtml.has(k)) lineHtml.set(k, ((await reg.lines(bookKey, line, line)) ?? [])[0]?.text ?? "");
        return lineHtml.get(k)!;
      };
      const anchorProblems: string[] = [];
      const types: Record<string, number> = {};
      const direction: Record<string, number> = {};
      for (const l of links) {
        types[l.declaredType] = (types[l.declaredType] ?? 0) + 1;
        const s = certain.get(suggestionIdOfLink(l.id) ?? "");
        if (s && (l.source.book.key !== s.source.book.key || l.source.line !== s.source.line)) anchorProblems.push(`${l.id}: source side moved`);
        direction[`${l.source.book.title} → ${l.target.book.title}`] = (direction[`${l.source.book.title} → ${l.target.book.title}`] ?? 0) + 1;
        if (!l.anchor) continue;
        const html = await htmlOf(l.source.book.key, l.source.line);
        const { rawStart, rawEnd } = l.anchor;
        const units = visibleUnits(html);
        const startsOk = units.some((u) => u.start === rawStart);
        const endsOk = rawEnd !== undefined && units.some((u) => u.end === rawEnd);
        const visible = units.filter((u) => u.start >= rawStart && u.end <= (rawEnd ?? rawStart)).length;
        if (!startsOk || !endsOk || !visible || (rawEnd ?? 0) > html.length) anchorProblems.push(`${l.id}: anchor ${rawStart}-${rawEnd} (units ${visible})`);
      }

      const exports: Record<string, unknown> = {};
      for (const purpose of ["submission", "private"] as const) {
        store.exportPurpose.value = purpose;
        const exp = await store.exchange.prepareExport();
        const errCodes: Record<string, number> = {};
        for (const h of exp?.heldBack ?? []) for (const p of h.problems) if (p.severity === "error") errCodes[p.code] = (errCodes[p.code] ?? 0) + 1;
        const warnCodes: Record<string, number> = {};
        for (const h of exp?.warned ?? []) for (const p of h.problems) warnCodes[p.code] = (warnCodes[p.code] ?? 0) + 1;
        // the file records: JSON, the generator's keys, a heRef_2 and a known type on every record
        let records = 0;
        const badRecords: string[] = [];
        for (const f of exp?.files ?? []) {
          const arr = JSON.parse(f.text) as Record<string, unknown>[];
          for (const rec of arr) {
            records++;
            for (const k of ["line_index_1", "path_2", "line_index_2", "heRef_2", "Conection Type"]) if (!(k in rec)) badRecords.push(`${f.name}: missing ${k}`);
            if (typeof rec["heRef_2"] === "string" && !rec["heRef_2"].trim()) badRecords.push(`${f.name}: empty heRef_2`);
            if (typeof rec["line_index_1"] === "number" && rec["line_index_1"] < 1) badRecords.push(`${f.name}: line_index_1 < 1`);
          }
        }
        const written: readonly Link[] = exp?.written ?? [];
        // the library file as it was loaded, against the file the export writes: nothing there changes, only new records are added
        let compare: unknown;
        const out = (exp?.files ?? []).find((f) => f.sourceTitle === r.source);
        if (out && originalRecords) {
          const now = (JSON.parse(out.text) as Record<string, unknown>[]).map((x) => JSON.stringify(x));
          const was = originalRecords.map((x) => JSON.stringify(x));
          const nowSet = new Map<string, number>();
          for (const x of now) nowSet.set(x, (nowSet.get(x) ?? 0) + 1);
          let missing = 0;
          for (const x of was) {
            const c = nowSet.get(x) ?? 0;
            if (c) nowSet.set(x, c - 1);
            else missing++;
          }
          const added = (JSON.parse(out.text) as Record<string, unknown>[]).filter((x) => !was.includes(JSON.stringify(x)));
          const lineCount = store.books.value.get(keyOf(r.source))?.lineCount ?? 0;
          const badNew: string[] = [];
          for (const rec of added) {
            const i1 = rec["line_index_1"] as number;
            if (!(i1 >= 1 && i1 <= lineCount)) badNew.push(`line_index_1 ${i1} outside 1..${lineCount}`);
            if (typeof rec["heRef_2"] !== "string" || !rec["heRef_2"].trim()) badNew.push("empty heRef_2");
            if (typeof rec["path_2"] !== "string" || !/\.txt$/.test(rec["path_2"] as string)) badNew.push(`path_2 ${String(rec["path_2"])}`);
            const st = rec["start"] as number | undefined;
            const en = rec["end"] as number | undefined;
            if ((st !== undefined) !== (en !== undefined) || (st !== undefined && !(st >= 0 && en! > st))) badNew.push(`anchor ${st}-${en}`);
          }
          const types: Record<string, number> = {};
          for (const rec of added) types[String(rec["Conection Type"])] = (types[String(rec["Conection Type"])] ?? 0) + 1;
          compare = { libraryRecords: was.length, writtenRecords: now.length, libraryRecordsMissingOrChanged: missing, newRecords: added.length, newRecordTypes: types, badNewRecords: badNew.slice(0, 5), badNewRecordCount: badNew.length, withAnchor: added.filter((x) => x["start"] !== undefined).length };
        }
        exports[purpose] = {
          compare,
          counts: exp?.counts,
          written: written.length,
          heldBack: exp?.heldBack.length ?? 0,
          errorCodes: errCodes,
          warnCodes,
          files: (exp?.files ?? []).map((f) => `${f.name} (${f.records}${f.isNewFile ? ", new" : ""})`),
          fileRecords: records,
          badRecords: badRecords.slice(0, 5),
          badRecordCount: badRecords.length,
        };
      }

      report.push({
        run: label,
        libraryFile: original !== undefined ? `${libPath} (${originalRecords!.length} records)` : null,
        flags: r.kind === "pattern" ? { source: flags(r.source), target: flags(r.target) } : { source: flags(r.source) },
        suggestions: sugs.length,
        byTier,
        dbLinksUnread: unread,
        approved,
        linksWritten: links.length,
        notCertain: foreign.length,
        bulkCertainOnlyPreview: { ids: certainOnly.ids.length, records: certainOnly.records },
        bulkDefaultPreview: { ids: bulkDefault.ids.length, byLevel: bulkDefault.byLevel, records: bulkDefault.records },
        types,
        direction,
        anchorProblems: anchorProblems.slice(0, 8),
        anchorProblemCount: anchorProblems.length,
        exports,
      });
      for (const l of links) {
        const s = certain.get(suggestionIdOfLink(l.id) ?? "");
        if (!s) continue;
        rows.push(JSON.stringify({ run: label, srcBook: s.source.book.title, srcLine: s.source.line + 1, tgtBook: s.target.book.title, tgtLine: s.target.line + 1, rules: s.rules, tier: "certain" }));
      }
      // the extra rows the dialog default (certain + high) would add on top
      const extra = new Set(bulkDefault.ids.filter((id) => !certain.has(id)));
      for (const s of sugs) if (extra.has(s.id)) rows.push(JSON.stringify({ run: label, srcBook: s.source.book.title, srcLine: s.source.line + 1, tgtBook: s.target.book.title, tgtLine: s.target.line + 1, rules: s.rules, tier: s.confidence }));

      expect(foreign, `${label}: links of a suggestion that is not certain`).toHaveLength(0);
      expect(approved, label).toBe(certainOnly.ids.length);
    }
    writeFileSync(join(OUT!, "approve.json"), JSON.stringify(report, null, 1));
    writeFileSync(join(OUT!, "approve-links.jsonl"), rows.join("\n") + "\n");
    console.log(JSON.stringify(report, null, 1));
  });
});
