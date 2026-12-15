import { localDateStamp } from "../core/file-date";
import { inlineLinkerExportNotice } from "../core/links/connection-type";
import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { BookHeading, SourceBook } from "../core/books";
import type { BookRef, Link } from "../core/links/model";
import { normalizeTitle, sourceTitleFromLinksFileName, titleFromPath2 } from "../core/links/titles";
import type { ValidationContext } from "../core/links/validate";
import { sefariaRefFromHeRef } from "../core/links/sefaria-ref";
import type { AltTocExportPlan } from "../formats/alt-toc/export";
import { linkToRecord, recordToLink } from "../formats/links-json/convert";
import { assertSafeExportPaths, inlineLinkerWritten, planExport, zipBundle, type ExportPlan } from "../formats/links-json/export";
import { detectLayout } from "../formats/links-json/layout";
import { parseLinksJson, parseLinksJsonSteps } from "../formats/links-json/parse";
import { runSliced, runToEnd } from "../linking/automatic/steps";
import { recordToObject } from "../formats/links-json/serialize";
import { parseLinksCsv } from "../formats/links-csv/parse";
import { guessRecordsMapping, parseRecords, recordsToLinksFiles, type RecordsMapping, type RecordsTable } from "../formats/records/records";
import { buildExportReport, REPORT_FILE_NAME } from "../formats/report/export-report";
import { nextSteps, type NextStepsRoute } from "../formats/report/next-steps";
import { planSefariaCsv, sefariaCsvOmissions, type SefariaCsvFile } from "../formats/sefaria-csv/write";
import type { AltTocState } from "./alt-toc";
import { addChanges, booksCount, commit, fileChange, fileFingerprintSteps, filesCount, linksCount, type Change, type LibraryFile, type LinkState } from "./history";
import type { LineStore } from "./lines";
import type { BooksService, CallOptions, Saver } from "./services";
import type { NoticeKind } from "./store";

/*
 * Links in and out of the project: a book's links file from the library, a spreadsheet of new links,
 * a records file in someone else's layout (through the field-mapping dialog), and the export — the
 * plan, Sefaria's CSV layout, `_report.txt` and the download. Every import is ONE undoable action
 * (history.commit). The rules an import or export checks are not here: validation() and the lines it
 * reads (loadLinkLines) stay in the store, because the builder's live check uses the same context.
 * Kept out of store.ts on purpose, like alt-toc.ts and ranges.ts.
 */
export interface ExchangeHost {
  readonly linkState: Signal<LinkState>;
  readonly allLinks: ReadonlySignal<Link[]>;
  readonly booksByTitle: ReadonlySignal<Map<string, SourceBook[]>>;
  /** the link revision last written to disk — a saved export updates it */
  readonly savedRevision: Signal<number>;
  readonly exportPurpose: ReadonlySignal<"submission" | "private">;
  /** the screen now: Ctrl+Z undoes only in the workspace (ui/app.tsx), so a notice says where */
  readonly screen?: ReadonlySignal<string>;
  /** advanced mode: the report carries the problems' technical detail (audit F14) */
  readonly prefs?: { readonly advanced: ReadonlySignal<boolean> };
  readonly lines: Pick<LineStore, "peek" | "heRefAt">;
  readonly altToc: Pick<AltTocState, "loadLines" | "plan">;
  bookOf(ref: BookRef): SourceBook | undefined;
  resolveTitle(title: string): BookRef | null;
  isSefariaOwned(book: { readonly title: string }): boolean;
  validation(): ValidationContext;
  loadLinkLines(label: string): Promise<boolean>;
  /** the notice's id, when the host gives one: a "not open yet" notice is taken back once the books open (U20) */
  notify(kind: NoticeKind, text: string, details?: string[]): number | void;
  dismiss(id: number): void;
  runTask<T>(label: string, run: (opts: CallOptions) => Promise<T>): Promise<T | null>;
}

/** What the export dialog shows and saves: the links plan and the alt_toc files. */
export interface ExportBundle extends ExportPlan {
  altToc: AltTocExportPlan;
}

/** A links file at least this long (UTF-16 units, ~1 MB) is imported in slices (importLinksFile, #42 C5). */
export const SLICED_IMPORT_CHARS = 1_000_000;

