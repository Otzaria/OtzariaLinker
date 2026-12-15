import { describe, expect, it } from "vitest";
import type { BookOrigin } from "../../../../src/core/links/model";
import { toGematria } from "../../../../src/core/text/gematria";
import { headingLevel } from "../../../../src/core/text/html";
import { runPatternEngine, type PatternOptions } from "../../../../src/linking/automatic/pattern";
import type { EngineBook, EngineResult } from "../../../../src/linking/automatic/types";

/*
 * "Certain" needs evidence (V4 beta.1 QA, docs/validation/V4_BETA1_QA.md §3.4, §9.2). Found on the real database: in ביאור הלכה (a
 * commentary on שולחן ערוך אורח חיים) a bare "סימן ג'" / "בסימן תקנ"א" was read as a reference to the target and called certain even
 * when it cites another book ("בספר שדי חמד סימן ג'", "בשו"ת רוח חיים סימן תקנ"א", "בספר מטה אפרים סימן תרי"ח"): the guard of books.ts only
 * knows the books of its list. Hand-read on the real pair: references to the source line's OWN סימן, and to another one after "לעיל" /
 * "לקמן" in the right direction, were right (≈ 28 of 28 read); the other references to another סימן were wrong about one time in eight.
 */
const book = (title: string, key: string, texts: readonly string[], origin: BookOrigin = "personal"): EngineBook => ({
  book: { key, title, origin },
  lines: texts.map((text, index) => ({ index, text, heading: headingLevel(text) })),
});
const run = (src: readonly string[], tgt: readonly string[], opts: PatternOptions, title = "שולחן ערוך, אורח חיים") => runPatternEngine(book("ביאור הלכה", "s", src), book(title, "t", tgt), opts);
const conf = (res: EngineResult) => res.suggestions.map((s) => s.confidence);
const codes = (xs: readonly { code: string }[]) => xs.map((x) => x.code);

