import type { BookRef } from "../../../core/links/model";
import { amudOnlyAt, CHAPTER_ORDINALS, closesAt, opensAt, pageShaped, parseAddress, type AddrElem, type Address, type Kind } from "./address";
import { collectionOf, COMMON_TITLES, normTitle, rambamNameKey, SA_PARTS, saSpelling, TIER_RANK, type AliasIndex, type AliasMatch, type AliasTarget, type Collection } from "./aliases";
import { looseWord, type NamedUnit, type NamedUnitIndex, type UnitKind } from "./named";
import { toGematria } from "../../../core/text/gematria";
import { numeralOf, strictValue } from "./numbers";
import { CHAPTER_OPENINGS } from "./knowledge";
import { partNamed } from "./resolve";
import { StructureTracker, type InternalRef } from "./self";
import { citationTokens, hasHebrewText, unifyFinals, wordShape, type Tok } from "./text";

/*
 * Citation spans in one line: a book name followed by a location ("בראשית א, ב", "ב"ק (דף לג ע"ב)",
 * "רמב"ם הל' שבת פ"א ה"ב", "או"ח סי' כ"ז"), the reversed form ("פ"ג מהל' תרומות", "בפ"ק דכריתות
 * (דף ה')") and "ibid" ("(שם)", "שם פסוק ד", "בחולין שם"). Pure; the scanner keeps the ibid context
 * across lines and chunks. Which book a citation means is decided later, by resolution: a name may
 * stand for several books (ברכות: the Bavli, or the Mishna with a chapter/mishna location).
 *
 * False-positive guards (REUSE_MATRIX §4.4, §5.6, LinkerToOtzaria's rules as ideas):
 *   • the location must be real evidence (address.ts: a marker, quote marks, brackets, or two numbers);
 *   • a name that is itself a numeral (ט"ז, מ"א) counts only before an explicit marker;
 *   • a month name or "לחודש" after the numbers makes it a date ("שבת ט"ו בשבט");
 *   • "ד"ה" right after a Talmud location points INTO a commentary: only with that commentary's name;
 *   • a commentator's name right before ("תוס' (מנחות צג.)", "רמב"ן (ב"ב לה.)") retargets the citation
 *     to that commentary when the library has it, and drops it otherwise;
 *   • the source book itself is never a target.
 */

export type IbidKind = "none" | "full" | "partial" | "book";

export interface Citation {
  /** order of detection in the run */
  readonly seq: number;
  /** 0-based source line */
  readonly line: number;
  /** raw offsets of the span in the line's anchor text */
  readonly rawStart: number;
  readonly rawEnd: number;
  /** the span as written (quote marks normalised), for reasons and tests */
  readonly text: string;
  readonly candidates: readonly AliasTarget[];
  /** the name as matched ("ב"ק"), or "שם" for ibid */
  readonly name: string;
  readonly elems: readonly AddrElem[];
  readonly evidence: Address["evidence"];
  readonly bracketed: boolean;
  readonly ibid: IbidKind;
  /** seq of the citation an ibid refers to */
  readonly ibidOf?: number;
  /**
   * forward: name then location; reversed: "פ"ג מהל' שבת"; relative: "לעיל/לקמן" + daf of the base book;
   * named: a unit cited by its name ("בפרק הזהב", "בפרשת וירא"), maybe with a location after it;
   * internal: a place in the citing book itself ("לעיל סי' ה", "לקמן כלל ז") — self.ts
   */
  readonly form: "forward" | "reversed" | "relative" | "named" | "internal";
  /** form "internal" (and an ibid of one): which way it points and where it was written */
  readonly internal?: InternalRef;
  /**
   * the words after "ד"ה" when the citation was moved to a commentator ("תוס' … ד"ה רבי מאיר"): the
   * commentator's line on the daf is the one whose heading starts with them (engine.ts, refineDibur)
   */
  readonly dh?: readonly string[];
  /** form "named": the unit the name stands for */
  readonly unit?: CitedUnit;
  /** a collection word right before ("ירושלמי", "רמב"ם", "גמ'") */
  readonly qualifier?: Collection;
  /** the citation was moved to a commentary named right before it ("תוס'") */
  readonly commentator?: string;
  /** the books it named before it was moved to the commentary: "ושם תוד"ה" after "רש"י … ד"ה" is on the same tractate */
  readonly movedFrom?: readonly AliasTarget[];
  readonly numericName: boolean;
  /**
   * the rule that read the book or the place, beyond the form (engine.ts scores and explains it):
   * "rambam-topic-full" / "-first" / "-initials" — "רמב"ם פ"ט מתרומות"; "base-daf" — "דף לה" in a commentary on a tractate
   */
  readonly rule?: string;
  /** the chapter was written as an ordinal word ("בפרק קמא דסנהדרין") */
  readonly ordinal?: true;
  /** one bare Arabic number and a plain Hebrew word after it ("הוריות 10 סעיפים"): maybe a count, not an address */
  readonly quantityLike?: true;
  /**
   * the part of the Shulchan Aruch the context names ("ביו"ד סי' קצ"ו … [משכנות יעקב סי' מ"ג]"): written before the citation in its
   * line or up to PART_WINDOW lines before, a heading of the citing book, or the part its title is on. A book in parts whose
   * simanim restart in each is resolved in that part (engine.ts, issue #42 C20).
   */
  readonly partContext?: string;
}

/** A chapter or parsha cited by its name. */
export interface CitedUnit {
  readonly kind: UnitKind;
  /** the name as the library's structure writes it, or as written for a level of a named book */
  readonly name: string;
  /** the cited words' loose key (named.ts): how the unit is found in another book's structure or references */
  readonly key: string;
  /** the unit in the book the names were read from (a Bavli tractate, a book of the Torah); absent for a
   * level of a named book's references ("בזוהר פרשת ויקהל") */
  readonly base?: NamedUnit;
  /** how the book was told: named next to the unit, the commentary's base, or the name alone */
  readonly context: "named" | "base" | "unique";
  /** the words written are only the start of the structure's name ("פרק האשה" for "האשה שהיא עושה") */
  readonly partial: boolean;
  /**
   * a name several tractates share, told apart only by the daf after it ("בפ' כיצד (י"ט ע"א)"): the unit
   * in each candidate book; the daf must fall inside one of them (engine.ts)
   */
  readonly bases?: readonly NamedUnit[];
  /** the name was written as its initials ("פ' אע"פ") */
  readonly initials?: boolean;
}

export interface DetectOptions {
  /** resolve "שם" (ibid). Default true. */
  readonly ibid?: boolean;
  /** how many lines back "שם" may reach (no heading between). Default 6. */
  readonly ibidWindow?: number;
  /** the citing book itself: "לעיל סי' ה" / "לקמן כלל ז" link inside it (self.ts). Without it, no internal references. */
  readonly self?: BookRef;
}

const MONTHS = new Set(["תשרי", "חשון", "חשוון", "מרחשון", "כסלו", "כסליו", "טבת", "שבט", "אדר", "ניסן", "אייר", "איר", "סיון", "סיוון", "תמוז", "אב", "אלול", "לחודש", "לחדש", "בחודש", "בחדש", "לירח"].map(unifyFinals));

/** collection words; a prefix letter (ב, ו, ה, ל, כ, ד) may be glued to them */
const QUALIFIERS: readonly (readonly [string, Collection])[] = [
  ["ירושלמי", "yerushalmi"], ["ירוש'", "yerushalmi"],
  ["גמ'", "bavli"], ["גמרא", "bavli"], ["בבלי", "bavli"], ['ש"ס', "bavli"], ["תלמוד", "bavli"], ["גמרא'", "bavli"],
  ["משנה", "mishna"], ["מתני'", "mishna"], ["מתניתין", "mishna"], ["תנן", "mishna"], ["משנה'", "mishna"],
  ["תוספתא", "tosefta"],
  ['רמב"ם', "rambam"], ["רמבם", "rambam"],
  ["טור", "tur"],
  ['שו"ע', "sa"], ["שולחן", "sa"], ["שלחן", "sa"],
];

/** commentator names whose commentary a Talmud/Tanakh citation may point into */
const COMMENTATORS: readonly (readonly [string, string])[] = [
  ["תוס'", "תוספות"], ["תוספות", "תוספות"], ["תוספ'", "תוספות"],
  ['רש"י', 'רש"י'], ['פרש"י', 'רש"י'], ['פירש"י', 'רש"י'],
  ['רמב"ן', 'רמב"ן'], ['רשב"א', 'רשב"א'], ['ריטב"א', 'ריטב"א'], ['ר"ן', 'ר"ן'], ['רא"ש', 'רא"ש'], ['רי"ף', 'רי"ף'],
  ['מהרש"א', 'מהרש"א'], ['רשב"ם', 'רשב"ם'], ['מאירי', "מאירי"], ['מהרש"ל', 'מהרש"ל'], ['רע"ב', 'ברטנורא'], ["ברטנורא", "ברטנורא"],
  ['תוי"ט', "תוספות יום טוב"], ['אבן עזרא', "אבן עזרא"], ['ראב"ע', "אבן עזרא"], ['רד"ק', 'רד"ק'],
  // "תו' ב"ק כ"ג ע"ב ד"ה ואי": the shortest form books write תוספות
  ["תו'", "תוספות"],
  // "תוד"ה" — תוספות דיבור המתחיל, one word
  ['תוד"ה', "תוספות"],
  // commentators on the Tanakh by one word ("והמלבי"ם [תהלים עח, נ]")
  ['מלבי"ם', 'מלבי"ם'], ['רלב"ג', 'רלב"ג'], ["ספורנו", "ספורנו"], ["אברבנאל", "אברבנאל"],
];

const PREFIX_LETTERS = /^[ובהלכדמש]{1,2}/;

function shapeOf(t: Tok, stripPrefix: number): string {
  const s = wordShape(t);
  return stripPrefix ? s.slice(stripPrefix) : s;
}