export class ExchangeState {
  /** files waiting for the field-mapping dialog, first one shown */
  readonly pendingRecords = signal<{ path: string; table: RecordsTable; mapping: RecordsMapping }[]>([]);

  /**
   * The user's confirmation that the export writes "ציטוט בטקסט" (INLINE_LINKER) records although a stable Otzaria rejects the
   * file that holds one. Asked per plan: every prepareExport takes it back, and saveExport refuses without it (never a silent export).
   */
  readonly inlineLinkerAck = signal(false);

  /** numbers the files and sheets imported in this session, so their link ids never collide */
  private importSeq = 0;

  constructor(
    private readonly host: ExchangeHost,
    private readonly service: Pick<BooksService, "headings">,
    private readonly saver: Saver,
  ) {}

  /* ---------------- import ---------------- */

  /**
   * Loads a book's links file FROM THE LIBRARY: its records become "file" links, and the project now
   * holds that book's file (LinkState.files) — the export writes it back as the library's file plus
   * the user's changes, and replaces the library's file with it. Only a file that parsed counts as
   * loaded, and undoing the import forgets it (security review A1, A2).
   *
   * Loading a book's file again: the same file (fingerprint and every untouched record) only marks it
   * loaded in this session — that is how a file restored from a saved project is verified (A3). A
   * different file replaces the project's copy when the user changed nothing in it; otherwise nothing
   * changes and the user is told why (the tool never merges two versions of a file silently).
   */
  importLinksFile(path: string, text: string): void | Promise<void> {
    const steps = this.importSteps(path, text);
    // a small file is imported at once, as before; a big one in slices that give the page back between them (#42 C5: a file of
    // 235,000 records blocked the page for 1.5–2.6 s). Either way the links change in ONE commit at the end.
    if (text.length < SLICED_IMPORT_CHARS) return void runToEnd(steps);
    return runSliced(steps);
  }

