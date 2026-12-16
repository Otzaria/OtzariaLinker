import { describe, expect, it } from "vitest";
import { toGematria } from "../../../../src/core/text/gematria";
import { headingLevel } from "../../../../src/core/text/html";
import { visibleMap } from "../../../../src/core/text/visible-map";
import { readReferences, runPatternEngine } from "../../../../src/linking/automatic/pattern";
import type { EngineBook } from "../../../../src/linking/automatic/types";

/*
 * Precision re-sample (docs/validation/V4_PRECISION_RESAMPLE.md): in the Sefaria text of the Kesef Mishneh the gershayim of a numeral is
 * typed as two apostrophes ("בפרק י''ז", "ובפ' כ''ד"). The numeral token stopped at the first one, so "י''ז" was read as "י'" (10) and
 * "כ''ד" as "כ'" (20): a "certain" link to the wrong chapter. The same token read whole is 17 and 24; "כב''ה" ("Beit Hillel") is not
 * a numeral at all and must read nothing rather than "כב'" (22).
 */
describe("a numeral whose gershayim are two apostrophes", () => {
  it("is read whole after a chapter word", () => {
    expect(readReferences("שכתב בפרק י''ז שני כתלים", "general")).toEqual(["פרק יז"]);
    expect(readReferences("ובריש פרק כ''ג כתב", "general")).toEqual(["פרק כג"]);
  });

  it("is read whole after the abbreviation פ'", () => {
    expect(readReferences("ובפ' כ''ד גבי משמר פירותיו", "perek-halacha")).toEqual(["פרק כד"]);
  });

  it("a word spelled like it (כב''ה = Beit Hillel) is not read as a number", () => {
    expect(readReferences("דהלכה כב''ה דקאמר", "general")).toEqual([]);
  });

  it("the ordinary spellings still read as before", () => {
    expect(readReferences('בפרק י"ז שני', "general")).toEqual(["פרק יז"]);
    expect(readReferences("בפרק י' שני", "general")).toEqual(["פרק י"]);
  });
});

describe("the engine, end to end", () => {
  const book = (title: string, key: string, texts: readonly string[]): EngineBook => ({
    book: { key, title, origin: "otzaria" },
    lines: texts.map((text, index) => ({ index, text, heading: headingLevel(text) })),
  });
  const base = ["<h1>הלכות שבת</h1>", ...Array.from({ length: 24 }, (_, i) => [`<h2>פרק ${toGematria(i + 1)}</h2>`, `(א) הלכה בפרק ${i + 1}`]).flat()];

  it("a link to chapter 17 or 24, not to chapter 10 or 20, with an anchor that covers both apostrophes", () => {
    for (const [cite, chapter] of [["בפרק י''ז", 17], ["ובפ' כ''ד", 24]] as const) {
      const line = `כתב ${cite} שני כתלים`;
      const res = runPatternEngine(book("כסף משנה", "s", ["<h1>כסף משנה</h1>", line]), book("משנה תורה, הלכות שבת", "t", base), { preset: "perek-halacha" });
      expect(res.suggestions).toHaveLength(1);
      const s = res.suggestions[0]!;
      expect(base[s.target.line]).toBe(`(א) הלכה בפרק ${chapter}`);
      const at = line.indexOf(cite);
      expect(s.anchor!.rawEnd).toBe(at + cite.length);
      expect(line.slice(s.anchor!.rawStart, s.anchor!.rawEnd)).toMatch(/''/);
    }
  });

  it("\"כב''ה\" is no reference at all", () => {
    const res = runPatternEngine(book("כסף משנה", "s", ["<h1>כסף משנה</h1>", "וכתב הרי''ף דהלכה כב''ה דקאמר"]), book("משנה תורה, הלכות שבת", "t", base), { preset: "perek-halacha" });
    expect(res.suggestions).toHaveLength(0);
  });
});

describe("visibleMap with doubleApostropheIsGershayim", () => {
  it("one character for the pair, spanning both apostrophes; a lone or non-Hebrew pair is left alone", () => {
    const html = "<b>י''ז</b> a''b ''x י'ז";
    const off = visibleMap(html);
    expect(off.text).toBe("י''ז a''b ''x י'ז");
    const on = visibleMap(html, { doubleApostropheIsGershayim: true });
    expect(on.text).toBe('י"ז a\'\'b \'\'x י\'ז');
    expect(on.starts.length).toBe(on.text.length);
    expect(html.slice(on.starts[1]!, on.ends[1]!)).toBe("''");
  });
});