/** The word as one of `list`, allowing up to two glued prefix letters. */
function wordIn<T>(t: Tok | undefined, list: readonly (readonly [string, T])[]): T | null {
  if (!t || t.kind !== "word") return null;
  // a map per list, and its words' letters: most words of a line are none of them (the scan calls this per word)
  let m = WORD_LISTS.get(list) as { byShape: Map<string, T>; keys: Set<string> } | undefined;
  if (!m) {
    m = { byShape: new Map(list.map(([w, v]) => [w, v] as const)), keys: new Set(list.map(([w]) => unifyFinals(w.replace(/["']/g, "")))) };
    WORD_LISTS.set(list, m);
  }
  for (let p = 0; p <= 2; p++) {
    if (p && !PREFIX_LETTERS.test(t.text.slice(0, p))) break;
    if (!m.keys.has(p ? t.key.slice(p) : t.key)) continue;
    const v = m.byShape.get(shapeOf(t, p));
    if (v !== undefined) return v;
  }
  return null;
}
const WORD_LISTS = new WeakMap<object, unknown>();

export class CitationScanner {
  readonly citations: Citation[] = [];
  private seq = 0;
  private last: { c: Citation; line: number; elems: readonly AddrElem[] } | null = null;
  /** the last citation of a daf of the Gemara — kept across headings (implicit(): "(דף כ"ח)" in the ב"ח) */
  private lastTalmud: { c: Citation; line: number } | null = null;
  /** the last citation is beyond the ibid window (FAR_WINDOW at most) */
  private lastFar = false;
  private lastLineSeen = -1;
  private headingSince = false;
  /** spans that looked like citations but were dropped, by reason (for the notes) */
  readonly dropped = new Map<string, number>();
  /** the last part of the Shulchan Aruch named: in the text (with its line), or by a heading of the citing book (held until another) */
  private lastPart: { part: string; line: number; heading: boolean } | null = null;
  /** the parts named in the line being scanned, by token */
  private linePart: { at: number; part: string }[] = [];
  /** the part the citing book's title is on ("פתחי תשובה על שולחן ערוך יורה דעה"), the context's last resort */
  private readonly titlePart: string | null;
  private readonly ibidOn: boolean;
  private readonly window: number;
  /** the book a commentary is on ("… על גיטין"), the target of "לעיל"/"לקמן"; per line in a book of partBases */
  private base: AliasTarget | null;
  /**
   * A work named a Shulchan Aruch whose parts are its own first level ("שולחן ערוך הרב, אורח חיים, תלו, יח",
   * "קול יעקב על שולחן ערוך, אורח חיים, …"): the part of the Shulchan Aruch each line is in, by name. Its
   * simanim are the Shulchan Aruch's, so a bare "כמו שנתבאר בסימן תל"ג" is that siman of the line's part.
   */
  private readonly partBases: ReadonlyMap<string, AliasTarget> | null;
  /** the citing book's own levels, for its internal references (self.ts) */
  readonly structure: StructureTracker;
  private readonly selfTarget: AliasTarget | null;

  constructor(
    private readonly aliases: AliasIndex,
    private readonly sourceKey: string,
    options: DetectOptions = {},
    private readonly sourceTitle = "",
    /** chapter and parsha names (from the library's alt_toc); without it no unit is cited by name */
    private readonly units?: NamedUnitIndex,
  ) {
    this.ibidOn = options.ibid ?? true;
    this.window = options.ibidWindow ?? 6;
    this.base = baseOf(aliases, sourceTitle);
    this.partBases = this.base ? null : saPartBases(aliases, sourceTitle);
    this.structure = new StructureTracker(sourceTitle);
    this.selfTarget = options.self ? { book: options.self, tier: "derived", collection: collectionOf(options.self.title) } : null;
    this.glossary = glossaryOf(sourceTitle);
    this.titlePart = partNamed(sourceTitle.replace(/,/g, " "));
  }

  /** the commentator whose words this book is a glossary of ("אוצר לעזי רש"י" → רש"י), or null */
  private readonly glossary: CommentatorGlossary | null;

  /** "<book> רבה" for books of the Tanakh, when the library has it */
  private midrashOf(targets: readonly AliasTarget[]): AliasTarget[] {
    const out: AliasTarget[] = [];
    for (const t of targets) for (const x of this.aliases.lookup(`${normTitle(t.book.title)} רבה`)?.targets ?? []) if (x.tier === "title" && !out.some((y) => y.book.key === x.book.key)) out.push({ ...x, tier: "derived" });
    return this.own(out);
  }

  /** Feeds one line (in book order). Heading lines are not linked but break the ibid chain. `heRef`: the line's own reference, for internal references. */
  scanLine(line: number, text: string, heading: number | null, heRef?: string | null): void {
    if (heading !== null) {
      this.headingSince = true;
      this.structure.heading(heading, text);
      this.contextCache = undefined;
      const part = partNamed(text);
      if (part) this.lastPart = { part, line, heading: true };
      return;
    }
    this.structure.content(heRef);
    if (this.partBases) {
      const first = this.structure.here().keys?.[0];
      this.base = first?.startsWith("$") ? (this.partBases.get(saSpelling(first.slice(1))) ?? null) : null;
    }
    const toks = citationTokens(text);
    if (!hasHebrewText(toks)) return;
    if (this.last && (line - this.last.line > FAR_WINDOW || this.headingSince)) this.last = null;
    // past the window, "שם" with a place of its own may still reach the last citation ("ibid-far"); "(שם)" alone may not
    this.lastFar = !!this.last && line - this.last.line > this.window;
    this.headingSince = false;
    this.lastLineSeen = line;
    // the parts of the Shulchan Aruch this line names ("ביו"ד", "בחושן משפט"), for the context of its citations (partContext)
    this.linePart = [];
    for (let i = 0; i < toks.length; i++) {
      const part = partMentionAt(toks, i);
      if (part) this.linePart.push({ at: i, part });
    }
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.kind !== "word") continue;
      const next = this.yalkut(toks, i, line) ?? this.forward(toks, i, line) ?? this.authorPart(toks, i, line) ?? this.responsa(toks, i, line) ?? this.rambamNamed(toks, i, line) ?? this.numericTanakh(toks, i, line) ?? this.otherChapter(toks, i, line) ?? this.named(toks, i, line) ?? this.reversed(toks, i, line) ?? this.relative(toks, i, line) ?? this.internal(toks, i, line) ?? this.dibur(toks, i, line) ?? this.commentatorIbid(toks, i, line) ?? this.bareNamed(toks, i, line) ?? (this.ibidOn ? (this.ibid(toks, i, line) ?? this.implicit(toks, i, line) ?? this.contextDaf(toks, i, line)) : null);
      if (next !== null) i = next - 1;
    }
    const named = this.linePart.at(-1);
    if (named) this.lastPart = { part: named.part, line, heading: false };
  }

  /** The part of the Shulchan Aruch the context of a citation at toks[from] names (Citation.partContext), or undefined. */
  private partContextAt(from: number, line: number): string | undefined {
    let here: string | undefined;
    for (const x of this.linePart) if (x.at < from) here = x.part;
    if (here) return here;
    const last = this.lastPart;
    if (last && (last.heading || line - last.line <= PART_WINDOW)) return last.part;
    return this.base ? (partNamed(this.base.book.title) ?? this.titlePart ?? undefined) : (this.titlePart ?? undefined);
  }

  /**
   * The Yalkut Shimoni by the parasha or the book of the Tanakh it is arranged by, and its remez: "ובילקוט (בשלח רמז
   * רנ"ח)", "בילקוט בישעי' (רמז שצ"ג)", "(ילקוט יחזקאל רמז שעג)" — the remez in the Yalkut on the
   * Torah or on the Nach, which the parasha / the book tells apart (their remazim are numbered each from א). Without a
   * remez, a parasha of the Torah is that parasha's section of the Yalkut on the Torah (its alt_toc "פרשות"), a whole unit:
   * "בילקוט פרשת משפטים" (before, the parasha was read in the Torah itself). "ילקוט" is no name in the index (several
   * books are called so), so it is read here, before the names.
   */
  private yalkut(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!YALKUT_WORD.test(wordShape(t))) return null;
    let k = i + 1;
    if (isWord(toks[k], "שמעוני")) k++;
    const open = opensAt(toks, k);
    if (open) k++;
    const w = toks[k];
    if (w?.kind === "word" && (/^ו?ב?(?:פרשת|פרשה)$/.test(w.text) || (w.geresh && /^ו?ב?פר?$/.test(w.text)))) k++;
    const torah = this.aliases.lookup("ילקוט שמעוני על התורה")?.targets.find((x) => x.tier === "title");
    const nach = this.aliases.lookup('ילקוט שמעוני על נ"ך')?.targets.find((x) => x.tier === "title");
    let book: AliasTarget | undefined;
    let unit: CitedUnit | null = null;
    const parsha = this.units?.matchAt(toks, k, ["parsha"]);
    const full = parsha ? parsha.matches.filter((x) => x.full && x.unit.kind === "parsha") : [];
    let at: number;
    if (parsha && full.length && new Set(full.map((x) => x.unit.name)).size === 1) {
      book = torah;
      const name = full[0]!.unit.name;
      unit = { kind: "parsha", name, key: toks.slice(k, parsha.to).map((x) => looseWord(x.key)).join(" "), context: "named", partial: false };
      at = parsha.to;
    } else {
      // a book of the Nach ("בישעי'", "תלים"); a book of the Torah is its first parasha, read above
      const m = this.aliases.matchAt(toks, k).find((x) => (x.prefix === "" || x.prefix === "ב") && x.entry.targets.length > 0 && x.entry.targets.every((y) => y.collection === "tanakh" && !TORAH_BOOKS.has(normTitle(y.book.title))));
      if (!m) return null;
      book = nach;
      at = m.to;
    }
    if (!book) return null;
    // the remez, with its word: "רמז שצ"ג". A numeral alone is not read — "בילקוט (תהלים מ"ג)" is the psalm, not remez 43
    // (the hand check of HELDOUT4 found it so)
    const inner = opensAt(toks, at);
    const from = inner ? at + 1 : at;
    const addr = parseAddress(toks, from, { enclosed: open || inner });
    const remez = addr && addr.elems.length === 1 && addr.elems[0]!.kind === "remez" ? addr.elems[0]! : null;
    const cands = this.own([book]);
    if (!cands.length) return this.drop("self");
    if (remez) {
      const to = (open || inner) && addr!.closed ? addr!.to + 1 : addr!.to;
      return this.emit(toks, line, { from: i, to, candidates: cands, name: wordShape(t), elems: [{ ...remez, kind: "remez", explicit: true }], evidence: "strong", bracketed: !!addr!.closed, ibid: "none", form: "forward", numericName: false, commentators: false, rule: "yalkut-remez" });
    }
    if (!unit || addr) return null;
    return this.emitUnit(toks, line, i, open && closesAt(toks, at) ? at + 1 : at, cands, unit, null, false, "yalkut-parsha");
  }

  private drop(reason: string): null {
    this.dropped.set(reason, (this.dropped.get(reason) ?? 0) + 1);
    return null;
  }

  /** "<name> <location>" or "<name> שם" at toks[i]; returns the index past the citation. */
  private forward(toks: readonly Tok[], i: number, line: number): number | null {
    // "בכסף משנה פ"ג דנדרים", "בלחם משנה פ"ג מהל' נדרים": a commentary on the Rambam named before a reversed
    // citation is whose words on it (reversed() moves the citation there), not "כסף" and a mishna 83
    if (rambamCommentatorAt(toks, i) && perekAt(toks, i + 2)) return null;
    const matches = this.aliases.matchAt(toks, i);
    for (const m of matches) {
      // "כמ"ש באה"ע סי' קמ"א": a name that is also running text ("מ"ש" — מה שכתב) is a name only after a chapter ("פ"ב דמ"ש")
      if (RUNNING_TEXT_NAMES.has(m.entry.text)) continue;
      // "בחולין שם", "בנזיר (שם)": the book with the last citation's location
      const shem = isWord(toks[m.to], "שם") ? m.to + 1 : opensAt(toks, m.to) && isWord(toks[m.to + 1], "שם") && closesAt(toks, m.to + 2) ? m.to + 3 : -1;
      if (this.ibidOn && shem > 0 && this.last && (!this.lastFar || !this.last.c.ibid || this.last.c.ibid === "none")) {
        const cands = this.own(m.entry.targets).filter((c) => this.last!.c.candidates.some((p) => p.book.key === c.book.key));
        if (cands.length) {
          const end = shem;
          return this.emit(toks, line, { from: i, to: end, candidates: cands, name: m.entry.text, elems: this.last.elems, evidence: "strong", bracketed: false, ibid: "book", ibidOf: this.last.c.seq, form: "forward", numericName: false, m, ...(this.lastFar && { rule: "ibid-far" }) });
        }
      }
      // "והמג"א (שם ב)", "הב"י [שם ד]", "ומג"א שם ב": "שם" opening the place after a name is the word (the place just cited), never the
      // numeral 340. The same book as the last citation: its place with the deepest level replaced ("המג"א (תרלב ג) … והמג"א (שם ב)" is
      // siman 632, ס"ק 2); another book, or none cited before: no place to take it from, so no citation at all (a link to siman 340 would be
      // wrong; measured in שלמי כהן סוכה: 56 "high" links to siman 340 of the Mishna Berura and the Magen Avraham)
      const shemAt = opensAt(toks, m.to) ? m.to + 1 : m.to;
      if (isWord(toks[shemAt], "שם") && !closesAt(toks, shemAt + 1)) {
        const bracketed = shemAt > m.to;
        const last = this.ibidOn && this.last && (!this.lastFar || !this.last.c.ibid || this.last.c.ibid === "none") ? this.last : null;
        const cands = last ? this.own(m.entry.targets).filter((c) => last.c.candidates.some((p) => p.book.key === c.book.key)) : [];
        const addr = last && cands.length ? parseAddress(toks, shemAt + 1, { enclosed: bracketed }) : null;
        const elems = last && addr ? mergeIbid(last.elems, addr.elems) : null;
        if (!last || !addr || !elems) {
          this.drop("ibid-shem-not-a-number");
          // skipped whole (a bracket up to its end): left in the text, its "שם" would be read as the last citation's own place, of another book
          let end = shemAt + 1;
          if (bracketed) for (let k = 0; k < 6 && end < toks.length && !closesAt(toks, end); k++) end++;
          return bracketed && end < toks.length ? end + 1 : shemAt + 1;
        }
        return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: m.entry.text, elems, evidence: addr.evidence, bracketed, ibid: "partial", ibidOf: last.c.seq, form: "forward", numericName: false, m, ...(this.lastFar && { rule: "ibid-far" }) });
      }
      // "ב"ח ח"מ סי' ר"ב", "טור או"ח סי' א": a part of the Tur / Shulchan Aruch after the name
      const sec = m.entry.targets.some((t) => t.section) ? null : sectionAt(toks, m.to);
      // "תנחומא, משפטים ב", "בזוה"ק בשלח (נב:)", "זוה"ק (כי תשא קפח.)": a named level of the book's own
      // references (its parshiyot), then the place under it
      const level = sec ? null : this.namedLevel(toks, i, line, m);
      if (level !== null) return level;
      // "טור או"ח תרסה", "בית יוסף או"ח תמז": after a part of the Shulchan Aruch / the Tur, one bare numeral is its siman
      const secAddr = sec ? parseAddress(toks, sec.next) : null;
      const ps = sec && !secAddr ? partSiman(toks, sec.next) : null;
      // "(קהלת רבה פרשה ז')", "בויקרא רבה סוף פ"ד", "(ויק"ר רפכ"ב)", "(ב"ר ספמ"ז)": a parasha of a Midrash Rabbah
      const rabbah = !sec && m.entry.targets.length && m.entry.targets.every((t) => isRabbah(t.book.title)) ? rabbahParsha(toks, m.to) : null;
      const parsed = rabbah || secAddr || ps || parseAddress(toks, m.to, { enclosed: opensBefore(toks, i), dafLetter: m.entry.targets.some(onBavli) && !m.entry.targets.some((t) => t.book.title === "שבת") });
      // "בראשית א.", "ויקרא רבה ג": one bare numeral where the words end, after a book by chapters (issue #42 C21) — a loose form
      const single = sec ? null : singleBareAt(toks, i, m, parsed);
      const addr = single ?? parsed;
      if (!addr) continue;
      // "ע"ז נ"ב ע"א", "ר"ה לב.": a tractate whose name is a numeral, with a daf and its amud
      // …or "ע"ז כ"ו א'": a quoted daf and a lone amud letter
      const amudLetterAfter = addr.elems.length === 2 && addr.elems[0]!.numeral.form === "gershayim" && addr.elems[1]!.kind === "?" && addr.elems[1]!.n <= 2 && addr.elems[1]!.numeral.form !== "gershayim" && addr.elems[1]!.numeral.form !== "digits";
      const dafOfTractate = (addr.elems[0]!.amud !== undefined || addr.elems[0]!.maybeAmud !== undefined || amudLetterAfter) && m.entry.targets.some((t) => t.collection === "bavli");
      // "(תה' צט ז)": a Tanakh name that is also a numeral, with chapter and verse in brackets closing after them
      // …or a chapter alone written as a numeral ("(תה' נט)")
      const bracketVerse = opensBefore(toks, i) && addr.closed && (addr.elems.length === 2 || (addr.elems.length === 1 && !addr.elems[0]!.numeral.common)) && addr.elems.every((e) => e.kind === "?") && m.entry.targets.every((t) => t.collection === "tanakh");
      // "שמ"א ג ד" outside brackets (issue #42 C21): a name of three letters or more that is also a numeral, then chapter and verse
      // as two bare numerals that are no words — not after a word that a number follows ("סי' שמ"א ג", "בשנת שמ"א")
      const numericVerse = m.entry.numeric && !bracketVerse && m.entry.targets.every((t) => t.collection === "tanakh") && m.entry.text.replace(/["']/g, "").length >= 3 && addr.elems.length === 2 && addr.elems.every((e) => e.kind === "?" && !e.numeral.common && e.numeral.form !== "digits" && e.amud === undefined && e.maybeAmud === undefined && e.to === undefined) && !numberWordBefore(toks, i);
      if (m.entry.numeric && !addr.elems[0]!.explicit && !dafOfTractate && !bracketVerse && !numericVerse) {
        this.drop("numeric-name");
        continue;
      }
      if (isDate(toks, addr.to)) return this.drop("date");
      // "לכבוד [שבת (95)]": digits alone in a bracket of their own are a note's number, not a daf
      if (addr.bracketed && addr.elems.length === 1 && addr.elems[0]!.numeral.form === "digits" && addr.elems[0]!.amud === undefined) return this.drop("note-number");
      // "בשני דברים א'", "כמה שבועות ב'": a title that is an everyday word after a number or a quantifier is the word
      if (m.entry.targets.some((t) => COMMON_TITLES.has(t.book.title)) && quantifierBefore(toks, i)) return this.drop("quantity");
      // "ובשו"ת חת"ס או"ח סי' ס"ב": a part of the Shulchan Aruch named alone, right after a work of responsa, is that work's part
      if (m.entry.targets.every((t) => t.collection === "sa") && isSaPartAlone(m.entry.text) && responsaWordBefore(toks, i)) return this.drop("part-of-another-work");
      let cands = this.own(m.entry.targets);
      // "תוס' חולין ק"ט א'": a name that opens with a commentator's ("תוס'" — the database gives "תוס' חולין" to
      // תוספות, פסקי תוספות and the Tosefta alike) is that commentator's own commentary when it is among them
      const opener = wordIn(toks[i], COMMENTATORS);
      if (opener && m.to > i + 1) {
        const own = cands.filter((c) => keyOfName(c.book.title.split(" על ")[0]!) === keyOfName(opener));
        if (own.length) cands = own;
      }
      let elems = addr.elems;
      // "(דברים ד' ל"ט)", "(משלי ד' י"ח)": "ד'" and a numeral is "דף ל"ט" only in a book of dafim — in the Tanakh it is
      // chapter 4 and the verse (LINKER links them so; before, the citation was dropped as a daf of Deuteronomy)
      let readAs: string | undefined;
      const d0 = elems[0]!;
      if (d0.daletGeresh && elems.length === 1 && cands.length && cands.every((c) => c.collection === "tanakh")) {
        elems = [{ kind: "?", n: 4, explicit: false, numeral: { n: 4, form: "geresh", common: true } }, { kind: "?", n: d0.n, explicit: false, numeral: d0.numeral, ...(d0.to !== undefined && { to: d0.to }) }];
        readAs = "dalet-four";
      }
      // "בטור חו"מ סימן רס"ב ס"ט": a paragraph of the Tur (its second level), which the Tur's index did not allow before
      if (cands.length && cands.every((c) => c.collection === "tur") && elems.some((e) => e.kind === "seif")) readAs = "tur-seif";
      if (ps && addr === ps) readAs = "part-siman";
      if (rabbah && addr === rabbah) readAs = "rabbah-parsha";
      if (numericVerse) readAs = "numeric-name-verse";
      if (single) readAs = "single-bare";
      // "ברכות פרק בתרא דף נ"ו", "במסכת כתובות פרק בתרא": a chapter by an ordinal word is the Gemara's
      if (elems[0]!.ordinal && cands.some((x) => x.collection === "bavli") && !qualifierBefore(toks, i)) cands = cands.filter((x) => x.collection === "bavli");
      // "ובמדרש רבה [ויקרא פכ"ב]", "ברבות [בראשית פי"א]", "ובמד"ר [במדבר פי"ב]": the midrash on that book, not the book
      if (m.entry.targets.every((t) => t.collection === "tanakh") && rabbahBefore(toks, i)) {
        const midrash = this.midrashOf(m.entry.targets);
        if (!midrash.length) return this.drop("midrash-not-in-library");
        // "במד"ר בראשית רפ"ה": the start / end of a parasha, or "פרשה X" (rabbahParsha)
        const rp = rabbahParsha(toks, m.to);
        const a = rp ?? addr;
        return this.emit(toks, line, { from: i, to: a.bracketed && a.closed ? a.to + 1 : a.to, candidates: midrash, name: m.entry.text, elems: rp ? rp.elems : elems, evidence: a.evidence, bracketed: a.closed, ibid: "none", form: "forward", numericName: false, commentators: false, rule: "midrash-rabbah" });
      }
      // "שו"ת הרשב"א ח"ו סי' ה": a work in parts, each its own book ("… חלק ו"): the part picks the book
      const part = elems[0]!.kind === "chelek" && elems.length > 1 ? this.partBook(m, elems[0]!.n) : null;
      if (part) {
        cands = this.own(part);
        elems = elems.slice(1);
      }
      if (sec && addr.from === sec.next) cands = withSection(cands, sec.part);
      // "נ"ב עיין במג"א סק"א" in a commentary on the Shulchan Aruch: a ס"ק with no siman is in the siman the citing
      // line is on (its own reference), in a commentary on the same part
      let rule: string | undefined = part ? "part-book" : readAs;
      // "סי' ר"ח במג"א ס"ק ז'", "(עיין סימן תקסח במגן אברהם ס"ק י"א)": the siman written right before the name
      if (elems[0]!.kind === "sk" && cands.some((c) => c.collection === "sa-commentary")) {
        for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
          const s = parseAddress(toks, j);
          if (!s || s.to !== i || s.elems.length !== 1 || s.elems[0]!.kind !== "siman" || !s.elems[0]!.explicit) continue;
          cands = cands.filter((c) => c.collection === "sa-commentary");
          elems = [s.elems[0]!, ...elems];
          rule = "sk-siman-before";
          break;
        }
      }
      if (elems[0]!.kind === "sk" && this.base?.collection === "sa") {
        const siman = this.hereSiman();
        const base = normTitle(this.base.book.title);
        const same = cands.filter((c) => c.collection === "sa-commentary" && saBaseOf(c.book.title) === base);
        // not when the line has named another siman ("ובסי' צ"ב סעיף ב' והוא שם במג"א סק"ב", "בסי' ע"ו כמ"ש המג"א
        // שם סק"ג"): the ס"ק is that siman's. Measured in לבושי שרד (a commentary the "שלחן ערוך" spelling let in):
        // 19 of 74 confirmed-or-contradicted were such, the database's LINKER pointing to the siman named before
        const otherSiman = (this.last?.line === line && this.last.elems[0]?.kind === "siman") || [before(toks, i, 1), before(toks, i, 2), toks[m.to]].some((x) => isWord(x, "שם"));
        if (siman !== null && same.length && !otherSiman) {
          cands = same;
          elems = [{ kind: "siman", n: siman, explicit: true, numeral: { n: siman, form: "gershayim", common: false } }, ...elems];
          rule = "sk-here";
        }
      }
      // "ב"ש סי' מ"ה סק"א … וב"ש סקכ"א": a ס"ק of the book just cited with a siman is in that siman, like "שם"
      let ibidOf: number | undefined;
      // (the part cited with a bare number for its siman, "או"ח תמ"ב סעיף ז'", is a siman too)
      const lastSiman = this.last && !this.lastFar ? this.last.elems[0] : undefined;
      const sa = !!this.last?.c.candidates.length && this.last.c.candidates.every((p) => p.collection === "sa");
      if (elems[0]!.kind === "sk" && rule !== "sk-here" && this.last && lastSiman && (lastSiman.kind === "siman" || (sa && lastSiman.kind === "?" && lastSiman.amud === undefined))) {
        // …or of a commentary on the part of the Shulchan Aruch just cited with that siman: "עיין או"ח תמ"ב סעיף ז' ומג"א
        // ס"ק י'" — the מגן אברהם on that siman
        const parts = new Set(this.last.c.candidates.filter((p) => p.collection === "sa").map((p) => normTitle(p.book.title)));
        const same = cands.filter((c) => this.last!.c.candidates.some((p) => p.book.key === c.book.key) || (c.collection === "sa-commentary" && parts.has(saBaseOf(c.book.title) ?? "")));
        if (same.length) {
          cands = same;
          elems = [{ ...lastSiman, kind: "siman", explicit: true }, ...elems];
          rule = "sk-ibid";
          ibidOf = this.last.c.seq;
        }
      }
      // "המג"א [או"ח סימן תלב ס"ק א]": a commentary on that one part of the Shulchan Aruch named right before it — its words
      let partCommentary: string | undefined;
      if (cands.length && cands.every((c) => c.collection === "sa")) {
        const at = beforeIndex(toks, i, 1);
        const before = at >= 0 ? this.aliases.matchAt(toks, at).find((x) => x.to === at + 1) : undefined;
        const on = before ? before.entry.targets.filter((t) => t.collection === "sa-commentary" && cands.some((c) => saBaseOf(t.book.title) === normTitle(c.book.title))) : [];
        if (on.length === 1 && on[0]!.book.key !== this.sourceKey) {
          cands = [{ ...on[0]!, tier: cands[0]!.tier }];
          partCommentary = before!.entry.text;
          rule = rule ?? "commentator-named";
        }
      }
      if (!cands.length) return this.drop("self");
      // "ב"ק (דף ט:)": the closing bracket belongs to the span; in "(בראשית א, ב)" neither bracket does
      const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
      return this.emit(toks, line, { from: i, to, candidates: cands, name: m.entry.text, elems, evidence: addr.evidence, bracketed: addr.closed, ibid: ibidOf !== undefined ? "partial" : "none", ...(ibidOf !== undefined && { ibidOf }), form: "forward", numericName: m.entry.numeric, m, ...(rule && { rule }), ...(partCommentary && { commentator: partCommentary, commentators: false }) });
    }
    return null;
  }

  /**
   * Responsa by their author and siman: "הריב"ש סי' ת"ו", "במהרי"ק בסי' פ"ו", "בתשו' רמ"א סי' ס"ו", "רמ"א
   * בתשו' סי' ס"ו", "בתשובת הרא"ש כלל ל"ה סי' ד'", "בתשו' רדב"ז ח"א סי' רס"ז". The author is read from
   * the library's own titles of responsa (aliases.ts). Without a word for responsa next to the name, only an
   * author with no other book in the library ("הרא"ש סי' ה" may be his work on the Talmud), and never an
   * author's name alone that names many works (רמב"ם, רמ"א, רא"ש — AUTHOR_NAMES). A work in parts needs its part.
   */
  private responsa(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (t.kind !== "word" || !this.aliases.responsa.size) return null;
    // most words are neither a word for responsa nor the start of an author's name
    const first = this.aliases.responsaFirst;
    if (!first.has(t.key) && !first.has(t.key.slice(1)) && !first.has(t.key.slice(2)) && !/^[ובלד]{0,2}(?:תשו|תשובת|תשובות|תשובה|שות|בתשו)$/.test(t.key)) return null;
    let j = i;
    const lead = RESPONSA_WORD.test(wordShape(t));
    if (lead) j++;
    const a = toks[j];
    if (!a || a.kind !== "word") return null;
    let found: { key: string; to: number } | null = null;
    for (const p of lead ? [0] : [0, 1, 2]) {
      if (p && !/^[ובלדכש]{1,2}$/.test(a.text.slice(0, p))) break;
      for (let n = 3; n >= 1; n--) {
        const words = toks.slice(j, j + n);
        if (words.length < n || words.some((w) => w.kind !== "word")) continue;
        const first = words[0]!;
        const k0 = first.key.slice(p);
        if (!k0) continue;
        const keys = [k0, ...words.slice(1).map((w) => w.key)];
        // the article of an acronym ("הריב"ש") is not part of the name
        const variants = first.gershayim && keys[0]!.startsWith("ה") && keys[0]!.length > 2 ? [keys.join(" "), [keys[0]!.slice(1), ...keys.slice(1)].join(" ")] : [keys.join(" ")];
        const hit = variants.find((k) => this.aliases.responsa.has(k));
        if (hit && (n > 1 || first.gershayim || k0.length >= 4)) {
          found = { key: hit, to: j + n };
          break;
        }
      }
      if (found) break;
    }
    if (!found) return null;
    let k = found.to;
    // "רמ"א בתשו' סי' ס"ו", "הרא"ש בתשובות כלל פ"ה"
    const trail = !lead && toks[k]?.kind === "word" && RESPONSA_WORD.test(wordShape(toks[k]!));
    if (trail) k++;
    const named = lead || trail;
    if (!named && AUTHOR_NAMES_KEYS.has(found.key)) return null;
    const addr = parseAddress(toks, k, { enclosed: opensBefore(toks, k) || opensBefore(toks, i) });
    if (!addr) return null;
    let elems = addr.elems;
    let books = this.aliases.responsa.get(found.key)!;
    if (elems[0]!.kind === "chelek" && elems.length > 1) {
      const n = elems[0]!.n;
      books = books.filter((b) => b.part === n);
      elems = elems.slice(1);
    } else if (books.some((b) => b.part !== null)) books = books.filter((b) => b.part === null);
    const e = elems[0]!;
    if (!e.explicit || (e.kind !== "siman" && e.kind !== "klal" && e.kind !== "teshuva")) return null;
    const own = this.own(books.map((b) => b.target));
    if (own.length !== 1) return books.length ? this.drop("responsa-ambiguous") : null;
    // the author's other books ("צוואת הריב"ש") are candidates too when no word says "responsa": the place decides
    const others = named ? [] : this.own(this.aliases.authorsElsewhere.get(found.key) ?? []).map((x) => ({ ...x, otherWork: true as const }));
    // an author of many works ("חתם סופר": dozens of "חידושי חתם סופר על …") names none of them by his name alone
    if (others.length > MAX_OTHER_WORKS) return this.drop("responsa-ambiguous");
    const cands = [...own, ...others];
    if (isDate(toks, addr.to)) return this.drop("date");
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    return this.emit(toks, line, { from: i, to, candidates: cands, name: toks.slice(i, found.to).map((x) => wordShape(x)).join(" "), elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "forward", numericName: false, commentators: false, rule: named ? "responsa-named" : "responsa-author" });
  }

  /**
   * "רמב"ם מלכים פי"א ה"א", "הרמב"ם [שכירות פ"ב ה"ג]", "רמב"ם ת"ת פ"ג, הי"ב", "וברמב"ם (הל' ת"ת פ"ג ה"ט)":
   * the author, then a topic of the Mishneh Torah (whole, its first word, or its initials — topicAt), then a
   * chapter. The chapter is required: "הרמב"ם שבת" is no place.
   */
  private rambamNamed(toks: readonly Tok[], i: number, line: number): number | null {
    // …or a word for "הלכות" and the topic as books write it, then the chapter: "ובהל' מעשה"ק (פ"ב הי"ב)", "בה' ק"פ
    // (פ"ד ה"ד)" (a topic written in full is a name of the book: forward() reads it)
    let hilchotFirst = toks[i]?.kind === "word" && HILCHOT.has(wordShape(toks[i]!).replace(/^ו?ב/, ""));
    // "בפרי עץ חיים הלכות פסח (פ"ז)", "בפרי חדש על הלכות ע"ג": the section of another book, named right before it
    if (hilchotFirst && (isWord(before(toks, i, 1), "על") || [1, 2, 3].some((back) => { const at = beforeIndex(toks, i, back); return at >= 0 && this.aliases.matchAt(toks, at).some((m) => m.to === i && !m.entry.targets.some((t) => t.collection === "rambam")); }))) hilchotFirst = false;
    if ((!hilchotFirst && wordIn(toks[i], QUALIFIERS) !== "rambam") || !this.aliases.rambamTopics.length) return null;
    let k = i + 1;
    const open = !hilchotFirst && opensAt(toks, k);
    if (open) k++;
    const w = toks[k];
    const hl = !hilchotFirst && w?.kind === "word" && HILCHOT.has(wordShape(w).replace(/^ו?ב/, ""));
    if (hl) k++;
    // "הרמב"ם ס"ל פ"א": an abbreviation of running text is no topic
    if (toks[k]?.kind === "word" && COMMON_ABBREVIATIONS.has(wordShape(toks[k]!))) return null;
    const topic = topicAt(this.aliases, toks, k, 0);
    if (!topic) return null;
    const parsed = parseAddress(toks, topic.to, { enclosed: open || opensBefore(toks, i) });
    // "ה[רמב"ם מעשה"ק י ה]": or a chapter and a halacha as two bare numbers
    const twoBare = !!parsed && parsed.elems.length === 2 && parsed.elems.every((e) => e.kind === "?" && e.amud === undefined && e.maybeAmud === undefined && e.to === undefined);
    if (!parsed || (!twoBare && (parsed.elems[0]!.kind !== "perek" || !parsed.elems[0]!.explicit))) return null;
    // after a topic of the Rambam "פ"ג" is chapter 3 (not also the number 83)
    const { alsoNumber: _n, ...first } = parsed.elems[0]!;
    const addr = { ...parsed, elems: [first, ...parsed.elems.slice(1)] };
    if (isDate(toks, addr.to)) return this.drop("date");
    const cands = this.own([topic.target]);
    if (!cands.length) return this.drop("self");
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    return this.emit(toks, line, { from: i, to, candidates: cands, name: topic.target.book.title, elems: addr.elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "forward", numericName: false, rule: `rambam-${hilchotFirst ? "hilchot" : "named"}-${topic.how}` });
  }

  /**
   * "ש"ך חו"מ סי' צ"א", "הש"ך ביו"ד סי' רל"ב": a name the database gives to an author's several works, then
   * a part of the Shulchan Aruch that picks one of them ("שפתי כהן על שולחן ערוך חושן משפט").
   */
  private authorPart(toks: readonly Tok[], i: number, line: number): number | null {
    for (const m of this.aliases.authorNamesAt(toks, i)) {
      const sec = sectionAt(toks, m.to);
      if (!sec) continue;
      const cands = this.own(withSection(m.entry.targets, sec.part).filter((t) => !t.section));
      if (cands.length !== 1) continue;
      const addr = parseAddress(toks, sec.next);
      if (!addr || !addr.elems[0]!.explicit) continue;
      if (isDate(toks, addr.to)) return this.drop("date");
      return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: m.entry.text, elems: addr.elems, evidence: addr.evidence, bracketed: false, ibid: "none", form: "forward", numericName: m.entry.numeric, m, rule: "author-part" });
    }
    return null;
  }

  /** the book "<name> חלק <n>" (a title of the library), for a name and a part written after it */
  private partBook(m: AliasMatch, n: number): AliasTarget[] | null {
    const name = normTitle(m.entry.text);
    for (const t of [name, ...m.entry.targets.map((x) => normTitle(x.book.title))]) {
      const hit = this.aliases.lookup(`${t} חלק ${toGematria(n)}`)?.targets.filter((x) => x.tier === "title");
      if (hit?.length) return hit;
    }
    return null;
  }

  /**
   * "<book> [פרשת] <parsha> <place>" for a book that is not the Torah itself: "(תנחומא, משפטים ב)",
   * "מדרש תנחומא תזריע י"א", "בזוה"ק בשלח (נב:)", "בזוה"ק (וארא כד:)". The parsha's name is one of the
   * library's own (the Torah's alt_toc, named.ts), written whole; the place after it is required (a name
   * alone is "בזוהר פרשת ויקהל", named()). Resolved in the book: a level of its references by that name
   * (Tanchuma: "מדרש תנחומא, משפטים, ב"), or its daf structure (the Zohar, engine.ts).
   */
  private namedLevel(toks: readonly Tok[], i: number, line: number, m: AliasMatch): number | null {
    if (!this.units?.size || m.entry.targets.some((t) => t.collection !== "other")) return null;
    let k = m.to;
    if (toks[k]?.kind === "punct" && toks[k]!.text === ",") k++;
    const open = opensAt(toks, k);
    if (open) k++;
    const w = toks[k];
    if (w?.kind === "word" && !w.gershayim && (/^ו?ב?(?:פרשת|פרשה)$/.test(w.text) || (w.geresh && /^ו?ב?פ$/.test(w.text)))) k++;
    const found = this.units.matchAt(toks, k, ["parsha"]);
    const full = found ? found.matches.filter((x) => x.full) : [];
    if (!found || !full.length || new Set(full.map((x) => x.unit.name)).size !== 1) return null;
    let at = found.to;
    // "בזוה"ק בשלח (נב:)": the place may open its own bracket after the name
    const inner = !open && opensAt(toks, at);
    const addr = parseAddress(toks, at, { enclosed: open || inner || opensBefore(toks, i) });
    if (!addr) return null;
    // "דתניא (ויקרא כב, כג)", "דספרא (בראשית מח, יט)": a book of the Torah (also a parsha's name) with a chapter
    // and a verse is the Torah's verse, quoted after a word that happens to be a book's name
    // ("ותניא (דברים ו)", "עין יעקב (דברים לג:כח)", "בתורת כהנים (ויקרא כו, יד-מג)"): only a daf after it is the
    // book's own page ("בזוה"ק בראשית (נב.)")
    // …or a quoted number and a lone amud letter ("בזהר (בראשית כ' א')" — page 20a of the Zohar's בראשית, not Genesis 20:1)
    if (!pageShaped(addr.elems) && this.aliases.matchAt(toks, k).some((x) => x.entry.targets.some((t) => t.collection === "tanakh"))) return null;
    // a parsha of the Torah and a chapter and verse after it is the Torah ("ויקרא (ה, א)") — not this book's level
    if (isDate(toks, addr.to)) return this.drop("date");
    const cands = this.own(m.entry.targets);
    if (!cands.length) return this.drop("self");
    const name = full[0]!.unit.name;
    const key = toks.slice(k, found.to).map((t) => looseWord(t.key)).join(" ");
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    const unit: CitedUnit = { kind: "parsha", name, key, context: "named", partial: false };
    at = to;
    return this.emitUnit(toks, line, i, at, cands, unit, addr, false, "named-level");
  }

  /**
   * "(מ"א יד י)", "(ש"ב א ו)": a book of the Tanakh whose usual name is a numeral — and is also the database's
   * name of another book (מ"א מגן אברהם, מ"ב משנה ברורה), so it is not in the name index. Only right after
   * an opening bracket, with a chapter and a verse as bare numbers and the bracket closing after them.
   * A chapter alone too ("(ש"א ט"ו)", "(מ"א ב)"), and "שיר" for שיר השירים ("(שיר ד')") — a word, so only
   * in this shape.
   */
  private numericTanakh(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!opensBefore(toks, i) || t.geresh || (!t.gershayim && t.text !== "שיר")) return null;
    const shape = wordShape(t);
    const title = Object.hasOwn(NUMERIC_TANAKH, shape) ? NUMERIC_TANAKH[shape] : shape === "שיר" ? "שיר השירים" : undefined;
    const targets = title ? this.aliases.lookup(title)?.targets.filter((x) => x.tier === "title" && x.collection === "tanakh") : undefined;
    if (!targets?.length) return null;
    const addr = parseAddress(toks, i + 1, { enclosed: true });
    if (!addr || !addr.closed || addr.elems.length > 2 || !addr.elems.every((e) => e.kind === "?" && e.maybeAmud === undefined && e.to === undefined)) return null;
    // a chapter alone must be written as a numeral ("(ש"א ט"ו)", "(שיר ד')", "(מ"א ב)"), not an everyday word
    if (addr.elems.length === 1 && addr.elems[0]!.numeral.common) return null;
    const cands = this.own(targets.map((x) => ({ ...x, tier: "derived" as const })));
    if (!cands.length) return this.drop("self");
    return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: wordShape(t), elems: addr.elems, evidence: addr.evidence, bracketed: true, ibid: "none", form: "forward", numericName: true });
  }

  /** "פ"ג מהל' תרומות ה"א", "בפ"ק דכריתות (דף ה')", "בפרק ב' ממסכת טהרות" at toks[i]. */
  private reversed(toks: readonly Tok[], i: number, line: number): number | null {
    const head = perekAt(toks, i);
    if (!head) return null;
    let j = head.next;
    // "ממסכת טהרות" / "דמסכת" — the name follows the word "מסכת"
    let m = this.aliases.matchAt(toks, j).find((x) => x.prefix.endsWith("ד") || x.prefix.endsWith("מ"));
    // "בפ"ב דמסכת ע"ז": the word "מסכת" with the ד, then a tractate by any of its names
    const t = toks[j];
    if (!m && t?.kind === "word" && /^[דמ](?:מסכת|מס'|מס)$/.test(wordShape(t))) m = this.aliases.matchAt(toks, j + 1).find((x) => x.prefix === "" && x.entry.targets.some((y) => TALMUDIC_COLLECTIONS.has(y.collection)));
    // "רמב"ם פ"ט מתרומות", "פ"ה מה' מכירה", "פרק ו' מהלכו' אישות": a topic of the Rambam, told by the
    // author's name right before or by a word for "הלכות"; the same words without them are the tractate
    // …or by a commentary on the Rambam named right before ("בכסף משנה פ"ג דנדרים", "כ"מ פ"ה מק"פ")
    const rambamBefore = [1, 2].some((b) => wordIn(before(toks, i, b), QUALIFIERS) === "rambam") || !!rambamCommentatorBefore(toks, i, true);
    let topic: RambamTopic | null = null;
    // "פ"ט ה"י מהל' עדות", "פ"ו הל' כ"ו מהל' ערכין": the halacha written before the topic
    let pre: Address | null = null;
    if (!m) {
      const h = parseAddress(toks, j, { after: "perek" });
      if (h && h.elems.length === 1 && h.elems[0]!.kind === "halacha" && h.elems[0]!.explicit) {
        const tp = rambamTopicAt(this.aliases, toks, h.to);
        if (tp && (tp.hilchot || rambamBefore)) {
          pre = h;
          j = h.to;
        }
      }
    }
    // "פ"א מהל' עבודת כוכבים": a name books write for a topic (knowledge.ts) beats a derived name that only shares its
    // first word ("הל' עבודת" — עבודת יום הכפורים)
    if (m?.entry.targets.some((t) => t.collection === "rambam")) {
      const known = rambamTopicAt(this.aliases, toks, j);
      if (known?.how === "known" && known.to >= m.to && !m.entry.targets.some((t) => t.book.key === known.target.book.key)) {
        topic = known;
        m = undefined;
      }
    }
    if (!topic && !m?.entry.targets.some((t) => t.collection === "rambam")) {
      topic = rambamTopicAt(this.aliases, toks, j);
      if (topic && !topic.hilchot && !rambamBefore) topic = null;
      // "הרמב"ם בפ"ו מאבות" (שמונה פרקים, on the tractate): a topic read loosely loses to a tractate's name
      if (topic && m && !topic.hilchot && (topic.how === "word" || topic.how === "abbrev")) topic = null;
      // "הרמב"ם פ"ב דכתובות" is not the tractate; a topic we cannot read is not guessed
      if (!topic && rambamBefore) return m ? this.drop("rambam-topic-unknown") : null;
    }
    if (!m && !topic) return null;
    j = topic ? topic.to : m!.to;
    const elems: AddrElem[] = [{ kind: "perek", n: head.n, explicit: true, numeral: { n: head.n, form: "gershayim", common: false } }, ...(pre && topic ? pre.elems : [])];
    let to = j;
    const rest = parseAddress(toks, j, { after: "perek", dafLetter: !topic && !!m?.entry.targets.some((x) => x.collection === "bavli") });
    if (rest && !rest.elems.some((e) => e.kind === "perek") && !(pre && topic)) {
      elems.push(...rest.elems);
      to = rest.to;
    }
    if (isDate(toks, to)) return this.drop("date");
    let cands = this.own(topic ? [topic.target] : m!.entry.targets);
    // "בפ"ק דיבמו'": a name only the Bavli has (a truncation, a nickname) — a chapter is the Mishna's as well
    if (!topic && cands.length && cands.every((x) => x.collection === "bavli")) cands = [...cands, ...this.siblings(cands, "mishna").map((x) => ({ ...x, tier: "secondary" as const }))];
    // "ובגמרא (פרק חמישי דב"ב)", "בש"ס פ"ב דכתובות": the Gemara's chapter, not the Mishna's — and a chapter by an
    // ordinal word ("בפרק קמא דבבא בתרא", "בפרק בתרא דר"ה"): books mean the Gemara's discussion in it (LINKER links there)
    const q = qualifierBefore(toks, i);
    if (!topic && (q === "bavli" || (head.ordinal && !q)) && cands.some((x) => x.collection === "bavli")) cands = cands.filter((x) => x.collection === "bavli");
    if (!cands.length) return this.drop("self");
    const name = topic ? topic.target.book.title : m!.entry.text;
    return this.emit(toks, line, { from: i, to, candidates: cands, name, elems, evidence: "strong", bracketed: false, ibid: "none", form: "reversed", numericName: false, ...(m && !topic && { m }), ...(topic && { rule: `rambam-topic-${topic.how}` }), ...(head.ordinal && { ordinal: true }) });
  }

  /**
   * A unit cited by its NAME: "בפרק הזהב", "פ' המדיר דכתובות", "ביבמות פרק האשה רבה", "בפרשת וירא",
   * "בזוהר פרשת ויקהל". The names are the library's own (alt_toc: the Bavli's chapters, the Torah's
   * parshiyot). A name shared by several units is not guessed: a tractate named next to it, or the
   * book this commentary is on, must pick one. A location right after it ("(דף ס"ד ע"ב)", "[יבמות צ:]",
   * "(י"ב, י"ד)") is resolved in the unit's book, and only inside the unit (engine.ts).
   */
  private named(toks: readonly Tok[], i: number, line: number, bare = false): number | null {
    if (!this.units?.size) return null;
    const head = bare ? { next: i, kinds: ["chapter"] as UnitKind[] } : unitWordAt(toks, i);
    if (!head) return null;
    const found = this.units.matchAt(toks, head.next, head.kinds);
    if (!found) return null;
    // with no word for "chapter", only a whole name, and only one of four letters or more ("בהחובל", "ביש נוחלין")
    if (bare && (!found.matches.some((x) => x.full) || found.initials || (found.to - head.next === 1 && toks[head.next]!.key.length < 4))) return null;
    // the span starts at "ריש"/"סוף" before the chapter word, so a commentator before it is seen
    const prev = toks[i - 1];
    const from = prev?.kind === "word" && !prev.gershayim && !prev.geresh && POSITION_BEFORE.test(prev.text) ? i - 1 : i;
    // "בירושלמי דשבת פרק במה מדליקין", "במשנה פ' הזהב": another collection's chapter (numbered
    // differently in places), or a chapter of the Rambam / the Tur — not the Bavli's
    if (found.matches.some((x) => x.unit.kind === "chapter"))
      for (let back = 1; back <= 3; back++) {
        const q = wordIn(before(toks, from, back), QUALIFIERS);
        if (q && q !== "bavli") return this.drop("unit-other-collection");
      }
    let k = found.to;
    // what names the book: a tractate/book right before ("ביבמות פרק", "בזוהר פרשת") or right after
    // ("דכתובות", "בכתובות", "דמס' שבת"), or a book with a location in brackets ("[יבמות צ:]")
    const beforeBook = this.bookBefore(toks, from);
    let afterBook: AliasMatch | null = null;
    let addr: Address | null = null;
    // ("התוס' בס"פ יש בכור ובכתובות ר"פ אע"פ": "and in Ketubot" opens the next citation, it is not this chapter's book)
    const glued = this.aliases.matchAt(toks, k).find((m) => m.prefix !== "" && /[דבמ]$/.test(m.prefix) && !m.prefix.startsWith("ו"));
    if (glued) {
      afterBook = glued;
      k = glued.to;
      addr = parseAddress(toks, k, { after: "perek", dafLetter: glued.entry.targets.some((x) => x.collection === "bavli") });
    } else if (opensAt(toks, k)) {
      const inside = this.aliases.matchAt(toks, k + 1).find((m) => m.prefix === "");
      const a = inside ? parseAddress(toks, inside.to, { enclosed: true }) : parseAddress(toks, k);
      if (a) {
        afterBook = inside ?? null;
        addr = a;
      }
    } else addr = parseAddress(toks, k);
    if (addr && addr.elems.some((e) => e.kind === "perek")) addr = null; // "פרק X פרק ב": not this unit's location
    // a chapter's name with no "פרק" is a name only with a daf in brackets right after it, which must then fall
    // inside that chapter (engine.ts) — "ביש נוחלין (קלח:)", "בהחובל [פ"ז ע"א]"
    if (bare && (!addr || !addr.closed || afterBook || (addr.elems[0]!.kind !== "daf" && addr.elems[0]!.amud === undefined))) return null;

    // a partial name must be distinctive — one word of 4+ letters ("פרק זה", "בפרק אחד" are not "זה
    // בורר", "אחד דיני ממונות") — and, when two or more words matched, the next word must not
    // contradict the name ("פרק אלו הן הנשרפין" is not "אלו הן הנחנקין")
    const matched = found.to - head.next;
    const nextTok = toks[found.to];
    const contradicts = matched >= 2 && nextTok?.kind === "word" && !nextTok.gershayim && !nextTok.geresh && !this.aliases.matchAt(toks, found.to).length;
    let matches = found.matches.filter((x) => x.full || (!contradicts && (matched >= 2 || toks[head.next]!.key.length >= 4)));
    if (!matches.length) return this.drop("unit-partial-name");
    let context: CitedUnit["context"] = "unique";
    // a book that is not one of the indexed ones (the Zohar, a midrash) before a parsha: a level of ITS references
    const ofBook = beforeBook && !beforeBook.some((t) => matches.some((x) => x.unit.book.key === t.book.key)) && !this.tractateKeys(beforeBook).size ? beforeBook : null;
    if (ofBook && matches.every((x) => x.unit.kind === "parsha")) {
      const cands = this.own(ofBook);
      if (!cands.length) return this.drop("self");
      const name = matches[0]!.unit.name;
      const key = toks.slice(head.next, found.to).map((t) => looseWord(t.key)).join(" ");
      const to = addr ? (addr.bracketed && addr.closed ? addr.to + 1 : addr.to) : found.to;
      const unit: CitedUnit = { kind: "parsha", name, key, context: "named", partial: false };
      return this.emitUnit(toks, line, from, to, cands, unit, addr, false);
    }
    if (ofBook) return this.drop("unit-of-another-book");
    // the unit's book: named next to it (a tractate for a chapter, a book of the Torah for a parsha),
    // else the book this commentary is on
    if (afterBook && !this.tractateKeys(afterBook.entry.targets).size && !afterBook.entry.targets.some((t) => matches.some((x) => x.unit.book.key === t.book.key))) {
      // "פ' X (ויקרא י, א)": a location of another book follows — the unit alone, the location is its own citation
      afterBook = null;
      addr = null;
    }
    const near = [...(afterBook ? afterBook.entry.targets : []), ...(beforeBook ?? [])];
    const tractates = this.tractateKeys(near);
    const torah = new Set(near.filter((t) => t.collection === "tanakh").map((t) => t.book.key));
    const namedFor = (x: { unit: NamedUnit }) => (x.unit.kind === "chapter" ? tractates : torah);
    // "בפ' כיצד (י"ט ע"א)": a name several tractates share, with a daf after it — the daf tells which
    const dafAfter = !!addr && (addr.elems[0]!.kind === "daf" || addr.elems[0]!.amud !== undefined);
    const byDaf = (list: typeof matches) => {
      const units = list.map((x) => x.unit).filter((u) => u.kind === "chapter" && u.collection === "bavli");
      if (units.length < 2 || new Set(units.map((u) => u.book.key)).size !== units.length) return null;
      const cands = this.own(units.map((u) => ({ book: u.book, tier: "derived" as const, collection: u.collection })));
      if (cands.length !== units.length) return null;
      const end = addr!.bracketed && addr!.closed ? addr!.to + 1 : addr!.to;
      const unit: CitedUnit = { kind: "chapter", name: units[0]!.name, key: toks.slice(head.next, found.to).map((t) => looseWord(t.key)).join(" "), context: "unique", partial: list.some((x) => !x.full), bases: units, ...(found.initials && { initials: true }) };
      return this.emitUnit(toks, line, from, end, cands, unit, addr, true);
    };
    if (matches.some((x) => namedFor(x).size)) {
      matches = matches.filter((x) => namedFor(x).has(x.unit.book.key));
      context = "named";
    } else if (this.baseTractate && matches.some((x) => x.unit.book.key === this.baseTractate)) {
      matches = matches.filter((x) => x.unit.book.key === this.baseTractate);
      context = "base";
    } else if (matches.some((x) => x.full)) {
      // the name alone: the unit whose whole name it is — unless the words also start the names of two
      // or more other units ("ר"פ האשה" may be פסחים' "האשה", or יבמות' "האשה רבה", כתובות' "האשה שנפלו"…)
      if (matches.filter((x) => !x.full).length >= 2) return (dafAfter ? byDaf(matches) : null) ?? this.drop("unit-ambiguous");
      matches = matches.filter((x) => x.full);
    }
    if (matches.length > 1 && matches.some((x) => x.full)) matches = matches.filter((x) => x.full);
    if (matches.length > 1 && dafAfter && context === "unique") {
      const r = byDaf(matches);
      if (r !== null) return r;
    }
    if (matches.length !== 1) return this.drop(matches.length ? "unit-ambiguous" : "unit-not-in-book");
    const u = matches[0]!.unit;
    // the tier of the name that told the book ("יבמות" written as the title), else a derived reading
    const told = context === "named" ? near.find((t) => t.book.key === u.book.key && (t.tier === "title" || t.tier === "derived")) : undefined;
    const candidates = this.own([{ book: u.book, tier: told?.tier ?? "derived", collection: u.collection }]);
    if (!candidates.length) return this.drop("self");
    const end = addr ? (addr.bracketed && addr.closed ? addr.to + 1 : addr.to) : afterBook && !addr ? afterBook.to : found.to;
    const unit: CitedUnit = {
      kind: u.kind,
      name: u.name,
      key: toks.slice(head.next, found.to).map((t) => looseWord(t.key)).join(" "),
      base: u,
      context,
      partial: !matches[0]!.full,
      ...(found.initials && { initials: true }),
    };
    return this.emitUnit(toks, line, from, end, candidates, unit, addr, u.kind === "chapter", bare ? "named-bare" : undefined);
  }

  /**
   * A chapter of the Yerushalmi or the Mishnah by its name: "בירושלמי דסוכה פ' החליל", "ירושלמי שבת פ' המצניע",
   * "בבבא קמא ירושלמי בפרק החובל", "ירושלמי סנהדרין (סוף פרק נגמר הדין)", "[בפ' גדיש]" in a commentary on the
   * Yerushalmi of פאה. The database names only the Bavli's chapters, and their numbering differs from the Mishnah's
   * and the Yerushalmi's in places — so the names are each book's own: the opening words of its chapters
   * (knowledge.ts). The collection must be said (a word for it up to three words before, or the citing book's base),
   * and the tractate (named up to six words before, glued after the name, or the base). The cited words must open
   * one chapter only — one word, of four letters or more, or more words. The whole chapter is a coarse target
   * ("possible", like a unit by name); a halacha / mishna after it is precise.
   */
  /** the Yerushalmi / Mishnah tractate this book comments on ("פני משה על תלמוד ירושלמי כתובות"), or null */
  private otherBaseCache: AliasTarget | null | undefined;
  private get otherBase(): AliasTarget | null {
    if (this.otherBaseCache === undefined) {
      const on = / על (.+)$/.exec(normTitle(this.sourceTitle))?.[1];
      this.otherBaseCache = (on && this.aliases.lookup(on)?.targets.find((x) => x.tier === "title" && (x.collection === "yerushalmi" || x.collection === "mishna"))) || null;
    }
    return this.otherBaseCache;
  }

  private otherChapter(toks: readonly Tok[], i: number, line: number): number | null {
    const head = unitWordAt(toks, i);
    if (!head || !head.kinds.includes("chapter")) return null;
    const prev = toks[i - 1];
    const from = prev?.kind === "word" && !prev.gershayim && !prev.geresh && POSITION_BEFORE.test(prev.text) ? i - 1 : i;
    let coll: Collection | null = null;
    let bookAt = -1;
    for (let back = 1; back <= 3 && !coll; back++) {
      const q = wordIn(before(toks, from, back), QUALIFIERS);
      if (q) coll = q;
    }
    const base = this.otherBase;
    const baseColl = base?.collection ?? null;
    const fromBase = coll === null && !!baseColl;
    if (fromBase) coll = baseColl;
    if (coll !== "yerushalmi" && coll !== "mishna") return null;
    // the tractate: named a few words before, or glued after the chapter's name, or the citing book's base
    let tractate: string | null = null;
    for (let j = from - 1; j >= Math.max(0, from - 6) && !tractate; j--) {
      for (const m of this.aliases.matchAt(toks, j)) {
        const t = m.entry.targets.find((x) => TALMUDIC_COLLECTIONS.has(x.collection));
        const tr = t ? tractateOfTitle(t.book.title, t.collection) : null;
        if (tr) {
          tractate = tr;
          bookAt = j;
          break;
        }
      }
    }
    // the words cited: up to four, to the first one that is not a plain word
    const words: Tok[] = [];
    for (let k = head.next; k < toks.length && words.length < 4; k++) {
      const w = toks[k]!;
      if (w.kind !== "word" || w.gershayim || w.geresh) break;
      words.push(w);
    }
    if (!words.length) return null;
    const pick = (title: string): { n: number; chapter: number } | null => {
      const openings = CHAPTER_OPENINGS[title];
      if (!openings) return null;
      let best: { n: number; chapter: number } | null = null;
      let tie = false;
      openings.forEach((o, c) => {
        const ws = o.split(" ").map((w) => looseWord(unifyFinals(w)));
        let n = 0;
        while (n < words.length && n < ws.length && looseWord(words[n]!.key) === ws[n]) n++;
        if (n === 0 || (n === 1 && words[0]!.key.length < 4)) return;
        if (best && n === best.n) tie = true;
        else if (!best || n > best.n) {
          best = { n, chapter: c + 1 };
          tie = false;
        }
      });
      return tie ? null : best;
    };
    const after = (k: number) => this.aliases.matchAt(toks, k).find((m) => m.prefix !== "" && /[דב]$/.test(m.prefix) && !m.prefix.startsWith("ו"));
    let target: AliasTarget | undefined;
    let found: { n: number; chapter: number } | null = null;
    const tryTractate = (tr: string | null) => {
      const t = tr ? this.aliases.tractates.get(tr)?.get(coll!) : undefined;
      const f = t ? pick(t.book.title) : null;
      if (t && f) {
        target = t;
        found = f;
      }
    };
    // with no word for the collection, a tractate named next to the chapter is the Bavli's ("ביומא פרק בראשונה (דף
    // כ"ד ע"ב)" in תוספות יום טוב on the Mishnah): named() reads it; the base's collection is for its own chapters only
    if (fromBase && tractate) return null;
    tryTractate(tractate);
    if (!target && !fromBase) {
      // "פ' החליל דסוכה": the tractate glued after the name (the longest name that opens a chapter of it)
      for (let n = Math.min(words.length, 4); n >= 1 && !target; n--) {
        const m = after(head.next + n);
        const t = m?.entry.targets.find((x) => TALMUDIC_COLLECTIONS.has(x.collection));
        const tr = t ? tractateOfTitle(t.book.title, t.collection) : null;
        if (tr) {
          tryTractate(tr);
          if (target) bookAt = head.next + n;
        }
      }
    }
    if (!target && baseColl === coll && base) tryTractate(tractateOfTitle(base.book.title, base.collection));
    if (!target || !found) return tractate ? this.drop("unit-not-in-book") : null;
    const f = found as { n: number; chapter: number };
    let k = head.next + f.n;
    if (bookAt > k) k = this.aliases.matchAt(toks, bookAt).find((m) => m.prefix !== "")?.to ?? k;
    const rest = parseAddress(toks, k, { after: "perek" });
    // a daf after it is a chapter of the Bavli ("בפרק X (דף …)")
    if (rest?.elems.some((e) => e.kind === "daf" || e.amud !== undefined)) return null;
    const deeper = rest && rest.elems.every((e) => e.kind === "halacha" || e.kind === "mishna" || e.kind === "?") ? rest.elems : [];
    const cands = this.own([{ ...target, tier: "derived" }]);
    if (!cands.length) return this.drop("self");
    const elems: AddrElem[] = [{ kind: "perek", n: f.chapter, explicit: true, numeral: { n: f.chapter, form: "gershayim", common: false } }, ...deeper];
    const to = deeper.length ? rest!.to : k;
    return this.emit(toks, line, { from, to, candidates: cands, name: words.slice(0, f.n).map((w) => w.text).join(" "), elems, evidence: "strong", bracketed: false, ibid: "none", form: "reversed", numericName: false, commentators: false, rule: "chapter-name-other" });
  }

  /**
   * A Bavli chapter by its name with no word for "chapter", glued to ב/ד ("ביש נוחלין (קלח:)", "בהחובל [פ"ז
   * ע"א]", "דהמפקיד (לה.)"): named() on the word without its prefix letters.
   */
  private bareNamed(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!this.units?.size || t.kind !== "word" || t.gershayim || t.geresh) return null;
    for (const p of [1, 2]) {
      if (!/^(?:[בד]|ו[בד])$/.test(t.text.slice(0, p)) || t.key.length - p < 2) continue;
      const stripped = [...toks];
      stripped[i] = { ...t, text: t.text.slice(p), key: t.key.slice(p) };
      const r = this.named(stripped, i, line, true);
      if (r !== null) return r;
    }
    return null;
  }

  private emitUnit(toks: readonly Tok[], line: number, from: number, to: number, candidates: readonly AliasTarget[], unit: CitedUnit, addr: Address | null, commentators: boolean, rule?: string): number | null {
    if (isDate(toks, to)) return this.drop("date");
    const next = this.emit(toks, line, {
      from,
      to,
      candidates,
      name: unit.name,
      elems: addr ? addr.elems : [],
      evidence: addr ? addr.evidence : "strong",
      bracketed: !!addr?.closed,
      ibid: "none",
      form: "named",
      numericName: false,
      unit,
      commentators,
      ...(rule && { rule }),
    });
    // "שם" after a unit cited by name alone has no location to complete
    if (!addr) this.last = null;
    return next;
  }

  /** a book named right before toks[i] ("ביבמות פרק", "בזוהר פרשת", "במס' שבת פ'"), with its targets */
  private bookBefore(toks: readonly Tok[], i: number): AliasTarget[] | null {
    // the longest name first: "בתוספות על ברכות פרשת" is not "ברכות"
    for (let j = Math.max(0, i - 4); j < i; j++) {
      const m = this.aliases.matchAt(toks, j).find((x) => x.to === i && (x.prefix === "" || /^ו?[בד]$/.test(x.prefix)));
      if (m) return m.entry.targets;
    }
    return null;
  }

  /** the Bavli books of the tractates among `targets` (a tractate named as the Bavli, the Mishna, "מס' X") */
  private tractateKeys(targets: readonly AliasTarget[]): Set<string> {
    const out = new Set<string>();
    for (const t of targets) {
      if (!TALMUDIC_COLLECTIONS.has(t.collection)) continue;
      const tr = tractateOfTitle(t.book.title, t.collection);
      const b = tr ? this.aliases.tractates.get(tr)?.get("bavli") : undefined;
      if (b) out.add(b.book.key);
    }
    return out;
  }

  /** the Bavli book of the tractate this commentary is on ("… על כתובות", "… על משנה נזיר" → that tractate) */
  private baseTractateCache: string | null | undefined;
  private get baseTractate(): string | null {
    if (this.baseTractateCache === undefined) {
      const on = / על (.+)$/.exec(normTitle(this.sourceTitle))?.[1];
      const targets = on ? (this.aliases.lookup(on)?.targets.filter((t) => t.tier === "title") ?? []) : [];
      this.baseTractateCache = [...this.tractateKeys(targets)][0] ?? null;
    }
    return this.baseTractateCache;
  }

  /**
   * "לעיל כ"ג ע"א", "לקמן ה' ע"ב": a daf of the book this commentary is on ("… על גיטין" → גיטין).
   * Only a daf: "לעיל סי' ג" in a halachic work points back into the work itself.
   */
  private relative(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!this.base || t.gershayim || t.geresh) return null;
    // a commentary on the Shulchan Aruch: "בסימן רפ"ו ס"ג", "וכדלקמן בסימן ש"כ" — a siman of the base
    if (this.base.collection === "sa") {
      const at = RELATIVE.test(t.text) ? i + 1 : i;
      const addr = parseAddress(toks, at);
      const e = addr?.elems[0];
      if (!addr || !e || e.kind !== "siman" || !e.explicit || addr.elems.some((x) => x.kind === "sk")) return null;
      // "ובמ"א סימן ז'", "הט"ז לקמן בסימן ח'", "בסימן מ"ח במ"ב סק"א": another book named right before
      // or after the siman is the one meant — not the base
      // (two words back, past "לקמן"/"כמ"ש": "הט"ז לקמן בסימן ח'", "רש"ל בתשובה סימן צ"ז", "לבוש בסימן נ"ח")
      const named = (x: Tok | undefined) => !!x && x.kind === "word" && !RELATIVE.test(x.text) && !COMMON_ABBREVIATIONS.has(wordShape(x)) && (((x.gershayim || x.geresh) && !numeralOf(x)) || OTHER_WORK.test(x.text));
      const titled = (back: number) => {
        const at = beforeIndex(toks, i, back); // its index, not toks.indexOf: that was a scan per marker (A8)
        const x = toks[at];
        return !!x && x.kind === "word" && this.aliases.matchAt(toks, at).length > 0;
      };
      if (named(before(toks, i, 1)) || named(before(toks, i, 2)) || titled(1) || titled(2) || named(toks[addr.to]) || named(toks[addr.to + 1])) return this.drop("siman-of-another-book");
      return this.emit(toks, line, { from: i, to: addr.to, candidates: [this.base], name: t.text, elems: addr.elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "relative", numericName: false });
    }
    if (!RELATIVE.test(t.text)) return this.baseDaf(toks, i, line);
    const addr = parseAddress(toks, i + 1, { enclosed: opensBefore(toks, i) });
    if (!addr) return null;
    const e = addr.elems[0]!;
    const isDaf = e.kind === "daf" || (e.kind === "?" && (e.amud !== undefined || e.maybeAmud !== undefined || (addr.elems[1]?.kind === "?" && (addr.elems[1]!.n === 1 || addr.elems[1]!.n === 2) && addr.elems.length === 2)));
    if (!isDaf) return null;
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    return this.emit(toks, line, { from: i, to, candidates: [this.base], name: t.text, elems: addr.elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "relative", numericName: false });
  }

  /**
   * "לעיל סי' ה", "לקמן סעיף ג ס"ק ב", "כמ"ש לעיל כלל ז' סי' ח'", "עיין לקמן באות ז": a place in the citing
   * book itself (self.ts). Only with a level named by its word (a bare number, or a daf, says nothing of
   * which level), and not when another book is named next to it ("הט"ז לקמן סי' ח'", "לעיל סי' ה בט"ז")
   * — that is the other book's own "לקמן". Resolved once the whole book was read (engine.ts).
   */
  private internal(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!this.selfTarget || t.geresh) return null;
    // "כמו שנתבאר בסימן ל"ח", "ויתבאר בסי' צ"ו", "כמו שכתבתי בסימן ח": the author's own book, the tense its
    // direction; "(וע"ל סי' קס"ט)" — עיין לעיל or עיין לקמן, either way (AUTHOR_WORDS)
    const word = t.gershayim ? (SEE_ABOVE.test(wordShape(t)) ? 0 : null) : AUTHOR_PAST.test(t.text) ? -1 : AUTHOR_FUTURE.test(t.text) ? 1 : null;
    if (word === null && (t.gershayim || !RELATIVE.test(t.text))) return null;
    // a commentary on the Shulchan Aruch: a siman is its base's (relative(), at the marker word)
    if (word !== null && this.base) return null;
    const addr = parseAddress(toks, i + 1, { enclosed: opensBefore(toks, i) });
    const e = addr?.elems[0];
    if (!addr || !e || !e.explicit || e.kind === "daf" || e.kind === "?" || addr.elems.some((x) => x.kind === "daf" || x.amud !== undefined)) return null;
    // measured before a siman only (the library's ערוך השולחן, the Shulchan Aruch, the ב"ח)
    if (word !== null && e.kind !== "siman") return null;
    const named = (x: Tok | undefined) => !!x && x.kind === "word" && !RELATIVE.test(x.text) && !COMMON_ABBREVIATIONS.has(wordShape(x)) && (((x.gershayim || x.geresh) && !numeralOf(x) && !LOCATION_WORD.test(wordShape(x))) || OTHER_WORK.test(x.text));
    const titled = (at: number) => at >= 0 && toks[at]?.kind === "word" && this.aliases.matchAt(toks, at).length > 0;
    if (named(before(toks, i, 1)) || named(before(toks, i, 2)) || titled(beforeIndex(toks, i, 1)) || titled(beforeIndex(toks, i, 2))) return this.drop("internal-of-another-book");
    const after = addr.closed ? addr.to + 1 : addr.to;
    if (named(toks[after]) || titled(after)) return this.drop("internal-of-another-book");
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    // "(לעיל פסוק טו)" in a midrash is a verse of the Torah, of a chapter the text does not say: the citation
    // before it was another verse's in two of three cases checked by hand (§6.8) — no link
    if (e.kind === "pasuk") return null;
    const dir = word ?? (/לעיל$/.test(t.text) ? -1 : 1);
    return this.emit(toks, line, { from: i, to, candidates: [this.selfTarget], name: t.text, elems: addr.elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "internal", numericName: false, commentators: false, internal: { dir, here: this.structure.here() } });
  }

  /**
   * A commentator's words on a daf told by the context: "וכתבו בתוס' [ד"ה רבי" after "[יבמות פ"ז ע"ב]",
   * "רש"י שם ד"ה שלא", "ובתוס' שם [ד"ה אבל]", "התוס' בדף ט"ו ע"ב ד"ה במאי", "תוד"ה הן". The commentator's
   * name, maybe "שם", maybe a daf with no tractate, and then "ד"ה" (required: "תוס' שם" alone is often
   * another place). The tractate is the last citation's (a daf of the Bavli, near: as "שם"), or the one this
   * book comments on; the link is to that commentary on the daf (the line of the ד"ה is not looked up).
   */
  private dibur(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    // "וכתבו התוספת (ד"ה לימא)": the spelling תוספת — only here, where a ד"ה must follow ("תוספת שבת" is a word)
    const who = wordIn(t, COMMENTATORS) ?? (wordIn(t, TOSEFET) && isDiburSoon(toks, i + 1) ? "תוספות" : null);
    if (!who) return null;
    const compact = /^ו?ב?תוד"ה$/.test(wordShape(t).replace(/^ה/, ""));
    let k = i + 1;
    const skip = () => {
      while (toks[k]?.kind === "punct" && "([".includes(toks[k]!.text)) k++;
    };
    if (!compact) {
      skip();
      if (isWord(toks[k], "שם")) k++;
      skip();
    }
    let elems: readonly AddrElem[] | null = null;
    let to = k;
    if (!compact) {
      const addr = parseAddress(toks, k);
      if (addr && addr.elems.length === 1 && (addr.elems[0]!.kind === "daf" || addr.elems[0]!.amud !== undefined)) {
        elems = addr.elems;
        k = addr.to;
        skip();
      }
      // "והתוס' סוף ד"ה וגובה": the end of that ד"ה — the same line
      if (toks[k]?.kind === "word" && DIBUR_POSITION.has(toks[k]!.text) && !toks[k]!.gershayim) k++;
      const d = toks[k];
      // "ד"ה", or "תוד"ה" after the place ("התוס' [שם פ"ז ע"א [תוד"ה היום]]")
      if (!d || d.kind !== "word" || !d.gershayim || !/^ו?ב?(?:תו)?דה$/.test(d.key)) return null;
    }
    // the ד"ה and the first word of its heading belong to the span
    to = toks[k + (compact ? 0 : 1)]?.kind === "word" ? k + (compact ? 1 : 2) : k + (compact ? 0 : 1);
    const last = this.last && !this.lastFar && line - this.last.line <= this.window ? this.last : null;
    // the last citation's tractate — the one it named, also when it was moved to a commentator ("רש"י ד"ה …, ותוד"ה …")
    const named = (x: { c: Citation }) => (x.c.movedFrom ?? x.c.candidates).filter((y) => y.collection === "bavli");
    const lastDaf = last && last.elems.length && (last.elems[0]!.kind === "daf" || last.elems[0]!.amud !== undefined) && named(last).length ? last : null;
    // "(בראשית יב ה) … ופירש רש"י (ד"ה אשר)": a verse just cited — the commentator's words on it
    const verse = !lastDaf && !elems && last && !last.c.internal && last.elems.length === 2 && last.elems.every((e) => e.kind === "?" || e.kind === "perek" || e.kind === "pasuk") ? (last.c.movedFrom ?? last.c.candidates).filter((y) => y.collection === "tanakh") : [];
    const lastVerse = verse.length ? last : null;
    const books = lastDaf ? named(lastDaf) : lastVerse ? verse : this.base?.collection === "bavli" ? [this.base] : null;
    if (!books?.length) return null;
    // no daf written and none before it: in a commentary on the tractate, the daf the citing line is on ("רש"י ד"ה X")
    const here = !elems && !lastDaf && !lastVerse ? this.hereDaf() : null;
    const place = elems ?? lastDaf?.elems ?? lastVerse?.elems ?? here;
    if (!place) return null;
    const moved = this.toCommentary(books, who);
    if (!moved.length) return this.drop("commentator-not-in-library");
    const dh = diburWordsAt(toks, compact ? i : k);
    return this.emit(toks, line, { ...(dh && { dh }), from: i, to: Math.max(to, i + 1), candidates: moved, name: wordShape(t), elems: place, evidence: "strong", bracketed: false, ibid: elems || !(lastDaf ?? lastVerse) ? "none" : "partial", ...((lastDaf ?? lastVerse) && !elems && { ibidOf: (lastDaf ?? lastVerse)!.c.seq }), form: "forward", numericName: false, commentators: false, rule: here ? "dibur-here" : "dibur-context", commentator: who, movedFrom: books });
  }

  /**
   * "תוס' שם", "ברש"י (שם)", "והריטב"א שם", "תוס' שם ס"ה ע"ב": a commentator and "שם" with no ד"ה (dibur() takes
   * those) — his words on the last citation's place, in the tractate or the book of the Tanakh it named (also when
   * it was moved to another commentator: "רש"י ב"ק כ"ג … ותוס' שם"), or on the daf written after "שם". The last
   * citation must be near (the "שם" window) and precise: a daf, or a chapter and a verse. Without a place of its
   * own the commentator may mean his words elsewhere ("תוס' שם" was found wrong by hand, §6.8): at most "possible".
   */
  private commentatorIbid(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    const who = wordIn(t, COMMENTATORS);
    if (!who || /תודה$/.test(t.key)) return null;
    let k = i + 1;
    const open = isPunct1(toks[k], "([");
    if (open) k++;
    if (!isWord(toks[k], "שם")) return null;
    k++;
    const last = this.last && !this.lastFar && line - this.last.line <= this.window ? this.last : null;
    if (!last || !last.elems.length || last.c.internal || last.c.unit) return null;
    const named = (last.c.movedFrom ?? last.c.candidates).filter((y) => y.collection === "bavli" || y.collection === "tanakh");
    if (!named.length || new Set(named.map((y) => y.collection)).size > 1) return null;
    const bavli = named[0]!.collection === "bavli";
    const isDaf = (e: AddrElem) => e.kind === "daf" || e.amud !== undefined;
    let elems = last.elems;
    let to = k;
    let wrote = false;
    const addr = parseAddress(toks, k, { enclosed: open });
    if (addr) {
      // "תוס' שם ס"ה ע"ב": a daf of the same tractate; "רש"י [שם פסוק יג]", "והרמב"ן (שם פסוק א)": a verse of the
      // chapter just cited; any other place is not read here
      const merged = bavli ? (addr.elems.length === 1 && isDaf(addr.elems[0]!) ? [...addr.elems] : null) : addr.elems.length === 1 && addr.elems[0]!.kind === "pasuk" && last.elems.length === 2 ? mergeIbid(last.elems, addr.elems) : null;
      if (!merged) return null;
      elems = merged;
      to = addr.to;
      wrote = true;
    } else if (bavli ? !(last.elems.length === 1 && isDaf(last.elems[0]!)) : !(last.elems.length === 2 && last.elems.every((e) => e.kind === "?" || e.kind === "perek" || e.kind === "pasuk"))) return null;
    if (isDibur(toks, to) || isDibur(toks, to + 1)) return null;
    if (open && isPunct1(toks[to], ")]")) to++;
    const moved = this.toCommentary(named, who);
    if (!moved.length) return this.drop("commentator-not-in-library");
    return this.emit(toks, line, { from: i, to, candidates: moved, name: wordShape(t), elems, evidence: "strong", bracketed: open, ibid: wrote ? "partial" : "full", ibidOf: last.c.seq, form: "forward", numericName: false, commentators: false, rule: "commentator-ibid", commentator: who, movedFrom: named });
  }

  /**
   * "ד"ה חוץ: דף לה", "וכן בדף מ"ו ע"ב": the word "דף" and a number with no tractate, in a commentary on
   * a tractate ("פסקי תוספות על יבמות") — a daf of that tractate. Only the full word "דף" ("ד'" is also
   * "ארבע"), only a daf, and not when a book we do not know is named right before ("במהרש"א דף ט'").
   * Weaker than "לעיל"/"לקמן" (which say "in this tractate"): the book is inferred, so at most "high".
   */
  private baseDaf(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (this.base?.collection !== "bavli" || !DAF_WORD.test(t.text) || t.gershayim || t.geresh) return null;
    const addr = parseAddress(toks, i, { enclosed: opensBefore(toks, i) });
    const e = addr?.elems[0];
    if (!addr || !e || e.kind !== "daf" || !e.explicit || addr.elems.length > 1) return null;
    const named = (x: Tok | undefined) => !!x && x.kind === "word" && (x.gershayim || x.geresh) && !numeralOf(x) && !COMMON_ABBREVIATIONS.has(wordShape(x)) && !/^ו?ד"ה$/.test(wordShape(x)) && !wordIn(x, COMMENTATORS) && !wordIn(x, QUALIFIERS);
    if (named(before(toks, i, 1))) return this.drop("daf-of-another-book");
    // "בסוף גיטין מייתי לה הש"ס. [דף פ"ט]": a tractate named a few words before is the daf's book
    for (let j = Math.max(0, i - 8); j < i; j++) if (this.aliases.matchAt(toks, j).some((m) => m.entry.targets.some((x) => x.collection === "bavli"))) return this.drop("daf-of-another-book");
    const to = addr.bracketed && addr.closed ? addr.to + 1 : addr.to;
    return this.emit(toks, line, { from: i, to, candidates: [this.base], name: t.text, elems: addr.elems, evidence: addr.evidence, bracketed: addr.closed, ibid: "none", form: "relative", numericName: false, rule: "base-daf" });
  }

  /**
   * A location in brackets with no book before it — "(א, כ"ז)", "(ל"ב, ה')", "(פסוק כז)", "[מ"ד ע"א]",
   * "(ס"ט:)" — is the book the context gives: the citation right before it, when it is near (the same
   * line, or the last few lines with no heading between) and of the same shape (a daf after a daf; chapter
   * and verse after a chapter-and-verse book); else, for chapter and verse, the book of the Torah the
   * headings above name ("ספר בראשית", "פרשת וירא"), or the book of the Tanakh this one comments on; for
   * a daf, the tractate this one comments on. Read as "שם" without the word, so at most "high".
   */
  private implicit(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!opensBefore(toks, i) || t.kind === "punct" || isWord(t, "שם")) return null;
    // "(מ"א ה)": a book of the Tanakh by its numeral name (numericTanakh), not a place; nor "(תה' נט)", a name
    if (t.kind === "word" && Object.hasOwn(NUMERIC_TANAKH, wordShape(t))) return null;
    if (t.kind === "word" && (t.gershayim || t.geresh) && this.aliases.matchAt(toks, i).length) return null;
    const addr = parseAddress(toks, i, { enclosed: true });
    if (!addr || !addr.closed) return null;
    const es = addr.elems;
    const isDafElem = (e: AddrElem) => e.kind === "daf" || e.amud !== undefined;
    const daf = es.length === 1 && isDafElem(es[0]!) && (es[0]!.amud !== undefined || es[0]!.explicit);
    const pair = es.length === 2 && es.every((e) => e.kind === "?" && e.amud === undefined && e.maybeAmud === undefined && e.to === undefined);
    const verse = (es.length === 1 && es[0]!.kind === "pasuk") || (es.length === 2 && es[0]!.kind === "perek" && es[1]!.kind === "pasuk");
    if (!daf && !pair && !verse) return null;
    if (isDate(toks, addr.to + 1)) return null;
    // "[ג.] מכות דף ו'": a bracket opening the line, or followed by a book's name, marks the book's own
    // sections (כסף נבחר), not a place of the citation before it
    const after = toks[addr.closed ? addr.to + 1 : addr.to];
    if (toks.slice(0, i).every((x) => x.kind === "punct") || (after?.kind === "word" && this.aliases.matchAt(toks, addr.closed ? addr.to + 1 : addr.to).length)) return null;
    // "פ' ד' אחין ([ד' ל"ב])": a chapter or a book named just before is the place's own, read with it or not at all
    for (let j = Math.max(0, i - 6); j < i - 1; j++) if (unitWordAt(toks, j) || perekAt(toks, j) || this.aliases.matchAt(toks, j).length) return null;
    const last = this.last && line - this.last.line <= IMPLICIT_WINDOW ? this.last : null;
    // a verse alone ("([פסוק ה])"): in a midrash the citation before it is often a verse quoted from another
    // book or chapter (§6.8) — no link
    if (verse && es.length === 1) return null;
    // "בע"ג ([מ"ו.])", "וההיא דבתרא ([דף ל"ב])": a name right before the bracket is the place's own book
    const prevWord = before(toks, i, 1);
    if (prevWord?.kind === "word" && (((prevWord.gershayim || prevWord.geresh) && !numeralOf(prevWord) && !COMMON_ABBREVIATIONS.has(wordShape(prevWord))) || TRACTATE_NICKNAMES.test(prevWord.text))) return null;
    // "כביבמות ([צ.])": a tractate with prefix letters matchAt does not take ("כב", "וכב")
    if (prevWord?.kind === "word" && !prevWord.gershayim && [2, 3].some((p) => /^[וכבדלמה]+$/.test(prevWord.text.slice(0, p)) && this.aliases.lookup(prevWord.text.slice(p))?.targets.some((x) => x.collection === "bavli" || x.collection === "tanakh"))) return null;
    if (last && last.elems.length && !last.c.internal) {
      const lastDaf = isDafElem(last.elems[0]!);
      const sameShape = daf ? lastDaf && last.c.candidates.some((x) => x.collection === "bavli") : !lastDaf && (last.line === line || last.c.candidates.every((x) => x.collection === "tanakh"));
      const elems = sameShape ? mergeIbid(last.elems, es) : null;
      // chapter and verse in the same line as a citation of the Tanakh: "high"; anything farther — a daf ("בסוף
      // השולח (דף מ"ח)" names its own tractate by a chapter's name), or a verse a line or more after another
      // book's ("(ל"ב, ח')" after Psalms, in a book on the Torah) — "possible" (hand check, §6.8)
      const near = !daf && last.line === line && last.c.candidates.every((x) => x.collection === "tanakh");
      // in a book on the Torah, a verse farther from the last citation is the Torah's (the headings say which book)
      const ctxFirst = !daf && !near ? this.contextBook() : null;
      if (elems && !ctxFirst) return this.emit(toks, line, { from: i, to: addr.to, candidates: last.c.candidates, name: "", elems, evidence: addr.evidence, bracketed: true, ibid: "partial", ibidOf: last.c.seq, form: "forward", numericName: false, rule: near ? "implicit-previous" : "implicit-previous-far" });
    }
    // "(דף כ"ח)" with the word "דף", a few lines after a daf of the Gemara was cited, across the headings of a book in
    // small sections (the ב"ח on the Tur: "סעיף קטן כג" between them): that tractate — "possible", like a far "שם"
    const lt = this.lastTalmud;
    if (daf && es[0]!.explicit && !last && lt && line > lt.line && line - lt.line <= IMPLICIT_ACROSS && this.base?.collection !== "bavli") {
      const cands = this.own((lt.c.movedFrom ?? lt.c.candidates).filter((x) => x.collection === "bavli" && !x.book.title.includes(" על ")));
      if (cands.length) return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: "", elems: es, evidence: addr.evidence, bracketed: true, ibid: "partial", ibidOf: lt.c.seq, form: "forward", numericName: false, commentators: false, rule: "implicit-previous-far" });
    }
    const ctx = daf ? (this.base?.collection === "bavli" ? this.base : null) : verse && es.length === 1 ? null : this.contextBook();
    if (!ctx) return null;
    // a book named a few words before is the location's book, not the context's ("בסוף גיטין … [דף פ"ט]")
    for (let j = Math.max(0, i - 8); j < i; j++) if (this.aliases.matchAt(toks, j).length) return null;
    const prev = before(toks, i, 1);
    if (prev?.kind === "word" && (prev.gershayim || prev.geresh) && !numeralOf(prev) && !COMMON_ABBREVIATIONS.has(wordShape(prev))) return null;
    const cands = this.own([ctx]);
    if (!cands.length) return null;
    return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: "", elems: es, evidence: addr.evidence, bracketed: true, ibid: "none", form: "forward", numericName: false, commentators: false, rule: "implicit-context" });
  }

  /**
   * "ואיתא שם [בגמרא בדף ל"ה ע"ב]", "וכן פי' רש"י בדף פ"ט", "מדאמרינן בדף י"ד": the word "דף" and a daf with no
   * tractate, outside brackets, right after a citation of a daf of the Gemara (the same line or the one before, no
   * heading between) — that tractate, read as "שם" with a new daf, so at most "high". Only when no other book is
   * named between them; in a commentary on a tractate the daf is its own (baseDaf), unless that rule saw another
   * tractate named right before — then it is that one, when it is the last citation's.
   */
  private contextDaf(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!DAF_WORD.test(t.text) || t.gershayim || t.geresh || opensBefore(toks, i)) return null;
    const last = this.last && line - this.last.line <= 1 && !this.lastFar ? this.last : null;
    if (!last || last.c.internal || last.c.unit || !last.elems.length) return null;
    const isDafElem = (e: AddrElem) => e.kind === "daf" || e.amud !== undefined;
    if (!isDafElem(last.elems[0]!)) return null;
    const named = (last.c.movedFrom ?? last.c.candidates).filter((x) => x.collection === "bavli" && !x.book.title.includes(" על "));
    if (!named.length) return null;
    const addr = parseAddress(toks, i);
    const e = addr?.elems[0];
    if (!addr || !e || e.kind !== "daf" || !e.explicit || addr.elems.length > 1) return null;
    // "במהרש"א דף ט'": a name we do not know right before is the daf's own book; so is a plain word before "דף"
    // with no ב ("בפי' מערכת דף ע'" — a page of מערכת האלקות): "איתא בדף", "רש"י בדף", "עיין דף", "שם דף" read on
    const prev = before(toks, i, 1);
    if (!/^ו?ב/.test(t.text) && prev?.kind === "word" && !prev.gershayim && !prev.geresh && !CONTEXT_DAF_BEFORE.has(prev.text) && !wordIn(prev, QUALIFIERS) && !wordIn(prev, COMMENTATORS) && beforeIndex(toks, i, 1) === i - 1) return this.drop("daf-of-another-book");
    if (prev?.kind === "word" && (prev.gershayim || prev.geresh) && !numeralOf(prev) && !COMMON_ABBREVIATIONS.has(wordShape(prev)) && !wordIn(prev, COMMENTATORS) && !wordIn(prev, QUALIFIERS)) return this.drop("daf-of-another-book");
    // another book named between the last citation and the daf
    const keys = new Set(named.map((x) => x.book.key));
    const from = last.line === line ? toks.findIndex((x) => x.rawStart >= last.c.rawEnd) : 0;
    for (let j = Math.max(0, from); j < i; j++) if (this.aliases.matchAt(toks, j).some((m) => !m.entry.targets.some((x) => keys.has(x.book.key)))) return this.drop("daf-of-another-book");
    // "וכן פי' רש"י בדף פ"ט": a commentator right before — his words on that daf
    const who = commentatorBefore(toks, i);
    const cands = who ? this.toCommentary(named, who) : this.own(named);
    if (!cands.length) return who ? this.drop("commentator-not-in-library") : null;
    return this.emit(toks, line, { from: i, to: addr.to, candidates: cands, name: t.text, elems: addr.elems, evidence: addr.evidence, bracketed: false, ibid: "partial", ibidOf: last.c.seq, form: "forward", numericName: false, commentators: false, rule: "context-daf", ...(who && { commentator: who, movedFrom: named, ...(diburWordsAt(toks, addr.to) && { dh: diburWordsAt(toks, addr.to)! }) }) });
  }

  /** the book of the Tanakh the context names: a heading above ("ספר שמות", "פרשת וירא"), else the book this one comments on */
  private contextCache: AliasTarget | null | undefined;
  private contextBook(): AliasTarget | null {
    if (this.contextCache !== undefined) return this.contextCache;
    let found: AliasTarget | null = null;
    for (const name of this.structure.names().reverse()) {
      const n = normTitle(name).replace(/^ספר /, "");
      const book = this.aliases.lookup(n)?.targets.find((x) => x.tier === "title" && x.collection === "tanakh");
      if (book) {
        found = book;
        break;
      }
      const parsha = /^פרשת (.+)$/.exec(n)?.[1];
      if (parsha && this.units?.size) {
        const toks = citationTokens(parsha);
        const m = this.units.matchAt(toks, 0, ["parsha"]);
        const full = m && m.to === toks.length ? m.matches.filter((x) => x.full) : [];
        if (full.length === 1) {
          found = { book: full[0]!.unit.book, tier: "derived", collection: "tanakh" };
          break;
        }
      }
    }
    if (!found) {
      // "מדרש תנאים על ספר דברים": the book of the Tanakh after "ספר", as in the headings above
      const on = / על (.+)$/.exec(normTitle(this.sourceTitle))?.[1]?.replace(/^ספר /, "");
      found = (on && this.aliases.lookup(on)?.targets.find((x) => x.tier === "title" && x.collection === "tanakh")) || null;
    }
    return (this.contextCache = found);
  }

  /** "(שם)", "(שם ד)", "שם פסוק ד", "שם דף ה ע"ב" at toks[i]. */
  private ibid(toks: readonly Tok[], i: number, line: number): number | null {
    const t = toks[i]!;
    if (!this.last || (t.text !== "שם" && t.text !== "ושם") || t.gershayim || t.geresh) return null;
    // "הפ"ת שם סק"ט": "שם" after a name we do not know refers to THAT book, not to our last citation
    const prev = toks[i - 1];
    // "רמ"א שם סעי' ב'" after "מג"א סי' ש"ו": the Rema's gloss in the Shulchan Aruch, at the last citation's siman
    // ("רמ"א" is also the numeral 241, so the guard below would let it through as a number)
    if (prev?.kind === "word" && /^[ובהלד]{0,2}רמ"א$/.test(wordShape(prev))) return this.remaIbid(toks, i, line) ?? this.drop("ibid-other-book");
    if (prev?.kind === "word" && (prev.gershayim || prev.geresh) && !numeralOf(prev) && !this.aliases.matchAt(toks, i - 1).length) return this.drop("ibid-other-book");
    // …and so does "המ"ל (שם)", "הרשב"א [שם]", "הרמב"ם ז"ל (שם)": an author's name before the bracket
    // (past ז"ל) — a quoted name with the article, or a commentator's ("רש"י (שם)")
    let at = beforeIndex(toks, i, 1);
    if (at >= 0 && HONORIFICS.has(wordShape(toks[at]!))) at = beforeIndex(toks, i, 2);
    const author = at >= 0 && at < i - 1 ? toks[at] : undefined;
    const quotedAuthor = author?.kind === "word" && author.gershayim && author.text[0] === "ה" && !NOT_AUTHORS.has(wordShape(author));
    if (author?.kind === "word" && !numeralOf(author) && !this.aliases.matchAt(toks, at).length && (quotedAuthor || wordIn(author, COMMENTATORS) || wordIn(author, QUALIFIERS) === "rambam")) return this.drop("ibid-other-book");
    const inBracket = toks[i - 1]?.kind === "punct" && "([".includes(toks[i - 1]!.text);
    const side = this.ibidAmud(toks, i, line, inBracket);
    if (side !== undefined) return side;
    // "(שם שם לב)": the same book and the same chapter — the numbers replace the deepest level
    // "(שם שם לב)", "(שם, שם, י"ח)"
    const twice = isWord(toks[i + 1], "שם") ? 1 : toks[i + 1]?.kind === "punct" && toks[i + 1]!.text === "," && isWord(toks[i + 2], "שם") ? 2 : 0;
    const addr = parseAddress(toks, i + 1 + twice, { enclosed: inBracket });
    if (this.lastFar && !addr) return null;
    if (!addr) {
      // only "(שם)" — a bare "שם" in running text is the word "there"/"name"
      if (inBracket && closesAt(toks, i + 1)) return this.emit(toks, line, { from: i, to: i + 1, candidates: this.last.c.candidates, name: "שם", elems: this.last.elems, evidence: "strong", bracketed: true, ibid: "full", ibidOf: this.last.c.seq, form: "forward", numericName: false, ...(this.last.c.internal && { internal: this.last.c.internal }) });
      return null;
    }
    if (!inBracket && addr.evidence !== "strong") return null;
    const elems = mergeIbid(this.last.elems, addr.elems);
    if (!elems) return this.drop("ibid-shape");
    return this.emit(toks, line, { from: i, to: addr.to, candidates: this.last.c.candidates, name: "שם", elems, evidence: addr.evidence, bracketed: inBracket || addr.bracketed, ibid: "partial", ibidOf: this.last.c.seq, form: "forward", numericName: false, ...(this.last.c.internal && { internal: this.last.c.internal }), ...((this.lastFar || t.text === "ושם" || twice === 2) && { rule: this.lastFar ? "ibid-far" : "ibid-v4" }) });
  }

  /**
   * "רמ"א שם סעי' ב'": the Shulchan Aruch (where the Rema's glosses are) at the siman of the last citation — of the
   * Shulchan Aruch itself or of a commentary on one part of it ("מג"א סי' ש"ו") — and the seif written after "שם".
   * Another book than the last citation's, so no `ibidOf` (that would keep it to the book chosen there).
   */
  private remaIbid(toks: readonly Tok[], i: number, line: number): number | null {
    const last = this.last;
    if (!last || this.lastFar || last.elems[0]?.kind !== "siman") return null;
    const addr = parseAddress(toks, i + 1);
    if (!addr || addr.evidence !== "strong" || addr.elems[0]!.kind !== "seif") return null;
    const parts = new Map<string, AliasTarget>();
    for (const c of last.c.candidates) {
      const title = c.collection === "sa" ? c.book.title : c.collection === "sa-commentary" ? saBaseOf(c.book.title) : null;
      const t = title ? this.aliases.lookup(title)?.targets.find((x) => x.tier === "title" && x.collection === "sa") : undefined;
      if (t) parts.set(t.book.key, t);
    }
    const cands = this.own([...parts.values()]);
    if (cands.length !== 1) return null;
    return this.emit(toks, line, { from: i - 1, to: addr.to, candidates: cands, name: 'רמ"א', elems: [last.elems[0]!, ...addr.elems], evidence: "strong", bracketed: false, ibid: "partial", form: "forward", numericName: false, commentators: false, rule: "rema-ibid" });
  }

  /** The siman the citing line is on: the first level of its own reference, when it is a number ("משנה ברורה, תמה, א" → 445). */
  private hereSiman(): number | null {
    const k = this.structure.here().keys?.[0];
    return k && /^n\d+$/.test(k) ? Number(k.slice(1)) : null;
  }

  /**
   * The daf the citing line is on, from its own reference, in a commentary on a tractate ("תוספות על בבא
   * קמא, כג:, ב" → כג:), or null.
   */
  private hereDaf(): AddrElem[] | null {
    if (this.base?.collection !== "bavli") return null;
    const key = this.structure.here().keys?.find((k) => /^d\d+[ab]$/.test(k));
    if (!key) return null;
    const n = Number(key.slice(1, -1));
    return [{ kind: "daf", n, amud: key.endsWith("a") ? 1 : 2, explicit: true, numeral: { n, form: "gershayim", common: false } }];
  }

  /**
   * "ושם ע"ב ד"ה אלא", "(שם ע"א)": the other amud of the last citation's daf. With a ד"ה after it, only when the
   * last citation was a commentator's (its words on that amud); a ד"ה with no commentator is dropped as usual.
   * Undefined when this is not "שם" and an amud alone.
   */
  private ibidAmud(toks: readonly Tok[], i: number, line: number, inBracket: boolean): number | null | undefined {
    const a = amudOnlyAt(toks, i + 1);
    const last = this.last;
    if (!a || !last || this.lastFar) return undefined;
    const prev = last.elems[0];
    // "התוס' ע"ז כ"ו א' ד"ה … ושם ע"ב ד"ה": the daf may have been written with a lone amud letter
    const letterAmud = last.elems.length === 2 && prev?.kind === "?" && last.elems[1]!.kind === "?" && last.elems[1]!.n <= 2 && last.elems[1]!.numeral.form !== "gershayim" && last.c.candidates.some((c) => c.collection === "bavli");
    if (!prev || (last.elems.length !== 1 && !letterAmud) || (!letterAmud && prev.kind !== "daf" && prev.amud === undefined)) return undefined;
    const to = i + 1 + a[1];
    const dh = diburWordsAt(toks, to);
    /*
     * A ד"ה with no commentator before it ("ברכות יג. … ושם ע"ב ד"ה והא"): the words of SOME commentary on the other amud, which
     * one is not written — as "ברכות יג: ד"ה והא" (#41 B7), the amud itself, a coarse place, "possible" at most (engine.ts
     * PENALTY.diburNoCommentator). Before, it was dropped (V7 #42 C21). The last citation in a commentary's own book ("רש"י על ברכות
     * יג.") is that commentary's words.
     */
    const noCommentator = !!dh && !last.c.commentator && !last.c.candidates.some((x) => / על /.test(x.book.title));
    /*
     * "תוספות על ברכות יג. … ושם ע"ב ד"ה אלא": the commentary's own book, so the words are its words on the other amud — but the
     * ד"ה is looked for only after a commentator's name (engine.ts refineDibur reads `dh`, set below only with `commentator`), so
     * the link is to the START of the amud, not to the words. As coarse as B7: at most "possible" (V7 round 2 review, finding 10;
     * before, "high"). Without a ד"ה, "ושם ע"ב" is the amud itself and stays `ibid-amud`.
     */
    const unplacedDibur = !!dh && !noCommentator && !last.c.commentator;
    const elems: AddrElem[] = [{ ...prev, kind: "daf", amud: a[0], explicit: true }];
    const { maybeAmud: _m, amudGlued: _g, ...daf } = elems[0]!;
    return this.emit(toks, line, { from: i, to: dh ? Math.min(to + 2, toks.length) : to, candidates: last.c.candidates, name: "שם", elems: [daf], evidence: "strong", bracketed: inBracket, ibid: "partial", ibidOf: last.c.seq, form: "forward", numericName: false, rule: noCommentator ? "dibur-no-commentator" : unplacedDibur ? "ibid-amud-dibur" : "ibid-amud", ...(last.c.commentator && { commentator: last.c.commentator, ...(dh && { dh }), ...(last.c.movedFrom && { movedFrom: last.c.movedFrom }) }), ...(last.c.internal && { internal: last.c.internal }) });
  }

  /**
   * A commentary named right before the citation by one of its names in the library — an acronym
   * ("אוה"ח", "גו"א", "רמב"ן") the database gives to "<author> על <book>" — when that commentary is on the
   * cited book: the citation is its words there. Only quoted acronyms (a plain word is too often running text).
   */
  private libraryCommentaryBefore(toks: readonly Tok[], from: number, candidates: readonly AliasTarget[]): { name: string; targets: AliasTarget[] } | null {
    const at = beforeIndex(toks, from, 1);
    const last = toks[at];
    if (at < 0 || last?.kind !== "word" || !last.gershayim || numeralOf(last)) return null;
    for (let start = Math.max(0, at - 2); start <= at; start++) {
      for (const m of [...this.aliases.matchAt(toks, start), ...this.aliases.authorNamesAt(toks, start)]) {
        // "וכמ"ש בשבת (פט.)" is "as written", not כ + "מ"ש" (מלאכת שלמה)
        if (m.to !== at + 1 || m.prefix.includes("כ") || RUNNING_TEXT_NAMES.has(m.entry.text) || COMMON_ABBREVIATIONS.has(wordShape(toks[start]!))) continue;
        const targets: AliasTarget[] = [];
        for (const c of candidates) {
          const on = this.aliases.commentariesOn.get(c.book.title.replace(/[״]/g, '"')) ?? [];
          // the acronym must be the AUTHOR's initials ("אוה"ח" — אור החיים): book_acronym also gives "לח"מ" to לחם שמים
          const letters = keyOfName(m.entry.text).replace(/ /g, "");
          for (const t of m.entry.targets) {
            const x = on.find((y) => y.book.key === t.book.key);
            if (!x || targets.some((y) => y.book.key === t.book.key)) continue;
            const author = keyOfName(x.author).replace(/^ה(?=\S)/, "").split(" ");
            if (author.join("") === letters || abbreviates(letters, author)) targets.push({ book: t.book, tier: c.tier, collection: c.collection });
          }
        }
        const own = this.own(targets);
        if (own.length) return { name: m.entry.text, targets: own };
      }
    }
    return null;
  }

  /** the targets without the source book itself */
  private own(targets: readonly AliasTarget[]): AliasTarget[] {
    return targets.filter((t) => t.book.key !== this.sourceKey);
  }

  private emit(
    toks: readonly Tok[],
    line: number,
    c: {
      from: number;
      to: number;
      candidates: readonly AliasTarget[];
      name: string;
      elems: readonly AddrElem[];
      evidence: Address["evidence"];
      bracketed: boolean;
      ibid: IbidKind;
      ibidOf?: number;
      form: Citation["form"];
      numericName: boolean;
      m?: AliasMatch;
      unit?: CitedUnit;
      /** a commentator's name before it retargets the citation (default true) */
      commentators?: boolean;
      /** the rule that read it, beyond its form (Citation.rule) */
      rule?: string;
      ordinal?: boolean;
      internal?: InternalRef;
      /** the citation was already moved to this commentator's book */
      commentator?: string;
      /** the words of the ד"ה after it */
      dh?: readonly string[];
      /** the books named before the citation was moved to a commentator */
      movedFrom?: readonly AliasTarget[];
    },
  ): number | null {
    // "אם ישב בסוכה ח' ימים", "עד שבועות מ"ד ימים": numbers followed by what they count are a quantity, not a place
    const lastElem = c.elems.at(-1);
    if (!c.bracketed && lastElem && !lastElem.explicit && lastElem.amud === undefined && countedAt(toks, c.to)) return this.drop("quantity");
    // "הוריות 10 סעיפים", "נדרים 50 אחוז": ONE bare Arabic number, no place word, no bracket, and a plain Hebrew word right after it —
    // more often a count of that word than an address (issue #41 B8); the list of counted words above cannot hold every noun, so it is
    // kept, at "possible" at most (engine.ts PENALTY.quantityLike)
    const quantityLike = !c.bracketed && c.elems.length === 1 && !!lastElem && lastElem.numeral.form === "digits" && !lastElem.explicit && lastElem.amud === undefined && lastElem.maybeAmud === undefined && plainWordAt(toks, c.to);
    let candidates = c.candidates;
    let movedFrom = c.movedFrom;
    const qualifier = qualifierBefore(toks, c.from);
    let commentator: string | undefined = c.commentator;
    let rule = c.rule;
    /** a glossary that links the place itself too (CommentatorGlossary.alsoBase): the books as named */
    let alsoBase: readonly AliasTarget[] | null = null;
    let alsoBaseRule = "title-commentator-base";
    let diburWords: readonly string[] | null = c.dh ?? null;
    /** where the anchor starts: the commentator's name right before the place, when the citation was moved to him (issue #42 C19) */
    let spanFrom = c.from;
    if ((c.ibid === "none" || c.ibid === "book") && c.commentators !== false) {
      // "בירושלמי פ"ח דכתובות": the qualifier adds that collection's book of the same tractate
      if (qualifier && !candidates.some((x) => x.collection === qualifier)) candidates = [...candidates, ...this.siblings(candidates, qualifier)];
      // a commentator named right before ("תוס' פסחים ל"א") or right after ("לעיל כ"ג ע"א תוס' ד"ה"):
      // the citation points into that commentary
      // …or before a bracket that holds the place and its ד"ה, past words that tell where in the chapter
      // ("ובתוס' ס"פ הספינה [ב"ב פ"ח ע"ב ד"ה התם]", "תוס' סוף פרק ד' אחין [יבמות ל"ד ע"א ד"ה והוציאו]")
      const before = commentatorBefore(toks, c.from) ?? (opensBefore(toks, c.from) && isDibur(toks, c.to) ? this.commentatorAcrossBracket(toks, c.from) : undefined);
      // after the place, only with its ד"ה or "שם" ("לעיל כ"ג ע"א תוס' ד"ה", "(דף ל) בתוס' שם"): "(ב"מ פד:),
      // כרש"י ובעלי התוספות" is a comparison, not the commentary's words on the daf
      const afterAny = before ? undefined : commentatorAfter(toks, c.to);
      // "זבחים מ"ו ב' תוד"ה אבל": the commentator's word is itself the ד"ה
      // — in a bracket of its own only with the ד"ה: "(תוס' שם ס"ה ע"ב)" is his words on another daf
      const after = afterAny && (isDibur(toks, afterAny.next) || (!afterAny.opened && isWord(toks[afterAny.next], "שם")) || diburWordsAt(toks, afterAny.next - 1)) ? afterAny : undefined;
      const who = before ?? after?.who;
      let lib: { name: string; targets: AliasTarget[] } | null = null;
      const dh = isDibur(toks, after ? after.next : c.to);
      const named = candidates.some((x) => / על /.test(x.book.title));
      // "תוס' (מנחות צג.) ד"ה X", "יבמות מ"ז ע"ב תוד"ה במקום": the words of the ד"ה
      if (who && !named) diburWords = diburWordsAt(toks, after ? after.next : c.to) ?? (after ? diburWordsAt(toks, after.next - 1) : null);
      if (who && !named) {
        const moved = this.toCommentary(candidates, who);
        if (!moved.length) {
          this.drop("commentator-not-in-library");
          return c.to;
        }
        // "(שבת סח א, ותוס' ד"ה דאית)", "(סנהדרין מח א, ורש"י שם ד"ה מצוה)": the place AND the commentator's words on
        // it ("and Tosafot") — the place is cited too (LINKER links both; before, only the commentary was linked)
        if (!before && after && isPunct1(toks[c.to], ",") && after.next === c.to + 2 && /^ו/.test(toks[c.to + 1]!.text)) {
          alsoBase = candidates;
          alsoBaseRule = "commentator-after-base";
        }
        movedFrom = candidates;
        candidates = moved;
        commentator = who;
        if (commentatorBefore(toks, c.from)) spanFrom = nameStart(toks, c.from, commentatorBeforeAt(toks, c.from), 1);
      } else if (!named && (lib = this.libraryCommentaryBefore(toks, c.from, candidates)) !== null) {
        // "ובאוה"ח [שמות ג, ד]", "ובגו"א [ויקרא פ"א]": a commentary's name in the library, on the cited book
        movedFrom = candidates;
        candidates = lib.targets;
        commentator = lib.name;
        spanFrom = nameStart(toks, c.from, beforeIndex(toks, c.from, 1), lib.name.split(" ").length);
        rule = rule ?? "commentator-named";
        if (dh) diburWords = diburWordsAt(toks, c.to);
      } else if (dh && !named) {
        // "ברכות יג: ד"ה והא": the words of SOME commentary on the daf, which one is not written. The daf itself is the nearest
        // place that is sure, and a coarse one: linked at "possible" (engine.ts PENALTY.diburNoCommentator; issue #41 B7 —
        // before, the citation was dropped, and nothing was linked or listed)
        rule = "dibur-no-commentator";
      } else if (!who && this.glossary && candidates.some((x) => this.glossary!.on.includes(x.collection))) {
        // a glossary of a commentator's words ("אוצר לעזי רש"י"): "(חולין פד:)" is where HE wrote it. Only the
        // collections he wrote on are moved — "חולין" is also the Mishna's name, which has no Rashi; a daf finds
        // no place there anyway
        const glossary = this.glossary;
        const moved = this.toCommentary(candidates.filter((x) => glossary.on.includes(x.collection)), glossary.commentator);
        if (moved.length) {
          if (glossary.alsoBase) alsoBase = candidates;
          movedFrom = candidates;
          candidates = moved;
          commentator = glossary.commentator;
          rule = "title-commentator";
        }
      } else if (!who && candidates.length && candidates.every((x) => x.collection === "rambam")) {
        // "המל"מ [בפ"א מהל' תמידין]", "הראב"ד פי"ו מאישות": a commentary on the Rambam named right before —
        // its words on that chapter; when the library does not have it, the Rambam's chapter stays
        const rc = rambamCommentatorBefore(toks, c.from, c.form === "reversed");
        const moved = rc ? this.toCommentary(candidates, rc) : [];
        if (moved.length) {
          candidates = moved;
          commentator = rc;
          // the name as written, one or two words ("המל"מ", "לחם משנה"), after an honorific between it and the place
          let at = beforeIndex(toks, c.from, 1);
          if (at >= 0 && HONORIFICS.has(wordShape(toks[at]!))) at = beforeIndex(toks, c.from, 2);
          const two = at > 0 && toks[at - 1]?.kind === "word" && RAMBAM_COMMENTATORS.some(([n]) => n.includes(" ") && n.endsWith(wordShape(toks[at]!)));
          spanFrom = nameStart(toks, c.from, at, two ? 2 : 1);
        }
      }
    }
    candidates = [...candidates].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
    // the anchor: from the commentator's name (if any) to the end of the place, with no bracket left open or closed alone in it
    const span = balancedSpan(toks, spanFrom, c.to);
    const partContext = this.partContextAt(c.from, line);
    const first = toks[span.from]!;
    const lastTok = toks[span.to - 1]!;
    const cit: Citation = {
      seq: this.seq++,
      line,
      rawStart: first.rawStart,
      rawEnd: lastTok.rawEnd,
      text: toks.slice(c.from, c.to).map((t) => wordShape(t)).join(" "),
      candidates,
      name: c.name,
      elems: c.elems,
      evidence: c.evidence,
      bracketed: c.bracketed,
      ibid: c.ibid,
      ...(c.ibidOf !== undefined && { ibidOf: c.ibidOf }),
      form: c.form,
      ...(qualifier && { qualifier }),
      ...(commentator && { commentator }),
      ...(commentator && movedFrom && { movedFrom }),
      ...(c.unit && { unit: c.unit }),
      ...(rule && { rule }),
      ...(c.ordinal && { ordinal: true }),
      ...(c.internal && { internal: c.internal }),
      ...(commentator && diburWords?.length && { dh: diburWords }),
      ...(quantityLike && { quantityLike: true as const }),
      ...(partContext && { partContext }),
      numericName: c.numericName,
    };
    this.citations.push(cit);
    if (alsoBase) {
      // ...and the place itself, as written (the library links both: LIBRARY_BENCHMARK §6.4). A citation of
      // its own, so each is resolved and scored by itself; "שם" after them follows the commentator's (this.last)
      const { commentator: _who, movedFrom: _from, dh: _dh, ...plain } = cit;
      this.citations.push({ ...plain, seq: this.seq++, candidates: [...alsoBase].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]), rule: alsoBaseRule });
    }
    this.last = { c: cit, line, elems: c.elems };
    if (c.elems[0] && (c.elems[0].kind === "daf" || c.elems[0].amud !== undefined) && (cit.movedFrom ?? cit.candidates).some((x) => x.collection === "bavli" && !x.book.title.includes(" על "))) this.lastTalmud = { c: cit, line };
    // the anchor may have taken the rest of a bracket the place opened ("ברכות (יג: ושם)"): those words are not read again
    return Math.max(c.to, span.to);
  }

  /**
   * A commentator's name up to five words before the bracket the citation at toks[i] opens with, with no other book
   * and no punctuation but a comma between them (the words between say where in the chapter: "ס"פ הספינה").
   */
  private commentatorAcrossBracket(toks: readonly Tok[], i: number): string | undefined {
    let j = i - 1;
    while (j >= 0 && toks[j]!.kind === "punct" && "([".includes(toks[j]!.text)) j--;
    for (let words = 0; j >= 0 && words < 5; j--) {
      const t = toks[j]!;
      if (t.kind === "punct") {
        if (t.text === ",") continue;
        return undefined;
      }
      words++;
      const who = wordIn(t, COMMENTATORS);
      if (who) return who;
      if (this.aliases.matchAt(toks, j).length) return undefined;
    }
    return undefined;
  }

  /** "תוס'" + a citation of כתובות → "תוספות על כתובות", when the library has it. */
  private toCommentary(candidates: readonly AliasTarget[], who: string): AliasTarget[] {
    const exact: AliasTarget[] = [];
    const loose: AliasTarget[] = [];
    const whoKey = keyOfName(who);
    for (const c of candidates) {
      const list = (this.aliases.commentariesOn.get(c.book.title.replace(/[״]/g, '"')) ?? []).filter((x) => x.book.key !== this.sourceKey);
      // the commentary whose author IS the name ("תוספות", "רש"י"); else one whose author has it as a word
      // ("חידושי הרמב"ן"); several → all of them (resolution calls a tie ambiguous)
      const same = list.filter((x) => keyOfName(x.author) === whoKey);
      for (const x of same) exact.push({ book: x.book, tier: c.tier, collection: c.collection });
      if (!same.length) for (const x of list.filter((x) => keyOfName(x.author).split(" ").some((k) => k === whoKey || k === `ה${whoKey}`))) loose.push({ book: x.book, tier: c.tier, collection: c.collection });
    }
    // "התוס' בפ"ב דע"ז": תוספות on the Gemara, not תוספות יום טוב on the Mishna of the same name — an author who
    // IS the name, on one of the books, wins over authors who only have it as a word
    return exact.length ? exact : loose;
  }

  /** the book of the same tractate in another collection (the Yerushalmi of כתובות…) */
  private siblings(candidates: readonly AliasTarget[], coll: Collection): AliasTarget[] {
    const out: AliasTarget[] = [];
    for (const c of candidates) {
      const t = tractateOfTitle(c.book.title, c.collection);
      const sib = t ? this.aliases.tractates.get(t)?.get(coll) : undefined;
      if (sib && sib.book.key !== this.sourceKey && !out.some((x) => x.book.key === sib.book.key)) out.push(sib);
    }
    return out;
  }

  get lastLine(): number {
    return this.lastLineSeen;
  }
}