  private *importSteps(path: string, text: string): Generator<void, void, void> {
    const { host } = this;
    const sourceTitle = sourceTitleFromLinksFileName(path);
    if (!sourceTitle) return void host.notify("error", `"${path}": שם קובץ קישורים חייב להסתיים ב־‎_links.json, כי ממנו אוצריא יודעת מהו הספר המקשר.`);
    const parsed = yield* parseLinksJsonSteps(text);
    const fatal = parsed.issues.find((i) => i.index < 0 && i.level === "error" && (i.code === "file/not-json" || i.code === "file/not-array"));
    if (fatal)
      return void host.notify("error", `"${path}" לא נטען: ${fatal.message} קובץ הקישורים של "${sourceTitle}" לא נחשב טעון, ולכן ייצוא שלו עדיין מחכה לקובץ תקין מהספרייה.`, fatal.detail ? [fatal.detail] : undefined);
    const sourceRef = host.resolveTitle(sourceTitle) ?? { key: `unresolved:${sourceTitle}`, title: sourceTitle, origin: "unknown" as const };
    const fileKey = `${sourceTitle}#${this.importSeq++}`;
    const issues = [...parsed.issues];
    // a file names a few target books over and over: each title is resolved once per import
    const resolved = new Map<string, BookRef | null>();
    const resolve = (t: string) => {
      let ref = resolved.get(t);
      if (ref === undefined) resolved.set(t, (ref = host.resolveTitle(t)));
      return ref;
    };
    const links: Link[] = [];
    for (let i = 0; i < parsed.records.length; i++) {
      if (i && i % 2_000 === 0) yield;
      const { link, issues: more } = recordToLink(parsed.records[i]!, i, sourceRef, resolve, `file:${fileKey}:${i}`);
      if (more.length) issues.push(...more);
      links.push(link);
    }
    const hash = yield* fileFingerprintSteps(text);
    // the parse already read the file's layout (each record's origin shares it): not scanned a second time
    const file: LibraryFile = { title: sourceTitle, records: parsed.records.length, hash, verified: true, layout: parsed.records[0]?.origin?.layout() ?? detectLayout(text) };
    yield;
    // the project as it is NOW (a sliced import may have let the user change it meanwhile)
    const s = host.linkState.value;
    const prev = s.files.get(sourceTitle);
    const held = [...s.links.values()].filter((l) => l.provenance === "file" && l.source.book.title === sourceTitle);
    let removed: Change[] = [];
    if (prev || held.length) {
      if (prev && sameLibraryFile(prev, file, held, links)) {
        if (prev.verified) return void host.notify("info", `קובץ הקישורים של "${sourceTitle}" כבר טעון, והקובץ שנבחר זהה לו. לא השתנה דבר.`);
        host.linkState.value = commit(s, `אימות ${sourceTitle}_links.json מול הספרייה`, [], Date.now(), [], [fileChange(s, sourceTitle, { ...prev, verified: true, layout: file.layout! })]);
        return void host.notify("success", `קובץ הקישורים של "${sourceTitle}" שנטען זהה לעותק שבפרויקט. הספר מוכן לייצוא.`);
      }
      const changed = held.filter((l) => l.status !== "existing").length;
      if (changed)
        return void host.notify(
          "error",
          `"${path}" שונה מקובץ הקישורים של "${sourceTitle}" שבפרויקט, ובפרויקט יש ${linksCount(changed)} ערוכים או מחוקים מתוכו. הכלי לא ממזג שתי גרסאות בשקט: כדי למזג בלי לדרוס דבר, פתחו "השוואה ומיזוג" בלשונית הקישורים. כדי לעבוד על הקובץ העדכני: בטלו או מחקו את השינויים בקישורים של הספר וטענו שוב; או אשרו בחלון הייצוא שהעותק שבפרויקט הוא העדכני.`,
        );
      removed = held.map((l) => ({ id: l.id, before: l }));
    }
    host.linkState.value = commit(s, `ייבוא ${sourceTitle}_links.json (${linksCount(links.length)})`, [...removed, ...addChanges(links)], Date.now(), [], [fileChange(s, sourceTitle, file)]);
    if (removed.length) host.notify("info", `העותק הקודם של קובץ הקישורים של "${sourceTitle}" (${linksCount(removed.length)}) הוחלף בקובץ שנטען.`);
    // Links files loaded before ANY book (the guided "edit existing links" asks for them first): that a
    // book is "not found" is not news yet. The books are named once they open, and only those still
    // missing then (booksOpened; product audit F20).
    const early = host.booksByTitle.value.size === 0;
    if (early) {
      for (const l of links) this.awaitingBooks.add(l.source.book.title).add(l.target.book.title);
      issues.splice(0, issues.length, ...issues.filter((i) => i.code !== "record/target-not-found"));
    }
    const later = early ? " הספרים שהקישורים מצביעים אליהם עוד לא פתוחים; כשתפתחו אותם, הקישורים יתחברו אליהם." : "";
    const errors = issues.filter((i) => i.level === "error");
    const details = issues.slice(0, 200).map((i) => `${i.index >= 0 ? `רשומה ${i.index + 1}: ` : ""}${i.message}`);
    if (parsed.generatorRejectsFile)
      host.notify("error", `"${path}": אוצריא הייתה דוחה את הקובץ הזה כולו כמו שהוא (${new Set(errors.map((e) => e.index)).size} רשומות פגומות). הרשומות התקינות נטענו; בייצוא הקובץ ייכתב מחדש תקין.`, details);
    else {
      const id = issues.length
        ? host.notify("warning", `"${path}": נטענו ${links.length} קישורים, עם ${issues.length} הערות.${later}`, details)
        : host.notify("success", `נטענו ${links.length.toLocaleString("he")} קישורים מ־"${path}".${later}`);
      if (early && typeof id === "number") this.earlyNotices.push(id);
    }
    if (sourceRef.origin === "unknown" && !early) host.notify("info", `הספר המקשר "${sourceTitle}" עדיין לא פתוח. פתחו אותו (או את המסד שבו הוא נמצא) כדי לראות את הקישורים על הטקסט.`);
  }

  /** titles that links files loaded before any book named: reported once books open (booksOpened) */
  private readonly awaitingBooks = new Set<string>();
  /** the notices that said "the books are not open yet": taken back when they open (V5 UX audit U20) */
  private earlyNotices: number[] = [];

  /**
   * Forgets what waits for the user or for books (the full reset): the files waiting for the field-mapping dialog and the
   * titles of links files loaded before their books opened. The import counter stays, so link ids never collide.
   */
  reset(): void {
    this.pendingRecords.value = [];
    this.awaitingBooks.clear();
    this.earlyNotices = [];
  }