describe("a reference to another place than the source line's own", () => {
  const sa = ["<h1>שולחן ערוך</h1>", "<h2>סימן א</h2>", "(א) יתגבר", "<h2>סימן ב</h2>", "(א) לא ילבש", "<h2>סימן ג</h2>", "(א) הנהגת", "<h2>סימן ד</h2>", "(א) נטילה"];
  const own = (line: string) => ["<h2>סימן ב</h2>", line];

  it("another book's סימן, named by a book the guard does not know, is not certain", () => {
    const res = run(own("ועיין בספר מטה אפרים סימן ג"), sa, { preset: "siman-seif" });
    expect(res.suggestions).toHaveLength(1);
    expect(conf(res)).toEqual(["possible"]);
    expect(codes(res.suggestions[0]!.warnings)).toContain("pattern/foreign-place");
    expect(res.suggestions[0]!.rules).toContain("pattern.foreign-place");
  });

  it("the line's own סימן stays certain: its text names the place it is under", () => {
    expect(conf(run(own("ועיין בסימן ב סעיף א"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
  });

  it("\"לעיל\" before a smaller סימן, and \"לקמן\" before a larger one, point back into the same work: certain", () => {
    expect(conf(run(own("ועיין לעיל בסימן א"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
    expect(conf(run(own("וכדלקמן בסימן ד"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
    expect(conf(run(own("כמבואר לעיל בסוף סימן א"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
  });

  it("a direction that contradicts the numbers (\"לעיל\" before a LARGER סימן) is not evidence", () => {
    const res = run(own("וכתב הב\"ח וע\"ל סוף סימן ד"), sa, { preset: "siman-seif" });
    expect(conf(res)).toEqual(["possible"]);
    expect(codes(res.suggestions[0]!.warnings)).toContain("pattern/foreign-place");
  });

  it("the target's own name right before the reference is evidence", () => {
    expect(conf(run(own("וכן פסק בשו\"ע סימן ג"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
  });

  it("the target's title written out, a few words before, is evidence; the nearest listed book decides (a שו\"ת after מ\"א is not the target's)", () => {
    const ma = ["<h1>מגן אברהם</h1>", "<h2>סימן א</h2>", "(א) א", "<h2>סימן ב</h2>", "(א) ב", "<h2>סימן ג</h2>", "(א) ג"];
    const at = (line: string) => conf(run(own(line), ma, { preset: "siman-seif" }, "מגן אברהם"));
    expect(at("כמ\"ש המגן אברהם לטעמיה אזיל שכתב בסימן ג")).toEqual(["certain"]);
    expect(at("כמ\"ש מ\"א ועיין בשו\"ת הרמ\"ץ סימן ג")).toEqual(["possible"]);
  });

  it("a reference that names its level only (\"סעיף א\") takes the source's סימן and is not a foreign place", () => {
    expect(conf(run(own("ועיין סעיף א"), sa, { preset: "siman-seif" }))).toEqual(["certain"]);
  });

  it("a source without headings has no own place to compare: unchanged", () => {
    expect(conf(run(["ועיין בספר מטה אפרים סימן ג"], sa, { preset: "siman-seif" }))).toEqual(["certain"]);
  });

  it("the same reference is the same suggestion (id, target) with the lower confidence only", () => {
    const res = run(own("ועיין בספר מטה אפרים סימן ג"), sa, { preset: "siman-seif" });
    const s = res.suggestions[0]!;
    expect(s.target.line).toBe(6);
    expect(s.score).toBeLessThan(0.85);
    expect(s.alternatives).toEqual([]);
  });
});

describe("the source line's own place by the database's reference (heRef) disagrees with its headings", () => {
  // מחצית השקל → מגן אברהם on the real database: "(ס"ק יד)" is under "סימן תקז" by the headings of the text, but the database's own
  // reference of the line is "תקטו, יד": the siman was taken from the heading, and the link went to another place
  const SIMANIM = 10;
  const ma = ["<h1>מגן אברהם</h1>", ...Array.from({ length: SIMANIM }, (_, i) => [`<h2>סימן ${toGematria(i + 1)}</h2>`, "(א) א", "(ב) ב", "(ג) ג"]).flat()];
  // every siman of the source has its heading and one comment; the last comment's heading is missing (it stands under the previous one)
  const lines: { text: string; heRef: string | null }[] = [{ text: "<h1>מחצית השקל</h1>", heRef: null }];
  for (let i = 1; i <= SIMANIM; i++) {
    lines.push({ text: `<h2>סימן ${toGematria(i)}</h2>`, heRef: null });
    lines.push({ text: '<b>ס"ק ג</b> וכו\'', heRef: `מחצית השקל,  ${toGematria(i)}, ג, א` });
  }
  lines.push({ text: '<b>ס"ק ג</b> עוד', heRef: `מחצית השקל,  ${toGematria(SIMANIM + 1)}, ג, א` });
  const src: EngineBook = { book: { key: "s", title: "מחצית השקל", origin: "personal" }, lines: lines.map((l, index) => ({ index, text: l.text, heading: headingLevel(l.text), heRef: l.heRef })) };
  const target = book("מגן אברהם", "t", ma);

  it("a place taken from the headings against the database's reference is not certain", () => {
    const res = runPatternEngine(src, target, { preset: "siman-seif-sk" });
    const byLine = new Map(res.suggestions.map((s) => [s.source.line, s]));
    // the lines that agree (heRef = the heading) keep "certain"
    for (let i = 1; i <= SIMANIM; i++) expect(byLine.get(i * 2)!.confidence).toBe("certain");
    const odd = byLine.get(SIMANIM * 2 + 1)!;
    expect(odd.confidence).toBe("possible");
    expect(codes(odd.warnings)).toContain("pattern/context-heref");
    expect(odd.rules).toContain("pattern.context");
  });

  it("when the references of the book mostly disagree with its headings (another scheme), the check is not used", () => {
    // the database's first level is the volume here, not the siman: every line "disagrees", so nothing is capped
    const volumes: EngineBook = { ...src, lines: src.lines.map((l) => (l.heRef ? { ...l, heRef: "מחצית השקל,  א, ג, א" } : l)) };
    const res = runPatternEngine(volumes, target, { preset: "siman-seif-sk" });
    expect(conf(res).every((c) => c === "certain")).toBe(true);
  });
});

describe("an everyday-word numeral after \"ה\" / \"ל\" + a kind word is a sentence, not a place", () => {
  const sa = ["<h2>סימן לא</h2>", "(א) א", "<h2>סימן מה</h2>", "(א) ב"];

  it("\"לסימן לא\" and \"הסימן מה\" (as a sign / the siman: what) are only possible", () => {
    const res = run(["כך לסימן לא מהני", "ועיין בסוף הסימן מה שנכתוב"], sa, { preset: "siman" });
    expect(conf(res)).toEqual(["possible", "possible"]);
    expect(codes(res.suggestions[0]!.warnings)).toContain("pattern/prefixed-kind-word");
  });

  it("\"בסימן לא\" is the place, high as before (the numeral is also a word); with a geresh, certain", () => {
    expect(conf(run(["ועיין בסימן לא"], sa, { preset: "siman" }))).toEqual(["high"]);
    expect(conf(run(["ועיין בסימן ל\"א"], sa, { preset: "siman" }))).toEqual(["certain"]);
  });
});
