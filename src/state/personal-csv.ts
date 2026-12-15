import { localDateStamp } from "../core/file-date";
import { sourceIdOfBookKey, type BookHeading, type SourceBook } from "../core/books";
import type { BookRef, Link } from "../core/links/model";
import { stripTags } from "../core/text/html";
import { zipBundle } from "../formats/links-json/export";
import { personalLinkRows, personalRowKey, validatePersonalRows, writePersonalLinksCsv, type PersonalCsvFile, type PersonalCsvProblem, type PersonalSkip } from "../formats/personal-csv";
import type { BooksService, CallOptions, Saver } from "./services";
import type { NoticeKind } from "./store";

/**
 * The place as the file says it. A page of the Talmud is "י." there (the repository's build adds "דף " when it looks the page up,
 * and every row it already holds is written so); the official heading is "דף י." (stability round E: all 1,051 Talmud rows of a run on
 * the real repository were unresolved by that build).
 */
const placeOfHeading = (text: string): string => text.replace(/^דף (\S+[.:])$/, "$1");

/*
 * Export of a personal book's links to the OFFICIAL library, as the `links.csv` of the personal-database build (formats/personal-csv):
 * the project's links between a book of a personal source and a book of the official database, one row per line of the personal book.
 * The place of the target is the target book's own nearest heading above the line (what the importer matches by its table of
 * contents; offline there is nothing to check it against, so it is the book's heading text, not a confirmed tocEntry — the
 * problems list says what could not be placed). Nothing is written to any database (AGENTS.md §2.3): the result is files.
 */
export interface PersonalCsvHost {
  readonly allLinks: { readonly value: Link[] };
  bookOf(ref: BookRef): SourceBook | undefined;
  isLibrarySource(sourceId: string): boolean;
  notify(kind: NoticeKind, text: string, details?: string[]): void;
  runTask<T>(label: string, run: (opts: CallOptions) => Promise<T>): Promise<T | null>;
}

export interface PersonalCsvBundle {
  files: PersonalCsvFile[];
  rows: number;
  /** links the format cannot say, each with its reason */
  skipped: PersonalSkip[];
  /** problems the import would refuse the file for (empty when the files are clean) */
  problems: PersonalCsvProblem[];
  /** rows left out because a links.csv the caller already has holds them (PrepareOptions.listed) */
  listed?: number;
}

export interface PrepareOptions {
  /** these links' ids, not the whole project (the folder-repository runner writes only the links its run made: src/cli/run.ts) */
  only?: ReadonlySet<string>;
  /** personalRowKey of the rows the existing links.csv files hold: such a row is not written again */
  listed?: ReadonlySet<string>;
  /**
   * The name a row gives its personal book, from the book's title (default: the title). A build that names books by their file
   * names as they are (Otzarya-Unofficial-Books) needs the file name where the title rules changed it ("א  ב" → "א ב").
   */
  sourceName?: (title: string) => string;
}

export class PersonalCsvState {
  constructor(
    private readonly host: PersonalCsvHost,
    private readonly service: Pick<BooksService, "headings" | "lines">,
    private readonly saver: Saver,
  ) {}