  /**
   * Books were opened and the links attached to them (AppStore.attachLinks): of the books that links
   * files loaded earlier name, say once which are still not open — the warning their import held back.
   */
  booksOpened(): void {
    if (!this.awaitingBooks.size) return;
    const missing = [...this.awaitingBooks].filter((t) => !this.host.resolveTitle(t));
    this.awaitingBooks.clear();
    for (const id of this.earlyNotices) this.host.dismiss(id);
    this.earlyNotices = [];
    if (!missing.length) return;
    this.host.notify(
      "warning",
      `${missing.length === 1 ? `הספר "${missing[0]}", שהקישורים שנטענו מצביעים אליו, לא נמצא` : `${missing.length.toLocaleString("he")} ספרים שהקישורים שנטענו מצביעים אליהם לא נמצאו`} בין הספרים שנפתחו. אם אין ספר בשם הזה בדיוק בספרייה, אוצריא תדלג על הקישורים אליו.`,
      missing.length > 1 ? missing.slice(0, 100) : undefined,
    );
  }

  /** A spreadsheet of links (CSV/TSV): NEW links, one batch per source book (importSheetLinks). */
  importLinksCsv(path: string, text: string): void {
    const r = parseLinksCsv(text, path);
    // a sheet whose columns are not the library's names: let the user map them instead of failing
    if (!r.files.length && r.problems.some((p) => p.startsWith("חסרה עמודה"))) return this.offerRecords(path, text);
    if (r.problems.length) this.host.notify(r.files.length ? "warning" : "error", `"${path}": ${r.problems.length} בעיות בגיליון.`, r.problems.slice(0, 100));
    this.importSheetLinks(path, r.files);
  }

  /* links in someone else's layout (JSON, JSON Lines, CSV with other columns): the field-mapping dialog */

  offerRecords(path: string, text: string): void {
    const table = parseRecords(text, path);
    if (!table) return void this.host.notify("error", `"${path}": לא נמצאו בקובץ רשומות קישורים (מערך של אובייקטים, JSON Lines או טבלה עם שורת כותרות).`);
    if (table.truncated)
      this.host.notify("warning", `"${path}" גדול מדי לייבוא מלא: ${[table.truncated.fields && `${table.truncated.fields.toLocaleString("he")} עמודות`, table.truncated.rows && `${table.truncated.rows.toLocaleString("he")} רשומות`].filter(Boolean).join(" ו־")} לא נקראו. פצלו את הקובץ, או השאירו בו רק את העמודות של הקישורים.`);
    this.pendingRecords.value = [...this.pendingRecords.value, { path, table, mapping: guessRecordsMapping(table) }];
  }

  /** Imports the first waiting file with the user's mapping, through the ordinary links-file import. */
  importRecords(mapping: RecordsMapping): void {
    const [first, ...rest] = this.pendingRecords.value;
    if (!first) return;
    const r = recordsToLinksFiles(first.table, mapping, first.path);
    this.pendingRecords.value = rest;
    if (r.problems.length) this.host.notify(r.files.length ? "warning" : "error", `"${first.path}": ${r.problems.length} רשומות לא יובאו.`, r.problems);
    this.importSheetLinks(first.path, r.files);
  }

  skipRecords(): void {
    this.pendingRecords.value = this.pendingRecords.value.slice(1);
  }

