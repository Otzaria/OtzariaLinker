import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sourceTitleFromLinksFileName } from "../../src/core/links/titles";
import { decodeText } from "../../src/core/text/decode";
import { parseLinksJson } from "../../src/formats/links-json/parse";
import { SourceRegistry } from "../../src/sources/registry";
import { loadPreferences } from "../../src/state/preferences";
import type { BooksService } from "../../src/state/services";
import { AppStore } from "../../src/state/store";
import { DB, fileBlob, fingerprint, gitBlobs, gitFiles, LIBRARY, tally } from "./env";

/*
 * V4 beta.1 QA, check 3 (docs/validation/V4_BETA1_QA.md): the library's own `_links.json` files through the APP's import and export
 * (AppStore over the real database), in every route the app has — straight export, ZIP, project save and reopen, and a CSV made from
 * the file — and the files written to BETA1_OUT/export-ws for the library's own validator (scripts/validation/library_accept.py).
 * An untouched file must come back byte for byte (AGENTS.md section 3). Read-only on the database and on the library clone.
 *
 *   OTZARIA_DB=… OTZARIA_LIBRARY=… BETA1_OUT=<folder> npx vitest run --config vitest.validation.config.ts tests/validation/beta1-roundtrip.test.ts
 *   BETA1_FILES        how many library files (default 60); BETA1_MAX_BYTES the largest file taken (default 6 MB)
 */
const OUT = process.env.BETA1_OUT;
const N = Number(process.env.BETA1_FILES ?? 60);
const MAX = Number(process.env.BETA1_MAX_BYTES ?? 6_000_000);
/** BETA1_CSV_CONFIRMED=1: only the CSV route, with the book's file confirmed as new (the export dialog's checkbox), so that the rows are not held for the library file that is not loaded */
const CSV_ONLY = process.env.BETA1_CSV_CONFIRMED === "1";

interface Row {
  file: string;
  bytes: number;
  records: number;
  parsedOk: boolean;
  resolvedBooks: boolean;
  straight: string;
  zip: string;
  projectAlone: string;
  projectThenFile: string;
  csv: string;
  edit: string;
  notes: string[];
}