  /** The files for the project's links between personal books and the official library; null when cancelled or there is nothing to say. */
  async prepare({ only, listed, sourceName }: PrepareOptions = {}): Promise<PersonalCsvBundle | null> {
    const links = this.host.allLinks.value.filter((l) => l.provenance !== "db" && (!only || only.has(l.id)));
    const personal = (b: BookRef) => {
      const sb = this.host.bookOf(b);
      return !!sb && !this.host.isLibrarySource(sourceIdOfBookKey(sb.key));
    };
    const official = (b: BookRef) => {
      const sb = this.host.bookOf(b);
      return !!sb && this.host.isLibrarySource(sourceIdOfBookKey(sb.key));
    };
    // the headings of the official targets and the content lines of the personal sources, read once each
    const targets = new Map<string, BookHeading[]>();
    const content = new Map<string, Set<number>>();
    const lengths = new Map<string, number>();
    const ok = await this.host.runTask("קורא את הכותרות והשורות של הספרים…", async (opts) => {
      for (const l of links)
        for (const [mine, other] of [[l.source, l.target], [l.target, l.source]] as const) {
          if (!personal(mine.book) || !official(other.book)) continue;
          if (!targets.has(other.book.key)) targets.set(other.book.key, await this.service.headings(other.book.key, opts));
          if (!content.has(mine.book.key)) {
            const lines = await this.service.lines(mine.book.key, 0, Number.MAX_SAFE_INTEGER, opts);
            lengths.set(mine.book.key, lines.reduce((m, x) => Math.max(m, x.index + 1), 0));
            content.set(mine.book.key, new Set(lines.filter((x) => x.heading === null && stripTags(x.text).trim() !== "").map((x) => x.index)));
          }
        }
      return true;
    });
    if (ok === null) return null;
    // each target book's headings of level 2+ in line order, once; a place is memoised per (book, line)
    const ordered = new Map<string, BookHeading[]>();
    const sorted = (bookKey: string): BookHeading[] | null => {
      let list = ordered.get(bookKey);
      if (!list) {
        const hs = targets.get(bookKey);
        if (!hs) return null;
        list = hs.filter((h) => h.level > 1).sort((a, b) => a.line - b.line);
        ordered.set(bookKey, list);
      }
      return list;
    };
    // how many headings of each book say the same place: such a heading does not name one place
    const repeats = new Map<string, Map<string, number>>();
    const repeated = (bookKey: string, place: string): boolean => {
      let counts = repeats.get(bookKey);
      if (!counts) {
        counts = new Map();
        for (const h of sorted(bookKey) ?? []) {
          const t = placeOfHeading(stripTags(h.text).trim());
          counts.set(t, (counts.get(t) ?? 0) + 1);
        }
        repeats.set(bookKey, counts);
      }
      return (counts.get(place) ?? 0) > 1;
    };
    const placed = new Map<string, string | null>();
    const { rows: made, skipped } = personalLinkRows(links, {
      isPersonal: personal,
      isOfficial: official,
      contentLine: (b, line) => content.get(b.key)?.has(line) ?? false,
      // the lines read are the book's length: a range end of a hostile file never walks past them
      lineCount: (b) => lengths.get(b.key),
      ambiguousPosition: (side) => {
        const place = placed.get(`${side.book.key}\u0000${side.line}`);
        return !!place && repeated(side.book.key, place);
      },
      positionOf: (side) => {
        const key = `${side.book.key}\u0000${side.line}`;
        if (placed.has(key)) return placed.get(key)!;
        const hs = sorted(side.book.key);
        let found: string | null = null;
        if (hs) {
          // the last heading (of level 2+) at or before the line; of several on one line the later one, as the scan chose
          let lo = 0;
          let hi = hs.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (hs[mid]!.line <= side.line) lo = mid + 1;
            else hi = mid;
          }
          const best = lo > 0 ? hs[lo - 1] : undefined;
          found = (best ? placeOfHeading(stripTags(best.text).trim()) : "") || null;
        }
        placed.set(key, found);
        return found;
      },
    });
    const named = sourceName ? made.map((r) => ({ ...r, sourceBook: sourceName(r.sourceBook) })) : made;
    const rows = listed ? named.filter((r) => !listed.has(personalRowKey(r))) : named;
    const headingTexts = new Map<string, Set<string>>();
    for (const b of [...this.host.allLinks.value.flatMap((l) => [l.source.book, l.target.book])]) {
      const hs = targets.get(b.key);
      if (hs && !headingTexts.has(b.title)) headingTexts.set(b.title, new Set(hs.map((h) => placeOfHeading(stripTags(h.text).trim()))));
    }
    const problems = validatePersonalRows(rows, { targetExists: (t) => headingTexts.has(t), positionExists: (t, p) => headingTexts.get(t)?.has(p) ?? false });
    return { files: writePersonalLinksCsv(rows).files, rows: rows.length, skipped, problems, ...(listed && { listed: made.length - rows.length }) };
  }

  /** Saves the files: one links.csv as it is, several as one ZIP with the folders the personal-database build expects. */
  save(bundle: PersonalCsvBundle): void {
    if (!bundle.files.length) return void this.host.notify("warning", "אין קישורים בין ספר אישי לספר של המאגר הרשמי, ולכן אין מה לייצא.");
    const data = zipBundle(bundle.files.map((f) => ({ path: `${f.folder}/${f.name}`, text: f.text })));
    this.saver.save(`קישורים-לספרייה-האישית-${localDateStamp()}.zip`, data, "application/zip");
  }
}