  /**
   * Links from a spreadsheet or a records file. They go through the links-file parser (one set of
   * rules), but they are NOT the library's file of their book: they are new links (provenance
   * "import", status "new"), validated and held back like any new link, and they never mark the
   * book's library file as loaded nor change how it is written (security review A1). Book titles are
   * matched exactly, and else by the generator's normalisation when that names exactly one open book
   * (ASCII " for gershayim and the like — compatibility review B7). ONE undoable action.
   */
  private importSheetLinks(path: string, files: readonly { sourceTitle: string; text: string }[]): void {
    const { host } = this;
    if (!files.length) return;
    const byNorm = new Map<string, Set<string>>();
    for (const t of host.booksByTitle.value.keys()) {
      const n = normalizeTitle(t);
      byNorm.set(n, (byNorm.get(n) ?? new Set()).add(t));
    }
    const fixed = new Map<string, string>();
    const resolve = (title: string): BookRef | null => {
      const exact = host.resolveTitle(title);
      if (exact) return exact;
      const hits = byNorm.get(normalizeTitle(titleFromPath2(title)));
      if (hits?.size !== 1) return null;
      const dbTitle = [...hits][0]!;
      fixed.set(titleFromPath2(title), dbTitle);
      return host.resolveTitle(dbTitle);
    };
    const links: Link[] = [];
    const issues: string[] = [];
    let dropped = 0;
    for (const f of files) {
      const parsed = parseLinksJson(f.text);
      const sourceRef = resolve(f.sourceTitle) ?? { key: `unresolved:${f.sourceTitle}`, title: f.sourceTitle, origin: "unknown" as const };
      const batch = this.importSeq++;
      for (const i of parsed.issues) issues.push(`${f.sourceTitle}${i.index >= 0 ? `, רשומה ${i.index + 1}` : ""}: ${i.message}`);
      parsed.records.forEach((r, i) => {
        const { link, issues: more } = recordToLink(r, i, sourceRef, resolve, `imp:${batch.toString(36)}:${i}`);
        for (const x of more) issues.push(`${f.sourceTitle}, רשומה ${i + 1}: ${x.message}`);
        // a new link: none of the library-file bookkeeping (position, key order, unknown fields)
        const { fileIndex: _i, keyOrder: _k, typeNull: _t, passthrough, ...rest } = link;
        if (passthrough && Object.keys(passthrough).length) dropped++;
        links.push({ ...rest, status: "new", provenance: "import" });
      });
    }
    if (links.length) this.commit(`ייבוא ${linksCount(links.length)} מ־"${path}"`, addChanges(links));
    const notes = [
      ...[...fixed].map(([from, to]) => `השם "${from}" הותאם לספר "${to}" (אותו שם אחרי הנרמול של אוצריא).`),
      ...(dropped ? [`ב־${linksCount(dropped)} היו עמודות שאינן שדות של קובץ קישורים; הן לא יובאו.`] : []),
      ...issues,
    ];
    if (!links.length) return void host.notify("error", `"${path}": לא יובא אף קישור.`, notes.slice(0, 200));
    host.notify(
      notes.length ? "warning" : "success",
      `יובאו ${linksCount(links.length)} חדשים מ־"${path}". הם נבדקים בייצוא כמו כל קישור חדש, וקובץ הקישורים של כל ספר בספרייה עדיין צריך להיטען לפני ייצוא.`,
      notes.length ? notes.slice(0, 200) : undefined,
    );
  }

  /* ---------------- export ---------------- */

  /** Loads every line the export must check (ends of every link, alt_toc lines) and returns the plan. */
  async prepareExport(): Promise<ExportBundle | null> {
    const { host } = this;
    if (!(await host.loadLinkLines("בודק את הקישורים לפני הייצוא…"))) return null;
    this.inlineLinkerAck.value = false;
    if (host.exportPurpose.value === "submission") this.fillSefariaRefs();
    await host.altToc.loadLines();
    const files = host.linkState.value.files;
    return { ...planExport(host.allLinks.value, host.validation(), { layouts: (t) => files.get(t)?.layout, loadedFile: (t) => files.get(t)?.verified === true, recordsBefore: (t) => files.get(t)?.records }), altToc: host.altToc.plan() };
  }

  /**
   * Fills the Sefaria refs the library's sync needs where the user did not, from the database heRef of
   * the line (core/links/sefaria-ref.ts) — ONE undoable action, said in a notice. Only links the user
   * made or changed; an untouched library record is left as it is in the library (B1).
   */
  private fillSefariaRefs(): void {
    const changes = this.sefariaRefFills();
    if (!changes.length) return;
    this.commit(`השלמת ציוני ספריא ל־${linksCount(changes.length)}`, changes);
    // plain words: the notice also shows in simple mode and in the guided flow (the field names are in the history label)
    const undo = this.host.screen?.value === "workspace" ? "אפשר לבטל ב־Ctrl+Z." : "אפשר לבטל בסביבת העבודה (Ctrl+Z).";
    this.host.notify("info", `הכלי השלים לבד את ציון ספריא באנגלית ל־${linksCount(changes.length)}, מתוך שם המקום שבמסד. ${undo}`);
  }