const keyOfName = (s: string): string => unifyFinals(s.replace(/["'׳״]/g, "")).replace(/\s+/g, " ").trim();

/** The part of the Shulchan Aruch a commentary on it is on ("שולחן ערוך, אורח חיים"), or null. */
function saBaseOf(title: string): string | null {
  const t = saSpelling(normTitle(title));
  if (Object.hasOwn(SA_COMMENTARY_BASE, t)) return SA_COMMENTARY_BASE[t]!;
  const part = / על שולחן ערוך,? (.+)$/.exec(t)?.[1];
  return part ? `שולחן ערוך, ${part}` : null;
}

/** the commentaries on the Shulchan Aruch whose titles do not say so */
const SA_COMMENTARY_BASE: Readonly<Record<string, string>> = {
  "משנה ברורה": "שולחן ערוך, אורח חיים",
  "מגן אברהם": "שולחן ערוך, אורח חיים",
  "ביאור הלכה": "שולחן ערוך, אורח חיים",
  "שער הציון": "שולחן ערוך, אורח חיים",
};

/** The parts of the Shulchan Aruch by name, for a work whose title names it but no part of it (CitationScanner.partBases). */
function saPartBases(aliases: AliasIndex, sourceTitle: string): Map<string, AliasTarget> | null {
  const title = saSpelling(normTitle(sourceTitle));
  if (!/(?:^|\s)שולחן ערוך(?:\s|,|$)/.test(title) || collectionOf(sourceTitle) === "sa" || Object.keys(SA_PARTS).some((p) => title.endsWith(p))) return null;
  const out = new Map<string, AliasTarget>();
  for (const part of Object.keys(SA_PARTS)) {
    const t = aliases.lookup(`שולחן ערוך, ${part}`)?.targets.find((x) => x.tier === "title" && x.collection === "sa");
    if (t) out.set(part, t);
  }
  return out.size ? out : null;
}

/**
 * The book a commentary is on — the target of "לעיל/לקמן <daf>" (a tractate) and of a bare "סימן"
 * (the Shulchan Aruch): "… על גיטין" → גיטין; "… על שולחן ערוך אורח חיים" → "שולחן ערוך, אורח חיים".
 */
function baseOf(aliases: AliasIndex, sourceTitle: string): AliasTarget | null {
  const title = saSpelling(sourceTitle.replace(/[״]/g, '"'));
  const on = / על (.+)$/.exec(title)?.[1];
  // "קול יעקב על שולחן ערוך": no part in the title — the part is each line's (partBaseHere)
  if (on === "שולחן ערוך") return null;
  const names = [on, on && /^שולחן ערוך (.+)$/.exec(on) ? `שולחן ערוך, ${on.slice("שולחן ערוך ".length)}` : undefined, Object.hasOwn(SA_COMMENTARY_BASE, title) ? SA_COMMENTARY_BASE[title] : undefined];
  for (const n of names) {
    if (!n) continue;
    const t = aliases.lookup(n)?.targets.find((x) => x.tier === "title" && (x.collection === "bavli" || x.collection === "sa"));
    if (t) return t;
  }
  return null;
}

/** names that are far more often words of running text when they open a citation: "מ"ש" (מעשר שני / מה שכתב) */
const RUNNING_TEXT_NAMES = new Set(['מ"ש']);

/** quoted abbreviations of running text that name no book ("כמ"ש בסימן…", "ע"ש") */
const COMMON_ABBREVIATIONS = new Set(['כמ"ש', 'וכמ"ש', 'כמש"כ', 'וכמש"כ', 'ע"ש', 'וע"ש', 'עיי"ש', "וכו'", "כו'", 'א"כ', 'מ"מ', 'הנ"ל', 'כנ"ל', 'ז"ל', 'ע"פ', "עי'", "ועי'", 'ס"ל', 'דס"ל', 'וכ"כ', 'כ"כ', "כדאי'", "עיין", 'ר"ל', 'ג"כ', 'וכ"ש', 'כ"ש', "אפי'", "ואפי'"]);
/** quoted words with the article that are not an author ("הנ"ל", "ה"ה" — הוא הדין) */
const NOT_AUTHORS = new Set(['הנ"ל', 'ה"ה', 'הנז"ל', 'הע"ה']);
/** honorifics after an author's name ("הרמב"ם ז"ל (שם)") */
const HONORIFICS = new Set(['ז"ל', 'זצ"ל', 'ז"ל:', 'נ"י', 'שליט"א', 'זלה"ה', 'ע"ה']);
/** words that name another work before a siman ("בתשובה סימן צ"ז") */
const OTHER_WORK = /^[וב]{0,2}(?:תשובה|תשובות|תשו|ספר|ס|שו"ת|שות)$/;

/** a location word with quote marks ("ס"ק", "סי'", "הל'"): not another book's name before an internal reference */
const LOCATION_WORD = /^[ובד]{0,2}(?:ס"ק|סק'|סי'|סע'|סעי'|הל'|פ'|פר'|ס"ס|ססי'|או')$/;

/** words for "responsa" before or after an author's name ("בתשו'", "בתשובת", "שו"ת", "בתשובות") */
const RESPONSA_WORD = /^[ובלד]{0,2}(?:תשו'|תשובת|תשובות|תשובה|שו"ת|שות|בתשו')$/;
/** authors whose name alone names many works ("רמ"א סי' נ"ג" is the Shulchan Aruch's gloss): only with a word for responsa */
const AUTHOR_NAMES_KEYS = new Set(["רמבמ", "רמבנ", "רמא", "רשבא", "ראש", "ריטבא", "רנ", "ריפ", "רשי", "מהרשא", "מהרשל", "רשבמ", "ראבד", "רמ"]);

/** an author with more other works than this: his name alone and a siman are no reference to his responsa */
const MAX_OTHER_WORKS = 3;

/** past the ibid window, how far "שם" with a place of its own (or "<book> שם") may still reach, scored lower */
const FAR_WINDOW = 15;

/** how many lines after a part of the Shulchan Aruch is named in the text it is still the context of a citation (Citation.partContext) */
const PART_WINDOW = 10;

/** "בבתרא", "דקמא", "במציעא": a tractate by its nickname (the Bavot), right before a place */
const TRACTATE_NICKNAMES = /^[ובד]{0,2}(?:בתרא|קמא|מציעא)$/;

/** how many lines back a bare location in brackets may take its book from the citation before it */
const IMPLICIT_WINDOW = 3;
/** …and how far "(דף X)" may reach back to a daf of the Gemara across headings */
const IMPLICIT_ACROSS = 6;

/** the word "דף" with a ב/ו ("בדף", "ובדף") — not "ד'" */
const DAF_WORD = /^(?:ו?ב)?דף$/;

/** "לעיל", "לקמן", with a prefix ("ולקמן", "דלעיל", "כדלקמן") */
const RELATIVE = /^(?:[ודכ]{0,2})(?:לעיל|לקמן|להלן)$/;
/*
 * AUTHOR_WORDS: the author pointing into his own book without "לעיל"/"לקמן" — "כמו שנתבאר בסימן ל"ח", "ויתבאר
 * בסי' צ"ו", "כמו שכתבתי בסימן ח'" (the tense is the direction), and "(וע"ל סי' קס"ט)", which the Shulchan
 * Aruch writes for עיין לעיל and עיין לקמן alike. Measured on the database's links of these words to a siman
 * (DB links of the line to the book itself at that siman / to the Shulchan Aruch / to none): the verbs in
 * ערוך השולחן 1,853 / 471 / 684, בית יוסף 377 / 86 / 855, ב"ח 85 / 32 / 121, responsa almost never; "וע"ל" in
 * the four parts of the Shulchan Aruch 558 / 17 / 57, ב"ח 200 / 28 / 398. "כמבואר"/"כמ"ש" (as is explained —
 * anywhere) and "עיין" are no word of the book's own: not taken.
 */
const AUTHOR_PAST = /^(?:[וכ]{0,2}ש?)(?:נתבאר|נתבארו|ביארנו|בארנו|ביארתי|בארתי|כתבתי|כתבנו)$/;
const AUTHOR_FUTURE = /^(?:[וכ]{0,2}ש?)(?:יתבאר|יתבארו|יבואר|נבאר|אבאר)$/;
const SEE_ABOVE = /^ו?ע"ל$/;

/** the tractate of a Talmud/Mishna title (the inverse of the derived names) */
function tractateOfTitle(title: string, coll: Collection): string | null {
  const t = title.replace(/[״]/g, '"');
  if (coll === "bavli") return t;
  if (coll === "mishna") return t.replace(/^משנה /, "");
  if (coll === "yerushalmi") return t.replace(/^תלמוד ירושלמי /, "");
  if (coll === "tosefta") return t.replace(/^תוספתא /, "");
  return null;
}

/** A part of the Tur / Shulchan Aruch at toks[i] ("או"ח", "חו"מ", "אורח חיים"). */
function sectionAt(toks: readonly Tok[], at: number): { part: string; next: number } | null {
  // "והב"י [או"ח סימן ג]": the part may open a bracket after the name
  const i = isOpen(toks[at]) ? at + 1 : at;
  const t = toks[i];
  if (!t || t.kind !== "word") return null;
  // "ב"ח בח"מ סי' רמ"ב": the part may carry a ב; "ב"י ליו"ד סי' רט"ז", "בדרכי משה ליו"ד": or a ל
  const shape = wordShape(t);
  const one = /^[בל]./.test(shape) && Object.values(SA_PARTS).some((n) => n.includes(shape.slice(1))) ? shape.slice(1) : shape;
  const two = toks[i + 1]?.kind === "word" ? `${one} ${wordShape(toks[i + 1]!)}` : "";
  for (const [part, names] of Object.entries(SA_PARTS)) {
    if (two && names.includes(two)) return { part, next: i + 2 };
    if (names.includes(one)) return { part, next: i + 1 };
  }
  return null;
}

/** words a number follows ("סי' שמ"א", "בשנת שמ"א", "דף", "אות"): a name that is also a numeral after one of them is that number */
const NUMBER_WORD_BEFORE = /^[ובלדהמש]{0,2}(?:סי'|סימן|סימנים|ס"ק|סק'|סע'|סעי'|סעיף|דף|ד'|פרק|פ'|פר'|הלכה|הל'|אות|עמוד|עמ'|תשובה|תשו'|שנת|שנה|כלל|שער|רמז|מצוה|מצות|משנה|מאמר|פסקה|אופן|חלק|ח')$/;
const numberWordBefore = (toks: readonly Tok[], i: number): boolean => {
  const prev = before(toks, i, 1);
  return prev?.kind === "word" && NUMBER_WORD_BEFORE.test(wordShape(prev));
};

/** a word for a parasha before a name: "בפרשת בראשית א" is the parasha, not the book */
const PARSHA_BEFORE = /^[ובלד]{0,2}(?:פרשת|פרשה|פרש'|פ'|פר')$/;

/**
 * "בראשית א.", "כמו שכתוב בראשית ב" (at the line's end), "ויקרא רבה ג" (issue #42 C21): ONE bare numeral after the name of a book of the
 * Tanakh or of a midrash rabbah — its chapter (parasha), a whole unit. parseAddress does not take a single bare numeral outside brackets
 * as a place ("שמות ה'", "בראשית ברא"); this reads it only where the words end (punctuation or the line's end), or before any word after
 * a midrash rabbah, whose two-word name is no phrase of prose; never after a word for a parasha, never a numeral that is also a word,
 * never a title that is one ("שמות", "דברים"). With the glued "." parseAddress read as an amud ("בראשית א." — daf א), the period is the
 * sentence's. A loose form: engine.ts scores it "possible" (PENALTY.looseForm).
 */
function singleBareAt(toks: readonly Tok[], i: number, m: AliasMatch, parsed: Address | null): Address | null {
  const ts = m.entry.targets;
  if (!ts.length || m.entry.numeric || opensBefore(toks, i)) return null;
  const tanakh = ts.every((t) => t.collection === "tanakh");
  const rabbah = ts.every((t) => isRabbah(t.book.title));
  if ((!tanakh && !rabbah) || ts.some((t) => COMMON_TITLES.has(t.book.title))) return null;
  const prev = before(toks, i, 1);
  if (prev?.kind === "word" && PARSHA_BEFORE.test(wordShape(prev))) return null;
  const num = numeralOf(toks[m.to]);
  if (!num || num.common || num.form === "digits" || num.n > 150) return null;
  if (parsed) {
    const e = parsed.elems[0]!;
    if (!(parsed.elems.length === 1 && e.amudGlued && e.amud === 1 && !e.explicit && e.to === undefined && parsed.to === m.to + 2 && !parsed.closed)) return null;
  } else {
    const after = toks[m.to + 1];
    const ends = !after || (after.kind === "punct" && ";:)],.".includes(after.text) && !(after.text === "," && numeralOf(toks[m.to + 2])));
    const word = rabbah && after?.kind === "word" && !after.gershayim && !after.geresh && !numeralOf(after);
    if (!ends && !word) return null;
  }
  if (isDate(toks, m.to + 1)) return null;
  return { elems: [{ kind: "?", n: num.n, explicit: false, numeral: num }], from: m.to, to: m.to + 1, bracketed: false, closed: false, evidence: "medium" };
}

/**
 * A part of the Shulchan Aruch named at toks[i] in running text, for the context of the citations after it ("ביורה דעה", "ובחו"מ",
 * "לאו"ח"): one or two words, with up to two prefix letters. Wider than sectionAt (which reads the part that FOLLOWS a name).
 */
function partMentionAt(toks: readonly Tok[], i: number): string | null {
  const t = toks[i];
  if (t?.kind !== "word") return null;
  const shape = wordShape(t);
  const next = toks[i + 1]?.kind === "word" ? wordShape(toks[i + 1]!) : "";
  for (let p = 0; p <= 2 && p < shape.length - 1; p++) {
    if (p && !/^[ובלמהד]$/.test(shape[p - 1]!)) break;
    const one = shape.slice(p);
    for (const [part, names] of Object.entries(SA_PARTS)) if (names.includes(one) || (next && names.includes(`${one} ${next}`))) return part;
  }
  return null;
}

/**
 * "טור או"ח תרסה,", "בית יוסף או"ח תמז לדעת": after a part of the Shulchan Aruch, one bare numeral — the siman (the
 * part is the evidence that a place follows). Not a numeral that is also a word ("באו"ח לא נזכר"), and not before
 * another numeral (parseAddress reads two) or a word in quote marks that may be a number.
 */
function partSiman(toks: readonly Tok[], at: number): Address | null {
  const n = numeralOf(toks[at]);
  if (!n || n.common || n.form === "digits") return null;
  const after = toks[at + 1];
  if (after?.kind === "word" && (numeralOf(after) || after.gershayim)) return null;
  return { elems: [{ kind: "siman", n: n.n, explicit: false, numeral: n }], from: at, to: at + 1, bracketed: false, closed: false, evidence: "medium" };
}

/** A part given after the name: a Shulchan Aruch book must BE that part; another book gets it as its first level. */
function withSection(cands: readonly AliasTarget[], part: string): AliasTarget[] {
  const out: AliasTarget[] = [];
  for (const c of cands) {
    // a book named for one part (שולחן ערוך, יורה דעה; ש"ך על … יורה דעה) must be THAT part
    const named = Object.keys(SA_PARTS).find((p) => c.book.title.includes(p));
    if (named) {
      if (named === part) out.push(c);
    } else out.push({ ...c, section: part });
  }
  return out;
}

const isOpen = (t: Tok | undefined): boolean => t?.kind === "punct" && "([".includes(t.text);

/**
 * A bracket opens right before toks[i] — or before a word for "see" there: "(עיין שבת נה)", "(ועי' ב"ק
 * כג:)" are bracketed citations as much as "(שבת נה)".
 */
const opensBefore = (toks: readonly Tok[], i: number): boolean => isOpen(toks[i - 1]) || (isOpen(toks[i - 2]) && toks[i - 1]?.kind === "word" && SEE_WORDS.has(wordShape(toks[i - 1]!))) || (toks[i - 1]?.kind === "punct" && toks[i - 1]!.text === ";" && insideBracket(toks, i - 1));

/** toks[i] is inside a bracket opened a few tokens before it ("(ויקרא כו; דברים כח)": the second place) */
function insideBracket(toks: readonly Tok[], i: number): boolean {
  for (let j = i - 1; j >= Math.max(0, i - 12); j--) {
    const t = toks[j]!;
    if (t.kind !== "punct") continue;
    if ("([".includes(t.text)) return true;
    if (")]".includes(t.text)) return false;
  }
  return false;
}

/** words for "see" that open a bracketed citation ("(עיין שבת נה)") */
const SEE_WORDS: ReadonlySet<string> = new Set(["עיין", "ועיין", "עי'", "ועי'", "ע'", "וע'", "עיי'", "ועיי'", "ראה", "וראה", "יעויין", "ויעויין", "יעוין", "ויעוין", "עיינן"]);

const isPunct1 = (t: Tok | undefined, chars: string): boolean => t?.kind === "punct" && chars.includes(t.text);

const isWord = (t: Tok | undefined, text: string): boolean => t?.kind === "word" && t.text === text && !t.gershayim && !t.geresh;

/** "בשבת ט"ו בשבט", "ר"ה תש"פ": a date, not a citation */
function isDate(toks: readonly Tok[], i: number): boolean {
  // "בשבת כ"ח יום לשבט": a month within the next three words
  for (let j = i; j < i + 3; j++) {
    const t = toks[j];
    if (!t || t.kind !== "word") return false;
    if (MONTHS.has(t.key) || (t.key.length > 2 && MONTHS.has(t.key.slice(1)))) return true;
  }
  return false;
}

/**
 * The words of a ד"ה at toks[j] ("ד"ה רבי מאיר", "תוד"ה במקום", past a closing bracket or a comma): up to
 * four words, to the first punctuation. Null when there is no ד"ה there.
 */
function diburWordsAt(toks: readonly Tok[], j: number): string[] | null {
  while (toks[j]?.kind === "punct" && ")],[(".includes(toks[j]!.text)) j++;
  if (toks[j]?.kind === "word" && DIBUR_POSITION.has(toks[j]!.text) && !toks[j]!.gershayim) j++;
  const t = toks[j];
  if (!t || t.kind !== "word" || !t.gershayim || !/^ו?ב?(?:ה?תו)?דה$/.test(t.key)) return null;
  const out: string[] = [];
  for (let k = j + 1; k < toks.length && out.length < 4; k++) {
    const w = toks[k]!;
    if (w.kind !== "word") break;
    out.push(w.key);
  }
  return out.length ? out : null;
}

/** plain words that may stand right before "דף" (no ב) in a daf told by the citation before it (contextDaf) */
const CONTEXT_DAF_BEFORE: ReadonlySet<string> = new Set(["שם", "עיין", "ועיין", "לעיל", "לקמן", "ולקמן", "ולעיל", "להלן", "וכן", "וגם", "גם", "ראה", "וראה", "ושם"]);

/** "תוספת": תוספות as some books spell it, only right before a ד"ה (dibur()) */
const TOSEFET: readonly (readonly [string, string])[] = [["תוספת", "תוספות"]];

/** words between a commentator and his ד"ה: "סוף ד"ה" — at the end of that heading's comment, the same line */
const DIBUR_POSITION: ReadonlySet<string> = new Set(["סוף", "בסוף", "ריש", "בריש", "באמצע"]);

/** a ד"ה right at toks[i], past an opening bracket ("התוספת (ד"ה לימא)") */
function isDiburSoon(toks: readonly Tok[], i: number): boolean {
  let j = i;
  while (toks[j]?.kind === "punct" && "([".includes(toks[j]!.text)) j++;
  const t = toks[j];
  return !!t && t.kind === "word" && t.gershayim && /^ו?ב?דה$/.test(t.key);
}

/** "ד"ה" (dibur hamatchil) right after the location */
function isDibur(toks: readonly Tok[], i: number): boolean {
  let j = i;
  if (toks[j]?.kind === "punct" && ")]".includes(toks[j]!.text)) j++;
  if (toks[j]?.kind === "punct" && toks[j]!.text === ",") j++;
  // "לקמן י"ז ע"א תוס' סוף ד"ה מפני"
  if (toks[j]?.kind === "word" && DIBUR_POSITION.has(toks[j]!.text) && !toks[j]!.gershayim) j++;
  const t = toks[j];
  return !!t && t.kind === "word" && t.gershayim && /^ו?ב?דה$/.test(t.key);
}

/** the word right before the citation (skipping one opening bracket) */
function before(toks: readonly Tok[], i: number, back = 1): Tok | undefined {
  const at = beforeIndex(toks, i, back);
  return at < 0 ? undefined : toks[at];
}

/** the index of that word, or -1 */
function beforeIndex(toks: readonly Tok[], i: number, back = 1): number {
  let j = i - 1;
  let seen = 0;
  while (j >= 0) {
    const t = toks[j]!;
    if (t.kind === "punct") {
      if (!"([,".includes(t.text)) return -1;
      j--;
      continue;
    }
    if (++seen === back) return j;
    j--;
  }
  return -1;
}

function qualifierBefore(toks: readonly Tok[], i: number): Collection | undefined {
  for (let back = 1; back <= 2; back++) {
    const q = wordIn(before(toks, i, back), QUALIFIERS);
    if (q) return q;
  }
  return undefined;
}

/** the index of the word commentatorBefore() read, or -1 */
function commentatorBeforeAt(toks: readonly Tok[], i: number): number {
  const t = before(toks, i, 1);
  if (t?.kind === "word" && !t.gershayim && !t.geresh && POSITION_BEFORE.test(t.text)) return beforeIndex(toks, i, 2);
  return beforeIndex(toks, i, 1);
}

/**
 * Where the anchor of a citation moved to a commentator starts (issue #42 C19): at his name, `words` words that END at toks[at],
 * when only words, brackets and commas lie between it and the place at toks[from] (beforeIndex). Before, "תוס' ברכות ב." held the
 * name when the database's name for the book began with it ("תוס' ברכות"), and "רשב"ם בבא בתרא קכא." did not: the name is now
 * always in it. A name not found right there leaves the anchor on the place.
 */
function nameStart(toks: readonly Tok[], from: number, at: number, words: number): number {
  if (at < 0 || at >= from) return from;
  const start = at - (words - 1);
  if (start < 0) return from;
  for (let k = start; k <= at; k++) if (toks[k]!.kind !== "word") return from;
  return start;
}

/** the bracket pairs an anchor keeps balanced */
const CLOSER: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
/** how many tokens past the place an anchor may reach for the bracket the place opened */
const MAX_BRACKET_REACH = 4;
/** the words an anchor may reach over for its bracket's close: "see there", "and there" */
const SEE_THERE: ReadonlySet<string> = new Set(['ע"ש', 'עיי"ש', 'עי"ש', 'וע"ש', 'וש"נ', "ושם", "שם", "וכו'", "וגו'", 'ע"כ', 'עכ"ל']);

/**
 * The anchor's tokens with every bracket in them closed in them (issue #42 C19): "ברכות (יג:" — the place opened a bracket and the
 * citation ends before its close — reaches the close when it is a few tokens on ("ברכות (דף יג: ע"ש)"), and otherwise stops before
 * the bracket ("ברכות"); a close with no open in the span takes its open right before the span, or is left out.
 */
function balancedSpan(toks: readonly Tok[], from: number, to: number): { from: number; to: number } {
  const open: number[] = [];
  let end = to;
  let start = from;
  for (let k = from; k < end; k++) {
    const t = toks[k]!;
    if (t.kind !== "punct") continue;
    if (CLOSER[t.text]) open.push(k);
    else if (Object.values(CLOSER).includes(t.text)) {
      const o = open.at(-1);
      if (o !== undefined && CLOSER[toks[o]!.text] === t.text) open.pop();
      else if (k === start && start > 0 && toks[start - 1]?.kind === "punct" && CLOSER[toks[start - 1]!.text] === t.text) start--;
      else if (k === start) start++;
      else {
        end = k;
        break;
      }
    }
  }
  while (open.length) {
    const o = open.pop()!;
    const want = CLOSER[toks[o]!.text]!;
    let close = -1;
    for (let k = end; k < Math.min(toks.length, end + MAX_BRACKET_REACH); k++) {
      const t = toks[k]!;
      if (t.kind === "punct" && t.text === want) {
        close = k;
        break;
      }
      if (t.kind === "punct" && CLOSER[t.text]) break;
      // only words that say "see there" may lie in the way ("(דף יג: ע"ש)"): "(י"א: ובכורות ג'.)" holds a second citation,
      // which an anchor reaching for the bracket would swallow (and the scan would skip)
      if (t.kind !== "punct" && !SEE_THERE.has(wordShape(t))) break;
    }
    if (close >= 0 && !open.length) end = close + 1;
    else end = o;
  }
  // a span that kept nothing but brackets is the place as read
  if (end <= start || !toks.slice(start, end).some((t) => t.kind !== "punct")) return { from, to };
  return { from: start, to: end };
}

function commentatorBefore(toks: readonly Tok[], i: number): string | undefined {
  const t = before(toks, i, 1);
  // "התוס' בסוף פ"א דביצה", "רש"י ריש פ"ב": a word for where in the chapter between them
  if (t?.kind === "word" && !t.gershayim && !t.geresh && POSITION_BEFORE.test(t.text)) return wordIn(before(toks, i, 2), COMMENTATORS) ?? undefined;
  return wordIn(t, COMMENTATORS) ?? undefined;
}

/**
 * The commentaries on the Rambam by the names books cite them ("המל"מ", "הלח"מ", "הכ"מ", "הראב"ד", "המ"מ"), as
 * the library's "<author> על משנה תורה, …" write the author. "כ"מ" and "מ"מ" are also "וכן משמע", "מכל מקום":
 * only with the article.
 */
const RAMBAM_COMMENTATORS: readonly (readonly [string, string, boolean])[] = [
  ['מל"מ', "משנה למלך", false], ["משנה למלך", "משנה למלך", false],
  ['לח"מ', "לחם משנה", false], ["לחם משנה", "לחם משנה", false],
  ['כ"מ', "כסף משנה", true], ["כסף משנה", "כסף משנה", false],
  ['מ"מ', "מגיד משנה", true], ["מגיד משנה", "מגיד משנה", false], ['ה"ה', "מגיד משנה", false],
  ['ראב"ד', 'השגות הראב"ד', false], ["השגות", 'השגות הראב"ד', false],
  ["אור שמח", "אור שמח", false],
];

/** a book of the Bavli or a commentary on one ("תוספות על סנהדרין"): a daf may follow its name */
const onBavli = (t: AliasTarget): boolean => t.collection === "bavli" || (t.book.title.includes(" על ") && collectionOf(t.book.title.slice(t.book.title.indexOf(" על ") + 4)) === "bavli");

/** a two-word name of a Rambam commentator starting at toks[i] ("בכסף משנה", "ולחם משנה"), with ו/ב/ל/ד */
function rambamCommentatorAt(toks: readonly Tok[], i: number): boolean {
  const a = toks[i];
  const b = toks[i + 1];
  if (a?.kind !== "word" || b?.kind !== "word" || a.gershayim || a.geresh) return false;
  for (const [name] of RAMBAM_COMMENTATORS) {
    const words = name.split(" ");
    if (words.length !== 2 || wordShape(b) !== words[1]) continue;
    for (let p = 0; p <= 2; p++) {
      if (p && !/^[ובלד]$/.test(a.text[p - 1]!)) break;
      if (a.text.slice(p) === words[0]) return true;
    }
  }
  return false;
}

/** a Rambam commentator's name ending right before toks[i] (past ז"ל), with ו/ב/ל/ד and the article */
function rambamCommentatorBefore(toks: readonly Tok[], i: number, loose = false): string | undefined {
  let at = beforeIndex(toks, i, 1);
  if (at >= 0 && HONORIFICS.has(wordShape(toks[at]!))) at = beforeIndex(toks, i, 2);
  if (at < 0) return undefined;
  for (const [name, author, article] of RAMBAM_COMMENTATORS) {
    const words = name.split(" ");
    const first = toks[at - words.length + 1];
    if (!first || first.kind !== "word") continue;
    if (words.length === 2 && (toks[at]?.kind !== "word" || wordShape(toks[at]!) !== words[1])) continue;
    const shape = wordShape(first);
    for (let p = 0; p <= 2; p++) {
      if (p && !/^[ובלד]$/.test(shape[p - 1]!)) break;
      const rest = shape.slice(p);
      // loose: right before a chapter and a topic of the Rambam ("ועיי' כ"מ פ"ה מק"פ") "כ"מ" needs no article
      // ("וכ"מ" is still "וכן משמע")
      if (((!article || (loose && !shape.startsWith("ו"))) && rest === words[0]) || rest === `ה${words[0]}`) return author;
    }
  }
  return undefined;
}

/** "לעיל כ"ג ע"א תוס' ד"ה…": a commentator right after the location, and the token after it */
function commentatorAfter(toks: readonly Tok[], i: number): { who: string; next: number; opened: boolean } | undefined {
  let j = i;
  let opened = false;
  // "ובקדושין דף י"ו ע"ב (תוד"ה והא)": also into a bracket that opens after the place
  while (toks[j]?.kind === "punct" && ")],([".includes(toks[j]!.text)) {
    if ("([".includes(toks[j]!.text)) opened = true;
    j++;
  }
  const who = wordIn(toks[j], COMMENTATORS);
  return who ? { who, next: j + 1, opened } : undefined;
}

const TALMUDIC_COLLECTIONS: ReadonlySet<Collection> = new Set(["bavli", "mishna", "yerushalmi", "tosefta"]);

/** "ריש", "בסוף", "ובתחילת" right before a chapter word: part of the span */
const POSITION_BEFORE = /^ו?ב?(?:ריש|סוף|תחלת|תחילת)$/;

/**
 * The word that opens a unit cited by name: "פרק", "פ'", "פר'", "ר"פ", "ס"פ" (a chapter) and "פרשת"
 * (a parsha), with up to two prefix letters ("בפרק", "ובפ'", "דר"פ", "לפרשת"). Measured on the real
 * library (docs/AUTOMATION_ENGINE.md §6.8): "פ' X" / "פרשה X" / "פרש' X" with a parsha name are nearly
 * always a section of the citing book or of another book arranged by parshiyot ("עיין לקמן פ'
 * ואתחנן הגה י"ד"), not the Torah — so a parsha needs "פרשת". No ה: "הפרשת תרומה" is a noun.
 */
function unitWordAt(toks: readonly Tok[], i: number): { next: number; kinds: UnitKind[] } | null {
  const t = toks[i];
  if (!t || t.kind !== "word") return null;
  for (let p = 0; p <= 2; p++) {
    if (p && !/^[ובדמל]$/.test(t.text[p - 1]!)) break;
    const rest = t.text.slice(p);
    if (!rest) break;
    if (!t.gershayim && !t.geresh) {
      if (rest === "פרק") return { next: i + 1, kinds: ["chapter"] };
      if (rest === "פרשת") return { next: i + 1, kinds: ["parsha"] };
    } else if (t.geresh && !t.gershayim) {
      // "מפ'" is usually "מפרש" (explains): no מ before the abbreviation
      if (p && t.text.slice(0, p).includes("מ")) continue;
      if (rest === "פ" || rest === "פר") return { next: i + 1, kinds: ["chapter"] };
    } else if (t.gershayim && !t.geresh && t.gershayimAt - p === 1 && (rest === "רפ" || rest === "ספ")) return { next: i + 1, kinds: ["chapter"] };
  }
  return null;
}

/** A perek opening a reversed citation: "פ"ג", "בפי"א", "דבפ"ק", "פרק ג'", "בפרק ב'". */
function perekAt(toks: readonly Tok[], i: number): { n: number; next: number; ordinal?: true } | null {
  const t = toks[i];
  // past the line's end: "… כסף משנה" closing a line (forward() looks two words on) threw, and the whole book's step with it
  if (t?.kind !== "word") return null;
  for (let p = 0; p <= 2; p++) {
    if (p && !PREFIX_LETTERS.test(t.text.slice(0, p))) break;
    const text = t.text.slice(p);
    if (t.gershayim && !t.geresh && t.gershayimAt - p >= 1 && text.startsWith("פ") && t.gershayimAt === t.text.length - 1) {
      const rest = text.slice(1);
      const n = rest === "ק" ? 1 : strictValue(rest);
      if (n) return { n, next: i + 1 };
    }
    // "רפ"ב", "ספ"ג" (ריש / סוף פרק): a chapter of at most 30 ("ספ"ר" is not chapter 200)
    if (t.gershayim && !t.geresh && t.gershayimAt - p >= 2 && t.gershayimAt === t.text.length - 1 && /^[רס]פ/.test(text)) {
      const rest = text.slice(2);
      const n = rest === "ק" ? 1 : strictValue(rest);
      if (n && n <= 30) return { n, next: i + 1 };
    }
    // "פרק ג'", and "פ' ז'" / "פר' י"ב" — the abbreviation with a quoted numeral (a bare one is a word)
    const word = !t.gershayim && !t.geresh && text === "פרק";
    const abbrev = t.geresh && !t.gershayim && (text === "פ" || text === "פר");
    if (word || abbrev) {
      const num = toks[i + 1];
      // "בפרק קמא דסנהדרין", "פ' שני דכתובות": an ordinal word (the reversed form needs the book after it)
      const ordinal = num?.kind === "word" && !num.gershayim && !num.geresh && Object.hasOwn(ORDINALS, num.key) ? ORDINALS[num.key] : undefined;
      if (ordinal !== undefined) return { n: ordinal, next: i + 2, ordinal: true };
      if (num?.kind === "word" && (num.gershayim || num.geresh)) {
        const n = num.gershayim ? (num.gershayimAt === num.text.length - 1 ? strictValue(num.text) : null) : strictValue(num.text);
        if (n && (word || n <= 30)) return { n, next: i + 2 };
      }
    }
  }
  return null;
}

/** books of the Tanakh whose usual short name is a numeral (and another book's name in the database) */
const NUMERIC_TANAKH: Readonly<Record<string, string>> = { 'ש"א': "שמואל א", 'ש"ב': "שמואל ב", 'מ"א': "מלכים א", 'מ"ב': "מלכים ב" };

/** ordinal words for a chapter ("פרק קמא", "פ' שלישי") */
const ORDINALS = CHAPTER_ORDINALS;

/** words for "הלכות" between the ד/מ and a Rambam topic ("מה' מכירה", "מהלכו' אישות") */
const HILCHOT = new Set(["ה'", "הל'", "הלכות", "הלכו'", "הלכ'"]);

interface RambamTopic {
  readonly target: AliasTarget;
  /** token index just past the topic */
  readonly to: number;
  /** a word for "הלכות" was written */
  readonly hilchot: boolean;
  /** all the topic's words, its first word alone, or its initials ("מא"ב" — איסורי ביאה) */
  /** "abbrev": the starts of words anywhere in it ("יו"ט"); "word": a later word of it ("לולב") */
  /** "known": a name books write for it, from the knowledge data ("מעשר" — מעשרות, "שביעית", "איסורי מזבח") */
  readonly how: "full" | "first" | "initials" | "abbrev" | "word" | "known";
}

/**
 * A Rambam topic after a chapter ("פ"ט מתרומות", "מה' אישות", "מהל' גזלה", "מא"ב"): the ד/מ is glued to
 * the first word (with an article: "מהמ"א"), maybe a word for "הלכות" first. The topic is read from
 * the library's own titles ("משנה תורה, הלכות X"), compared loosely (named.ts: "גזלה" = "גזילה"):
 * all its words; or its first word, when that is the first word of no other topic and starts no other
 * topic's first word ("מעשר" may be מעשרות); or its initials, when only one topic has them.
 */
function rambamTopicAt(aliases: AliasIndex, toks: readonly Tok[], j: number): RambamTopic | null {
  const t = toks[j];
  if (!t || t.kind !== "word" || !aliases.rambamTopics.length) return null;
  for (const p of [1, 2]) {
    if (!/^(?:[דמ]|[דמ]ה)$/.test(t.text.slice(0, p))) continue;
    const rest = shapeOf(t, p);
    if (HILCHOT.has(rest)) {
      const r = topicAt(aliases, toks, j + 1, 0);
      return r && { ...r, hilchot: true };
    }
    // the article only before initials ("מהמ"א"); "מהלכות" is מ + הלכות, handled above
    if (p === 2 && !t.gershayim) continue;
    const r = topicAt(aliases, toks, j, p);
    if (r) return { ...r, hilchot: false };
  }
  return null;
}

function topicAt(aliases: AliasIndex, toks: readonly Tok[], k: number, strip: number): Omit<RambamTopic, "hilchot"> | null {
  const t = toks[k];
  if (!t || t.kind !== "word" || t.key.length - strip < 2) return null;
  // a name books write for the topic (knowledge.ts), the longest first; one word of it only after the titles' own
  // words of two or more ("מעשר שני" is the title's, before "מעשר" — מעשרות)
  const known = (min: number): Omit<RambamTopic, "hilchot"> | null => {
    if (!aliases.rambamNames.size) return null;
    for (let n = 3; n >= min; n--) {
      const words: string[] = [];
      for (let q = 0; q < n; q++) {
        const x = toks[k + q];
        if (!x || x.kind !== "word") break;
        words.push(q ? wordShape(x) : shapeOf(x, strip));
      }
      const hit = words.length === n ? aliases.rambamNames.get(rambamNameKey(words.join(" "))) : undefined;
      if (hit) return { target: hit, to: k + n, how: "known" };
    }
    return null;
  };
  const long = known(2);
  if (long) return long;
  const topics = aliases.rambamTopicWords;
  if (t.gershayim || t.geresh) {
    // an abbreviation books write for a topic ("קדה"ח", "פסוהמ"ק", "סנהד'"): the knowledge first
    const one = known(1);
    if (one) return one;
  }
  if (t.gershayim) {
    const letters = t.key.slice(strip);
    const hit = topics.filter((x) => x.words.length >= letters.length && [...letters].every((ch, n) => x.words[n]![0] === ch));
    if (hit.length === 1) return { target: hit[0]!.target, to: k + 1, how: "initials" };
    if (hit.length > 1) return null;
    // "יו"ט" (שביתת יום טוב), "מע"ק" (מעשה הקרבנות), "אה"ט" (שאר אבות הטומאות), "ס"ת" (…וספר תורה): the
    // start of each of two or more words in a row, anywhere in the topic, past a ו or an article
    const loose = topics.filter((x) => abbreviates(letters, x.words));
    return loose.length === 1 ? { target: loose[0]!.target, to: k + 1, how: "abbrev" } : null;
  }
  if (t.geresh) return null;
  const key = (n: number): string | null => {
    const x = toks[k + n];
    if (!x || x.kind !== "word" || x.gershayim || x.geresh) return null;
    return looseWord(n ? x.key : x.key.slice(strip));
  };
  // a word of the topic, the article ה written or not ("טומאת המת" — טומאת מת, "איסורי מזבח" — איסורי המזבח)
  const article = (w: string) => (w.length > 3 && w.startsWith("ה") ? w.slice(1) : w);
  const same = (n: number, w: string): boolean => {
    const written = key(n);
    return written !== null && (written === looseWord(w) || looseWord(article(written)) === looseWord(article(w)));
  };
  let best: (typeof topics)[number] | null = null;
  let tie = false;
  for (const x of topics) {
    if (!x.words.every((w, n) => same(n, w))) continue;
    if (best && best.words.length === x.words.length) tie = true;
    else if (!best || x.words.length > best.words.length) {
      best = x;
      tie = false;
    }
  }
  if (best && !tie && best.words.length > 1) return { target: best.target, to: k + best.words.length, how: "full" };
  // "כלי מקדש", "מעשר שני", "עבודת יום": the leading words (two or more) of one topic only
  let lead: (typeof topics)[number] | null = null;
  let leadN = 0;
  let leadTie = false;
  for (const x of topics) {
    let n = 0;
    while (n < x.words.length && same(n, x.words[n]!)) n++;
    if (n < 2) continue;
    if (n > leadN) {
      lead = x;
      leadN = n;
      leadTie = false;
    } else if (n === leadN) leadTie = true;
  }
  if (lead && !leadTie) return { target: lead.target, to: k + leadN, how: "first" };
  const one = known(1);
  if (one) return one;
  if (best && !tie) return { target: best.target, to: k + best.words.length, how: "full" };
  const first = key(0);
  if (!first || first.length < 3) return null;
  const raw = t.key.slice(strip);
  const sameFirst = topics.filter((x) => looseWord(x.words[0]!) === first);
  if (sameFirst.length === 1 && !topics.some((x) => x !== sameFirst[0] && x.words[0]!.startsWith(raw) && x.words[0] !== raw)) return { target: sameFirst[0]!.target, to: k + 1, how: "first" };
  if (sameFirst.length) return null;
  // "מהל' לולב" (שופר וסוכה ולולב), "מה' סוכה": a later word of one topic only, past its ו
  if (raw.length < 4) return null;
  const later = topics.filter((x) => x.words.slice(1).some((w) => looseWord(w.replace(/^ו(?=.{3})/, "")) === first));
  if (later.length !== 1 || topics.some((x) => looseWord(x.words[0]!) === first)) return null;
  return { target: later[0]!.target, to: k + 1, how: "word" };
}

/** the letters are the starts of two or more words in a row of `words` (each start past a ו or an article ה) */
function abbreviates(letters: string, words: readonly string[]): boolean {
  const go = (w: number, at: number, used: number): boolean => {
    if (at === letters.length) return used >= 2;
    if (w >= words.length) return false;
    const word = words[w]!;
    for (const skip of [0, 1]) {
      if (skip && !/^[וה]/.test(word)) continue;
      const body = word.slice(skip);
      for (let n = Math.min(body.length, letters.length - at); n >= 1; n--) if (body.slice(0, n) === letters.slice(at, at + n) && go(w + 1, at + n, used + 1)) return true;
    }
    return false;
  };
  for (let start = 0; start < words.length; start++) if (go(start, 0, 0)) return true;
  return false;
}

/** "מדרש רבה", "ברבות", "במד"ר" (maybe "פרשה"/"פ'" after it) right before a book of the Tanakh: its midrash rabbah */
/** "ילקוט", "בילקוט", "ובילקוט", "ילק"ש", "יל"ש" (the Yalkut Shimoni) */
const YALKUT_WORD = /^[ובד]{0,2}(?:ילקוט|ילק"ש|יל"ש)$/;
const TORAH_BOOKS: ReadonlySet<string> = new Set(["בראשית", "שמות", "ויקרא", "במדבר", "דברים"]);

/** the Midrash Rabbah on a book of the Torah or a scroll (its first level is the parasha) */
const isRabbah = (title: string): boolean => /^(?:בראשית|שמות|ויקרא|במדבר|דברים|שיר השירים|רות|איכה|קוהלת|קהלת|אסתר) רבה$/.test(normTitle(title));

/** the most parshiyot a Midrash Rabbah has (בראשית רבה: 100) — "רפ"ב" is never 282 there */
const RABBAH_MAX = 100;
const PARSHA_MARK = /^ו?ב?(?:פרשה|פרש')$/;

/**
 * A parasha of a Midrash Rabbah as books write it where the generic address fails: "פרשה ז'" (no marker of a chapter),
 * "רפכ"ב" / "ספמ"ז" (the start / end of a parasha — elsewhere "רפ"ב" may be 282, and "ספ"X" is read only up to 30),
 * "סוף פ"ד". Then the rest of the place, if any ("פרשה ב' סימן ג'").
 */
function rabbahParsha(toks: readonly Tok[], at: number): Address | null {
  const open = opensAt(toks, at);
  let j = open ? at + 1 : at;
  const t = toks[j];
  if (!t || t.kind !== "word") return null;
  let n: number | null = null;
  const shape = wordShape(t);
  if (PARSHA_MARK.test(shape)) {
    n = numeralOf(toks[j + 1])?.n ?? null;
    j += 2;
  } else if (/^ו?ב?(?:סוף|ריש)$/.test(t.text) && !t.gershayim && toks[j + 1]?.kind === "word" && /^פ[א-ת]?"[א-ת]$/.test(wordShape(toks[j + 1]!))) {
    n = strictValue(toks[j + 1]!.text.slice(1));
    j += 2;
  } else if (t.gershayim && !t.geresh && /^[רס]?פ./.test(t.text) && t.gershayimAt === t.text.length - 1) {
    // "פי"ו": 16 the plain way, as in "בב"ר פי"ו"
    const rest = t.text.slice(t.text.indexOf("פ") + 1);
    n = strictValue(rest) ?? (rest === "יו" ? 16 : rest === "יה" ? 15 : null);
    // a plain "פ"כ" the generic address reads already; here only what it cannot
    if (t.text[0] === "פ" && strictValue(rest)) return null;
    j += 1;
  }
  if (!n || n > RABBAH_MAX) return null;
  const elems: AddrElem[] = [{ kind: "perek", n, explicit: true, numeral: { n, form: "gershayim", common: false } }];
  let to = j;
  const rest = parseAddress(toks, isPunct1(toks[j], ",") ? j + 1 : j, { after: "perek", enclosed: open });
  if (rest && rest.elems.every((e) => e.kind !== "perek" && e.kind !== "daf")) {
    elems.push(...rest.elems);
    to = rest.to;
  }
  return { elems, from: at, to, bracketed: open, closed: open && closesAt(toks, to), evidence: "strong" };
}

const RABBAH_WORDS: ReadonlySet<string> = new Set(["רבות", "ברבות", "וברבות", 'מד"ר', 'במד"ר', 'ובמד"ר', 'מדר"ר', 'במדר"ר', 'ובמדר"ר']);
const PARSHA_WORDS: ReadonlySet<string> = new Set(["פרשה", "בפרשה", "פ'", "פר'", "פרש'"]);

function rabbahBefore(toks: readonly Tok[], i: number): boolean {
  let at = beforeIndex(toks, i, 1);
  if (at >= 0 && PARSHA_WORDS.has(wordShape(toks[at]!))) at = beforeIndex(toks, at, 1);
  if (at < 0) return false;
  const w = wordShape(toks[at]!);
  // "רבה" alone is also a word ("תהום רבה (בראשית ח:ב)"): only after "מדרש"
  if (w === "רבה") return toks[at - 1]?.kind === "word" && /^ו?ב?מדרש$/.test(toks[at - 1]!.text);
  return RABBAH_WORDS.has(w);
}

/** words that count, right before a title that is also an everyday word ("שני דברים", "כמה שבועות") */
const QUANTIFIERS: ReadonlySet<string> = new Set(["שני", "שתי", "שלשה", "שלושה", "שלש", "שלוש", "ארבעה", "ארבע", "חמשה", "חמישה", "ששה", "שבעה", "שמונה", "תשעה", "עשרה", "כמה", "הרבה", "מספר", "ובשני", "בשני", "לשני", "בכמה", "וכמה", "באלו", "אלו", "לכמה"]);

function quantifierBefore(toks: readonly Tok[], i: number): boolean {
  const at = beforeIndex(toks, i, 1);
  const t = at >= 0 && at === i - 1 ? toks[at] : undefined;
  // words only: a number before the title is most often the last citation's place ("בסנהדרין דף פ' ובזבחים")
  return !!t && t.kind === "word" && QUANTIFIERS.has(t.text);
}

/** what numbers count rather than locate: "ח' ימים", "מ"ד שנים" */
const COUNTED: ReadonlySet<string> = new Set(["ימים", "יום", "יומין", "שנים", "שנה", "שנין", "שעות", "חדשים", "חודשים", "פעמים", "אמות", "דורות", "אלף", "אלפים", "מאות", "רבוא", "זוז", "זוזים", "מנה", "סלעים"]);

const countedAt = (toks: readonly Tok[], i: number): boolean => toks[i]?.kind === "word" && COUNTED.has(toks[i]!.text);
/**
 * A word at toks[i] that may be what a number counts ("סעיפים", "אחוז", "גרם"): no quote marks (not "ד"ה", "ע"א"), not a word with
 * the conjunction ו ("ושם", "ועוד": the sentence goes on after a citation), not a place word or a function word ("שם", "כי", "על").
 */
const plainWordAt = (toks: readonly Tok[], i: number): boolean => {
  const t = toks[i];
  return t?.kind === "word" && !t.gershayim && !t.geresh && !t.text.startsWith("ו") && !/^(?:שם|עמוד|דף|סעיף|הלכה|פסוק|משנה|כי|אשר|של|על|אל|עם|הוא|היא|הם|כמו|גם|אבל|אך|רק|כן|לא|ע|עי|עיין|ראה)$/.test(t.text);
};

/** a part's name alone ("או"ח", "חושן משפט") */
const isSaPartAlone = (name: string): boolean => Object.values(SA_PARTS).some((names) => names.includes(normTitle(name)));

/** "בת' באר יצחק", "ת' מהר"ם": the notes' short word for responsa (not a name of a book by itself, so it is not in RESPONSA_WORD) */
const RESPONSA_SHORT = /^[ובלד]{0,2}ת'$/;

/** a word for responsa up to four words before toks[i] ("ובשו"ת חת"ס או"ח", "בשו"ת חתם סופר חלק או"ח", "ע' בת' באר יצחק או"ח") */
function responsaWordBefore(toks: readonly Tok[], i: number): boolean {
  for (let back = 1; back <= 4; back++) {
    const t = before(toks, i, back);
    if (!t) return false;
    if (t.kind === "word" && (RESPONSA_WORD.test(wordShape(t)) || RESPONSA_SHORT.test(wordShape(t)))) return true;
  }
  return false;
}

/** A book that is a glossary of one commentator's words, told by words in its title. */
interface CommentatorGlossary {
  /** words of the glossary's title */
  readonly words: string;
  /** the commentator whose words it explains, as the library's commentaries name their author */
  readonly commentator: string;
  /** the collections he wrote on: a citation of one of them is where he wrote the word */
  readonly on: readonly Collection[];
  /**
   * the place itself is linked too, beside the commentator's words on it: an entry explains a word of the
   * commentary AND the word of the verse or the daf it is on
   */
  readonly alsoBase: boolean;
}

/**
 * Glossaries of one commentator's words (data, from the library's titles): their citations of the Talmud and
 * the Tanakh are where HE wrote the word — "(חולין פד:)" in "אוצר לעזי רש"י" is Rashi on Chullin 84b
 * (LIBRARY_BENCHMARK §6.4: 6 of 30 REFERENCE misses). The database links each entry of אוצר לעזי רש"י to
 * Rashi's line AND to the verse or the daf (3,790 of its 3,797 entries linked to Rashi, in Sefaria's
 * REFERENCE/OTHER layers, plus LINKER), so the place is linked too (the owner's decision, 2026-11-16).
 */
const COMMENTATOR_GLOSSARIES: readonly CommentatorGlossary[] = [{ words: 'לעזי רש"י', commentator: 'רש"י', on: ["bavli", "tanakh"], alsoBase: true }];

function glossaryOf(title: string): CommentatorGlossary | null {
  const t = normTitle(title);
  if (/ על /.test(t)) return null;
  return COMMENTATOR_GLOSSARIES.find((g) => t.includes(g.words)) ?? null;
}

/**
 * The location of "שם <new>" given the last citation's: explicit kinds replace from the same kind
 * on ("שם פסוק ד" keeps the chapter); bare numbers replace the deepest levels ("שם ד", "שם ג, ד"); a
 * new daf replaces everything.
 */
export function mergeIbid(prev: readonly AddrElem[], next: readonly AddrElem[]): AddrElem[] | null {
  if (!prev.length) return null;
  const first = next[0]!;
  const isDaf = (e: AddrElem) => e.kind === "daf" || e.amud !== undefined || e.maybeAmud !== undefined;
  // "(שם י:)" after a verse is not that verse's book: a daf follows only a daf
  if (isDaf(first) !== isDaf(prev[0]!)) return null;
  if (isDaf(first)) return [...next];
  if (first.kind !== "?") {
    const at = prev.findIndex((e) => e.kind === first.kind);
    if (at >= 0) return [...prev.slice(0, at), ...next];
    const second: readonly Kind[] = ["pasuk", "seif", "sk", "halacha", "mishna"];
    if (second.includes(first.kind)) return [...prev.slice(0, 1), ...next];
    return [...next];
  }
  if (next.length > prev.length) return null;
  return [...prev.slice(0, prev.length - next.length), ...next];
}