describe.runIf(DB && LIBRARY && OUT)("beta.1 QA: import and export of real library files", () => {
  const before = DB ? fingerprint(DB) : "";
  let registry: SourceRegistry;
  let opened: Awaited<ReturnType<SourceRegistry["open"]>>;
  const makeStore = () => {
    const service = {
      // the database is opened ONCE for the whole run; every store gets the same answer
      open: async (files: { path: string; blob: Blob }[]) => {
        const rest = files.filter((f) => f.path !== "seforim.db");
        const res = rest.length ? await registry.open(rest) : { sources: [], skipped: [], documents: [] };
        return files.some((f) => f.path === "seforim.db") ? { ...res, sources: [...opened.sources, ...res.sources] } : res;
      },
      openMapped: (t: never, m: never) => registry.openMapped(t, m),
      lines: (k: string, a: number, b: number) => registry.lines(k, a, b),
      existingLinks: (k: string, a: number, b: number) => registry.existingLinks(k, a, b),
      close: async () => {},
      altToc: (k: string) => registry.altToc(k),
      headings: (k: string) => registry.headings(k),
      dbLinkSummary: (k: string, o?: { signal?: AbortSignal }) => registry.dbLinkSummary(k, { ...(o?.signal && { signal: o.signal }) }),
      dbLinksPage: (k: string, q: never) => registry.dbLinksPage(k, q),
    } as unknown as BooksService;
    const saved: { name: string; data: Uint8Array | string }[] = [];
    const store = new AppStore(service, { save: (name: string, data: Uint8Array | string) => void saved.push({ name, data }) } as never, loadPreferences(null));
    return { store, saved };
  };
  const dbFile = () => ({ path: "seforim.db", blob: new Blob([]) });

  beforeAll(async () => {
    registry = new SourceRegistry();
    opened = await registry.open([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
    mkdirSync(join(OUT!, "export-ws"), { recursive: true });
  }, 600_000);
  afterAll(() => {
    if (DB) expect(fingerprint(DB)).toBe(before);
  });

  const sameBytes = (a: string, b: string): string => (a === b ? "identical" : `DIFFERENT (${a.length} vs ${b.length} chars)`);

  it("every route, on a spread of the library's files", async () => {
    const sync = JSON.parse(readFileSync(join(LIBRARY!, "manual_links_sync.json"), "utf8")) as { links_roots: { path: string; expected_state: string }[] };
    const roots = sync.links_roots.filter((r) => r.expected_state === "present").map((r) => r.path.replaceAll("\\", "/"));
    const all = gitFiles(LIBRARY!, (p) => p.endsWith("_links.json") && roots.some((r) => p.startsWith(`${r}/`)) && !p.includes("/ספרים/")).filter((f) => f.size <= MAX && f.size > 2);
    // a spread: every root gets files, large and small, plus the ones whose records carry word anchors or ref_2 (found below)
    const byRoot = new Map<string, typeof all>();
    for (const f of all) {
      const r = roots.find((x) => f.path.startsWith(`${x}/`))!;
      const list = byRoot.get(r);
      if (list) list.push(f);
      else byRoot.set(r, [f]);
    }
    const chosen: typeof all = [];
    const perRoot = Math.max(3, Math.ceil(N / Math.max(1, byRoot.size)));
    for (const list of byRoot.values()) {
      const sorted = [...list].sort((a, b) => a.size - b.size);
      const take = Math.min(perRoot, sorted.length);
      for (let j = 0; j < take; j++) chosen.push(sorted[Math.floor(((j + 0.5) * sorted.length) / take)]!);
    }
    chosen.splice(N);
    if (process.env.BETA1_ONLY) { const want = process.env.BETA1_ONLY.split("|"); chosen.length = 0; chosen.push(...all.filter((f) => want.some((w) => f.path.endsWith(`/${w}`)))); }
    const rows: Row[] = [];
    const exported: { path: string; text: string }[] = [];
    for (const [file, bytes] of gitBlobs(LIBRARY!, chosen)) {
      const title = sourceTitleFromLinksFileName(file.path)!;
      const name = `${title}_links.json`;
      const text = decodeText(bytes).text;
      const parsed = parseLinksJson(text);
      const row: Row = { file: file.path, bytes: file.size, records: parsed.records.length, parsedOk: parsed.records.length > 0, resolvedBooks: false, straight: "", zip: "", projectAlone: "", projectThenFile: "", csv: "", edit: "", notes: [] };
      rows.push(row);
      const blob = () => new Blob([new Uint8Array(bytes)]);
      try {
        if (CSV_ONLY) row.straight = row.zip = row.projectAlone = row.projectThenFile = row.edit = "skipped (CSV only)";
        else {
          // 1+2: straight export and ZIP
          const { store, saved } = makeStore();
          await store.openFiles([dbFile(), { path: name, blob: blob() }]);
          row.resolvedBooks = store.allLinks.value.length > 0 && store.allLinks.value.every((l) => !l.source.book.key.startsWith("unresolved:"));
          const plan = (await store.exchange.prepareExport())!;
          const mine = plan.files.find((f) => f.name === name);
          row.straight = !mine ? `NO FILE (files ${plan.files.length}, held ${plan.heldBack.length}, kept ${plan.counts.kept}, heldDeletions ${plan.heldDeletions.length})` : sameBytes(mine.text, text);
          if (mine) exported.push({ path: file.path, text: mine.text });
          store.exchange.saveExport(plan);
          const z = saved.find((s) => s.name.endsWith(".zip"));
          const single = saved.find((s) => s.name === name);
          if (z) {
            const f = unzipSync(z.data as Uint8Array)[`links/${name}`];
            row.zip = f ? sameBytes(new TextDecoder().decode(f), text) : "NO FILE IN ZIP";
          } else row.zip = single ? sameBytes(single.data as string, text) : "NOTHING SAVED";

          // 3: project save, reopen in a new session (the file itself not loaded): the file is held until it is loaded again (A3)
          const project = store.projectText();
          const second = makeStore();
          await second.store.openFiles([dbFile()]);
          second.store.openProject("p.otzlinker.json", project);
          const planB = (await second.store.exchange.prepareExport())!;
          const fileB = planB.files.find((f) => f.name === name);
          row.projectAlone = fileB ? `written, ${sameBytes(fileB.text, text)}` : `held (${[...new Set(planB.heldBack.flatMap((h) => h.problems.map((p) => p.code)))].join(",") || "no problems listed"}; files ${planB.files.length})`;
          // 4: ...and after the file is loaded again, the book is verified: byte-identical
          await second.store.openFiles([{ path: name, blob: blob() }]);
          const planC = (await second.store.exchange.prepareExport())!;
          const fileC = planC.files.find((f) => f.name === name);
          row.projectThenFile = fileC ? sameBytes(fileC.text, text) : `NO FILE (held ${planC.heldBack.length}, kept ${planC.counts.kept})`;

          // 5: an edit: delete the first record and change the type of the last: only those two records differ
          if (parsed.records.length >= 3) {
            const links = store.allLinks.value.filter((l) => l.provenance === "file").sort((a, b) => (a.fileIndex ?? 0) - (b.fileIndex ?? 0));
            store.deleteLinks([links[0]!.id]);
            store.setType([links.at(-1)!.id], links.at(-1)!.declaredType.toLowerCase() === "reference" ? "commentary" : "reference");
            const planD = (await store.exchange.prepareExport())!;
            const fileD = planD.files.find((f) => f.name === name);
            if (!fileD) row.edit = `NO FILE (held ${planD.heldBack.length})`;
            else {
              const a = JSON.parse(text) as unknown[];
              const b = JSON.parse(fileD.text) as unknown[];
              const same = b.slice(0, -1).every((r, i) => JSON.stringify(r) === JSON.stringify(a[i + 1]));
              row.edit = a.length - 1 === b.length && same ? "ok: one record out, one changed, the rest identical" : `UNEXPECTED (before ${a.length}, after ${b.length}, middle identical ${same})`;
            }
          } else row.edit = "n/a (fewer than 3 records)";

        }
        // 6: a CSV of the same records: the rows become NEW links that export as the same records (not the library file)
        const recs = JSON.parse(text) as Record<string, unknown>[];
        const cols = ["line_index_1", "line_index_1_end", "heRef_2", "path_2", "line_index_2", "line_index_2_end", "Conection Type", "start", "end", "ref_1", "ref_2"];
        const q = (v: unknown) => {
          const s = v === undefined || v === null ? "" : String(v);
          return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        };
        const csv = [cols.join(","), ...recs.map((r) => cols.map((c) => q(r[c])).join(","))].join("\r\n");
        const third = makeStore();
        await third.store.openFiles([dbFile(), { path: `${title}_links.csv`, blob: new Blob([csv]) }]);
        if (CSV_ONLY) third.store.dbLinks.confirmNewFile(title);
        const planE = (await third.store.exchange.prepareExport())!;
        const fileE = planE.files.find((f) => f.name === name);
        if (!fileE) row.csv = `NO FILE (links ${third.store.allLinks.value.length}, held ${planE.heldBack.length}: ${[...new Set(planE.heldBack.flatMap((h) => h.problems.map((p) => p.code)))].join(",")})`;
        else {
          const back = JSON.parse(fileE.text) as Record<string, unknown>[];
          const key = (r: Record<string, unknown>) => cols.map((c) => String(r[c] ?? "")).join("|");
          const want = new Set(recs.map(key));
          const got = new Set(back.map(key));
          const missing = [...want].filter((k) => !got.has(k)).length;
          const extra = [...got].filter((k) => !want.has(k)).length;
          row.csv = missing === 0 && extra === 0 ? `ok: ${back.length} rows -> ${back.length} records (held ${planE.heldBack.length})` : `DIFF missing ${missing}, extra ${extra} of ${recs.length} (held ${planE.heldBack.length}: ${[...new Set(planE.heldBack.flatMap((h) => h.problems.map((p) => p.code)))].join(",")})`;
        }
      } catch (e) {
        row.notes.push(`threw: ${String(e).slice(0, 200)}`);
      }
    }
    const verdict = (k: keyof Row) => tally(rows.map((r) => String(r[k]).replace(/\(\d+ vs \d+ chars\)/, "").replace(/\d+/g, "#")));
    const summary = { files: rows.length, straight: verdict("straight"), zip: verdict("zip"), projectAlone: verdict("projectAlone"), projectThenFile: verdict("projectThenFile"), edit: verdict("edit"), csv: verdict("csv"), threw: rows.filter((r) => r.notes.length).length };
    writeFileSync(join(OUT!, CSV_ONLY ? "roundtrip-csv.json" : "roundtrip.json"), JSON.stringify({ summary, rows }, null, 1));
    // the exported files, in the library's own layout, for scripts/validation/library_accept.py
    for (const f of exported) {
      const p = join(OUT!, "export-ws", f.path);
      mkdirSync(join(p, ".."), { recursive: true });
      writeFileSync(p, f.text);
    }
    // an untouched file comes back byte for byte, through every route that keeps it as the library's file
    if (!CSV_ONLY) {
      expect(rows.filter((r) => r.straight !== "identical").map((r) => `${r.file}: ${r.straight}`)).toEqual([]);
      expect(rows.filter((r) => r.zip !== "identical").map((r) => `${r.file}: ${r.zip}`)).toEqual([]);
      expect(rows.filter((r) => r.projectThenFile !== "identical").map((r) => `${r.file}: ${r.projectThenFile}`)).toEqual([]);
    }
  }, 3_600_000);
});