  /** The refs fillSefariaRefs would fill now, as changes — computed without changing anything. */
  private sefariaRefFills(): Change[] {
    const { host } = this;
    const s = host.linkState.value;
    const changes: Change[] = [];
    for (const l of s.links.values()) {
      if (l.status === "deleted" || l.provenance === "db" || (l.provenance === "file" && l.status === "existing")) continue;
      const srcSef = host.isSefariaOwned(l.source.book);
      const tgtSef = host.isSefariaOwned(l.target.book);
      if (srcSef === tgtSef) continue;
      const side = srcSef ? l.source : l.target;
      if ((srcSef ? l.ref1 : l.ref2) !== undefined) continue;
      const b = host.bookOf(side.book);
      // the line as the check read it: the views' cache may have dropped it since (V7 §4.10)
      const ref = b && sefariaRefFromHeRef(host.lines.heRefAt(b.key, side.line));
      if (!ref) continue;
      changes.push({ id: l.id, before: l, after: { ...l, ...(srcSef ? { ref1: ref } : { ref2: ref }) } });
    }
    return changes;
  }

  /**
   * The project's links as the export will plan them: for the library, with the Sefaria refs the export
   * fills by itself (prepareExport). The quality check reads these, so a ref the export supplies is not
   * an error there while the export writes the link — the two report the same blocked set (V5 P0-5).
   * Nothing is changed.
   */
  linksAsExported(): Link[] {
    const all = this.host.allLinks.value;
    if (this.host.exportPurpose.value !== "submission") return all;
    const filled = new Map(this.sefariaRefFills().map((c) => [c.id, c.after!] as const));
    return filled.size ? all.map((l) => filled.get(l.id) ?? l) : all;
  }

  /** The links the plan writes, as CSV in Sefaria's layout (reads the headings of their books for the citations). */
  async prepareSefariaCsv(plan: ExportPlan): Promise<SefariaCsvFile[] | null> {
    const { host } = this;
    // the dialog and the report list these, each with its reason (sefariaCsvOmissions)
    const bad = new Set(sefariaCsvOmissions(plan).map((o) => o.link.id));
    const links = plan.written.filter((l) => !bad.has(l.id));
    const headings = new Map<string, BookHeading[]>();
    const ok = await host.runTask("קורא את כותרות הספרים למראי המקום…", async (opts) => {
      const keys = new Set(links.flatMap((l) => [host.bookOf(l.source.book)?.key, l.heRef2 ? undefined : host.bookOf(l.target.book)?.key]).filter((k): k is string => !!k));
      let done = 0;
      for (const key of keys) {
        headings.set(key, await this.service.headings(key, opts));
        opts.onProgress?.(++done, keys.size);
      }
      return true;
    });
    if (!ok) return null;
    return planSefariaCsv(links, (ref) => {
      const b = host.bookOf(ref);
      return b && headings.get(b.key);
    });
  }

  /** `_report.txt` for a plan (and the CSV files, when exporting as CSV). */
  exportReport(plan: ExportBundle, csv?: readonly SefariaCsvFile[]): string {
    return buildExportReport({ date: new Date().toLocaleString("he-IL"), app: APP_VERSION, format: csv ? "sefaria-csv" : "json", links: plan, ...(csv && { csv }), altToc: plan.altToc, purpose: this.host.exportPurpose.peek(), technical: this.host.prefs?.advanced.peek() === true, suggestions: this.suggestionDecisions() });
  }

  /** how many automatic suggestions became links (and are still there), and how many the user rejected — for the report */
  private suggestionDecisions(): { approved: number; rejected: number } {
    const s = this.host.linkState.peek();
    let approved = 0;
    for (const l of s.links.values()) if (l.provenance === "auto" && l.status !== "deleted") approved++;
    return { approved, rejected: s.rejected.size };
  }

  /** What to do with the files of this export, the route of its purpose first (audit F13). */
  nextSteps(plan: ExportBundle, csv?: readonly SefariaCsvFile[]): NextStepsRoute[] {
    const files = (csv ? csv.length : plan.files.length) + plan.altToc.files.length;
    return nextSteps({ format: csv ? "sefaria-csv" : "json", purpose: this.host.exportPurpose.value, altToc: plan.altToc.files.length > 0, zip: files > 1 });
  }

  saveReport(plan: ExportBundle, csv?: readonly SefariaCsvFile[]): void {
    this.saver.save(REPORT_FILE_NAME, this.exportReport(plan, csv), "text/plain;charset=utf-8");
  }

  /**
   * Saves the export. One file alone downloads as that file; anything more is one ZIP laid out like
   * the library — links/, alt_toc/ — with `_report.txt` at its root. `csv` replaces the links files
   * with Sefaria-layout CSV files.
   */
  saveExport(plan: ExportPlan | ExportBundle, csv?: readonly SefariaCsvFile[]): boolean {
    const { host } = this;
    const bundle: ExportBundle = "altToc" in plan ? plan : { ...plan, altToc: { files: [], heldBack: [] } };
    const data = [
      ...(csv ? csv.map((f) => ({ path: f.name, text: f.text, mime: "text/csv;charset=utf-8" })) : plan.files.map((f) => ({ path: `links/${f.name}`, text: f.text, mime: "application/json" }))),
      ...bundle.altToc.files.map((f) => ({ path: `alt_toc/${f.name}`, text: f.text, mime: "application/json" })),
    ];
    // #42 C24: nothing to write used to return without a word (a button that did nothing)
    if (!data.length) {
      const held = plan.heldBack.length + bundle.altToc.heldBack.length;
      host.notify(
        "warning",
        held
          ? `לא נוצר קובץ: כל ${linksCount(held)} שבייצוא מוחזקים בגלל בעיות. פתחו את "בדיקה" כדי לראות מה לתקן.`
          : "לא נוצר קובץ: אין בפרויקט קישורים חדשים, ערוכים או מחוקים לייצוא. צרו או ייבאו קישורים ונסו שוב.",
      );
      return false;
    }
    // "ציטוט בטקסט" (INLINE_LINKER) is written only for private use, and a stable Otzaria rejects the whole file that holds it:
    // never downloaded without the user's explicit confirmation (the dialog and the guided flow ask for it; issue #23). A Sefaria
    // CSV carries no such type, so it needs none.
    const inline = csv ? 0 : inlineLinkerWritten(plan).length;
    if (inline && !this.inlineLinkerAck.value) {
      host.notify("error", `הקבצים לא ירדו, כי לא אישרתם את הסוג "ציטוט בטקסט". ${inlineLinkerExportNotice(inline)} סמנו את האישור בחלון הייצוא ונסו שוב.`);
      return false;
    }
    try {
      assertSafeExportPaths(data);
      if (data.length === 1) this.saver.save(data[0]!.path.split("/").at(-1)!, data[0]!.text, data[0]!.mime);
      else this.saver.save(`links-${localDateStamp()}.zip`, zipBundle([...data, { path: REPORT_FILE_NAME, text: this.exportReport(bundle, csv) }]), "application/zip");
    } catch (err) {
      host.notify("error", (err as Error).message);
      return false;
    }
    host.savedRevision.value = host.linkState.value.revision;
    const alt = bundle.altToc.files.length;
    host.notify("success", `יוצאו ${linksCount(csv ? csv.reduce((n, f) => n + f.rows, 0) : plan.written.length)} ב־${filesCount(csv ? csv.length : plan.files.length)}${alt ? `, ומבני כותרות ל־${booksCount(alt)}` : ""}.`);
    return true;
  }

  private commit(label: string, changes: Change[]): void {
    this.host.linkState.value = commit(this.host.linkState.value, label, changes);
  }
}

/**
 * The file just loaded is the file the project already holds: same fingerprint and record count, and
 * every record the user did not touch is the same record at the same position. The fingerprint alone
 * is a claim a project file makes; the records are checked so a forged snapshot is never "verified".
 */
function sameLibraryFile(prev: LibraryFile, file: LibraryFile, held: readonly Link[], loaded: readonly Link[]): boolean {
  if (prev.hash !== file.hash || prev.records !== file.records) return false;
  const rec = (l: Link) => JSON.stringify(recordToObject(linkToRecord(l)));
  return held.every((l) => l.status !== "existing" || (l.fileIndex !== undefined && loaded[l.fileIndex] !== undefined && rec(loaded[l.fileIndex]!) === rec(l)));
}

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
