import { describe, expect, it } from "vitest";
import { CONNECTION_TYPES, INLINE_LINKER_ACK_LABEL, INLINE_LINKER_SUPPORT, inlineLinkerExportNotice, inlineLinkerVersionNote, isInlineLinkerType } from "../../../src/core/links/connection-type";
import { ENGINE_OPTION_SPECS } from "../../../src/linking/automatic/option-specs";
import type { BookRef, Link } from "../../../src/core/links/model";
import { storedForm } from "../../../src/core/links/stored-form";
import { recordToLink } from "../../../src/formats/links-json/convert";
import { personalLinkRows } from "../../../src/formats/personal-csv";
import { inlineLinkerWritten, planExport } from "../../../src/formats/links-json/export";
import { parseLinksJson } from "../../../src/formats/links-json/parse";
import { validateExport, validateLink, type LineFacts, type ValidationContext } from "../../../src/core/links/validate";
import { qaAction } from "../../../src/linking/qa";

/*
 * #23, the export half. Otzaria's personal import (docs/personal_databases.md in Otzaria/otzaria, dev, commit
 * 6f71470e, issue #4308) knows a connection type the library generator does not: INLINE_LINKER, Hebrew label
 * "ציטוט בטקסט" — a citation that is clickable inside the text. It needs `start` and `end` (> start) on ONE
 * source line. The generator reads an unknown type as OTHER, and the library's `linker` records are skipped,
 * so it is valid for PRIVATE use only (LINK_FORMATS §1.12). The gate is in validateLink, which the export plan
 * and the quality check share (AGENTS §3, last row): the library purpose — the default — rejects it.
 */
const book = (title: string, extra: Partial<BookRef> = {}): BookRef => ({ key: `k:${title}`, title, origin: "otzaria", isBaseBook: false, ...extra });
const MINE = book("ספר שלי");
const BERACHOT = book("ברכות", { origin: "sefaria", isBaseBook: true });
const ctx: ValidationContext = { lineCount: () => 10, line: (): LineFacts => ({ exists: true, heading: null, anchorLength: 100 }) };
const link = (over: Partial<Link> = {}): Link => ({
  id: "x", status: "new", provenance: "user",
  source: { book: MINE, line: 1 }, target: { book: BERACHOT, line: 2 },
  declaredType: "INLINE_LINKER", heRef2: "ברכות ב.", ref2: "Berakhot 2a:1", anchor: { rawStart: 40, rawEnd: 52 },
  ...over,
});
const errors = (l: Link, purpose?: "submission" | "private") => validateLink(l, { ...ctx, ...(purpose && { purpose }) }).filter((p) => p.severity === "error").map((p) => p.code);

describe("INLINE_LINKER is an app-only type", () => {
  it("is not in the generator's enum: CONNECTION_TYPES (its order is the database's ids) is untouched", () => {
    expect(CONNECTION_TYPES).toHaveLength(24);
    expect((CONNECTION_TYPES as readonly string[]).includes("INLINE_LINKER")).toBe(false);
    expect(CONNECTION_TYPES.at(-1)).toBe("FOOTNOTES");
  });

  it("is recognised as the app spells it: INLINE_LINKER in any case, or the Hebrew label", () => {
    for (const raw of ["INLINE_LINKER", "inline_linker", " Inline Linker ", "ציטוט בטקסט"]) expect(isInlineLinkerType(raw), raw).toBe(true);
    for (const raw of ["linker", "commentary", "", "inline", "ציטוט"]) expect(isInlineLinkerType(raw), raw).toBe(false);
  });

  it("the generator still stores it as OTHER (the library knows nothing of it)", () => {
    expect(storedForm(link())).toMatchObject({ declared: "OTHER", knownType: false, stored: "OTHER" });
  });
});

describe("the library purpose rejects it", () => {
  it("by default (no purpose) and for an explicit submission: an error, with the way out", () => {
    for (const purpose of [undefined, "submission"] as const) {
      expect(errors(link(), purpose), String(purpose)).toContain("export/inline-linker-private-only");
    }
    const p = validateLink(link(), ctx).find((x) => x.code === "export/inline-linker-private-only")!;
    expect(p.message).toContain("שימוש פרטי");
    expect(p.message).toContain("אוצריא"); // says who does not know it
  });

  it("the Hebrew label is held to the same rule", () => {
    expect(errors(link({ declaredType: "ציטוט בטקסט" }), "submission")).toContain("export/inline-linker-private-only");
  });

  it("validateExport, which the export and the quality check share, holds the file back", () => {
    const res = validateExport([link()], ctx);
    expect(res.get("x")!.some((p) => p.code === "export/inline-linker-private-only" && p.severity === "error")).toBe(true);
    expect(validateExport([link()], { ...ctx, purpose: "submission" }).get("x")!.map((p) => p.code)).toContain("export/inline-linker-private-only");
  });

  it("the quality check offers 'for private use' as the remedy, only while the purpose is the library", () => {
    const p = validateLink(link(), ctx).find((x) => x.code === "export/inline-linker-private-only")!;
    expect(qaAction(p, "submission")).toBe("private");
    expect(qaAction(p, "private")).toBeNull();
  });

  it("an imported untouched record is not made to look fine: only the private purpose lifts it", () => {
    expect(errors(link({ provenance: "file", status: "existing" }), "submission")).toContain("export/inline-linker-private-only");
  });
});

describe("the private purpose accepts it, with the app's own rules", () => {
  it("a citation of a Sefaria book with an anchor over several words is valid for private use", () => {
    expect(errors(link(), "private")).toEqual([]);
    // the library's Sefaria rules about anchors do not apply: the offsets are in the user's own source line
    const codes = validateLink(link(), { ...ctx, purpose: "private" }).map((p) => p.code);
    for (const c of ["export/unknown-type", "sefaria/anchor-range", "sefaria/anchor-into-sefaria", "sefaria/pending-anchor-hash", "export/inline-linker-private-only"]) expect(codes).not.toContain(c);
  });

  it("needs start and an end after it (the app: 'ציטוט בטקסט דורש start ו-end גדול ממנו')", () => {
    expect(errors(link({ anchor: undefined }), "private")).toContain("export/inline-linker-anchor");
    expect(errors(link({ anchor: { rawStart: 40 } }), "private")).toContain("export/inline-linker-anchor");
    expect(errors(link({ anchor: { rawStart: 40, rawEnd: 40 } }), "private")).toContain("export/inline-linker-anchor");
    expect(errors(link({ anchor: { rawStart: 40, rawEnd: 39 } }), "private")).toContain("export/inline-linker-anchor");
  });

  it("the citation comes from ONE source line ('מקור הציטוט בטקסט חייב להיות בשורה אחת')", () => {
    expect(errors(link({ source: { book: MINE, line: 1, end: 3 } }), "private")).toContain("export/inline-linker-source-range");
    expect(errors(link({ source: { book: MINE, line: 1, end: 1 } }), "private")).toEqual([]);
  });

  it("the gate is the declared type only: the same link as an ordinary reference keeps every library rule", () => {
    const ref = link({ declaredType: "reference" });
    expect(errors(ref, "submission")).toContain("sefaria/anchor-range");
    expect(errors(ref, "private")).toContain("sefaria/anchor-range"); // an anchor on a Sefaria side stays an error in every purpose
  });
});

/*
 * The record of the app's documentation, verbatim (Otzaria/otzaria docs/personal_databases.md @ dev, "ציטוט בגוף
 * הטקסט בקובץ <ספר>_links.json", commit 6f71470e). It imports, keeps its type string and its start/end, is written
 * back unchanged for private use, and the library purpose holds it back.
 */
describe("the documented record, through the file format and the export plan", () => {
  const DOC = JSON.stringify([{ line_index_1: 12, start: 40, end: 52, path_2: "ברכות.txt", line_index_2: 87, heRef_2: "ברכות ב.", "Conection Type": "INLINE_LINKER" }], null, 2);
  const mine = book("ספר שלי");
  const imported = () => parseLinksJson(DOC).records.map((r, i) => recordToLink(r, i, mine, () => BERACHOT, `f${i}`).link);

  it("parses with its type string and anchor", () => {
    const [l] = imported();
    expect(l).toMatchObject({ declaredType: "INLINE_LINKER", source: { line: 11 }, target: { line: 86 }, anchor: { rawStart: 40, rawEnd: 52 } });
  });

  it("an untouched private re-export is byte-identical; the library export of the same file holds it, and writes nothing for it", () => {
    const ok = planExport(imported(), { ...ctx, purpose: "private", lineCount: () => 1000 });
    expect(ok.files.map((f) => f.text)).toEqual([DOC]);
    const lib = planExport(imported(), { ...ctx, lineCount: () => 1000 });
    expect(lib.heldBack.flatMap((h) => h.problems.map((p) => p.code))).toContain("export/inline-linker-private-only");
    // an untouched imported record is normally written as it was; this error is about the whole file, so it holds it
    expect(lib.files).toEqual([]);
  });

  it("a NEW inline citation is written for private use, held back for the library", () => {
    const fresh = link({ provenance: "user", status: "new", heRef2: "ברכות ב." });
    const priv = planExport([fresh], { ...ctx, purpose: "private", lineCount: () => 1000 });
    expect(priv.heldBack).toEqual([]);
    expect(JSON.parse(priv.files[0]!.text)).toEqual([expect.objectContaining({ "Conection Type": "INLINE_LINKER", start: 40, end: 52, line_index_1: 2, ref_2: "Berakhot 2a:1" })]);
    const lib = planExport([fresh], { ...ctx, lineCount: () => 1000 });
    expect(lib.files).toEqual([]);
    expect(lib.heldBack[0]!.problems.map((p) => p.code)).toContain("export/inline-linker-private-only");
  });
});

/*
 * QA: the library gate must be as wide as the app's own reading of the type. Otzaria's LinkTypes.normalize
 * (lib/models/link_types.dart, dev) trims, upper-cases and turns every run of whitespace or '-' into '_', so
 * "inline-linker", "INLINE-LINKER", a tab or a non-breaking space all mean INLINE_LINKER there. Any spelling that
 * means it is held for the library; for private use only the two documented spellings are written (the rest is an
 * unknown type, which the app's import may reject as a whole).
 */
describe("every spelling of INLINE_LINKER is held for the library", () => {
  const NBSP = String.fromCharCode(0xa0);
  const SPELLINGS = ["inline-linker", "INLINE-LINKER", "Inline Linker", "inline\tlinker", `inline${NBSP}linker`, " inline  linker ", "inline--linker", "InlineLinker", "ציטוט  בטקסט", `ציטוט${NBSP}בטקסט`, "ציטוט\tבטקסט"];
  for (const raw of SPELLINGS) {
    it(JSON.stringify(raw), () => {
      expect(isInlineLinkerType(raw)).toBe(true);
      expect(errors(link({ declaredType: raw }), "submission")).toContain("export/inline-linker-private-only");
      expect(errors(link({ declaredType: raw }))).toContain("export/inline-linker-private-only");
      // private use: written only in the documented spellings; any other is an unknown type (an error for private use)
      expect(errors(link({ declaredType: raw }), "private")).toContain("export/unknown-type");
    });
  }
  it("a type that only contains the words is not one", () => {
    for (const raw of ["inline", "linker", "inline linker x", "not inline linker", "ציטוט"]) expect(isInlineLinkerType(raw), raw).toBe(false);
  });
});

describe("duplicates in a private export (QA)", () => {
  const priv = { ...ctx, purpose: "private" as const };
  const dupes = (links: Link[]) => links.map((l) => validateExport(links, priv).get(l.id)!.some((p) => p.code === "export/duplicate"));
  it("two inline citations of the same two lines with different anchors are two records, not a duplicate", () => {
    const a = link({ id: "a", anchor: { rawStart: 10, rawEnd: 20 } });
    const b = link({ id: "b", anchor: { rawStart: 40, rawEnd: 52 } });
    expect(dupes([a, b])).toEqual([false, false]);
  });
  it("the same citation twice (same anchor) is a duplicate", () => {
    expect(dupes([link({ id: "a" }), link({ id: "b" })])).toEqual([false, true]);
  });
  it("an inline citation and a type 'other' on the same lines are different records", () => {
    expect(dupes([link({ id: "a" }), link({ id: "b", declaredType: "other", anchor: undefined, ref2: undefined })])).toEqual([false, false]);
  });
});

/*
 * Fix round before merge (task 3): INLINE_LINKER depends on the Otzaria VERSION. Measured on 2026-11-22 with `gh api`:
 * commit 6f71470e (2026-11-20) is in `dev` and in no published release; the newest release, 0.9.98.3+809 (2026-11-02), is
 * 2,582 commits behind it and its personal-import code has no INLINE_LINKER. The tool says so and promises nothing.
 */
describe("INLINE_LINKER depends on the Otzaria version (no promise for every version)", () => {
  const priv = (l: Link) => validateLink(l, { ...ctx, purpose: "private" });

  it("the support record says it is in no published release yet, and which release was checked", () => {
    expect(INLINE_LINKER_SUPPORT.supportedFrom).toBeNull();
    // dev's history was rewritten after 2026-11-26: the same change is now 38698a8e on dev (6f71470e is no ancestor of dev any more)
    expect(INLINE_LINKER_SUPPORT.commit).toBe("38698a8e");
    expect(INLINE_LINKER_SUPPORT.latestStable).toBe("0.9.98.3+809");
  });

  it("the note says it depends on the version, is only in dev for now, names the newest release that lacks it, and promises nothing", () => {
    const note = inlineLinkerVersionNote();
    expect(note).toMatch(/תלוי בגרסת אוצריא/);
    expect(note).toContain("dev");
    expect(note).toContain("0.9.98.3+809");
    expect(note).toContain("2026-12-15"); // when it was checked (measured again with the public releases API and the code of dev)
    expect(note).toMatch(/עדיין לא בגרסה שפורסמה/);
    expect(note).not.toMatch(/בכל הגרסאות|כל גרסה|נתמך בכל/);
  });

  it("a private export of an INLINE_LINKER link is written, with a warning that carries the note; it is no error", () => {
    const got = priv(link());
    expect(got.filter((p) => p.severity === "error")).toEqual([]);
    const w = got.find((p) => p.code === "export/inline-linker-version")!;
    expect(w.severity).toBe("warning");
    expect(w.message).toContain("dev");
    expect(w.message).toContain("0.9.98.3+809");
    expect(w.message).not.toMatch(TECH_WORDS_INLINE);
    const plan = planExport([link({ provenance: "user", status: "new", heRef2: "ברכות ב." })], { ...ctx, purpose: "private", lineCount: () => 1000 });
    expect(plan.heldBack).toEqual([]);
    expect(plan.warned.flatMap((x) => x.problems.map((p) => p.code))).toContain("export/inline-linker-version");
  });

  it("a link of another type, and the library purpose, get no such warning", () => {
    expect(priv(link({ declaredType: "reference", anchor: undefined })).map((p) => p.code)).not.toContain("export/inline-linker-version");
    expect(validateLink(link(), ctx).map((p) => p.code)).not.toContain("export/inline-linker-version");
  });

  it("the engine option's hint carries the version note", () => {
    const spec = ENGINE_OPTION_SPECS.citations.find((s) => s.key === "citationType")!;
    expect(spec.hint).toMatch(/תלוי בגרסת אוצריא/);
    expect(spec.hint).toContain("dev");
  });
});
const TECH_WORDS_INLINE = /ref_[12]|heRef|anchor_src_hash|Conection|path_2|הגנרטור/;

/*
 * Issue #23, the export gate (the confirmation itself: tests/integration/state/inline-linker-export-gate.test.ts, the headless core and the CLI).
 * `inlineLinkerWritten` is what every export path asks about: the INLINE_LINKER records a plan WRITES.
 */
describe("inlineLinkerWritten: what a plan writes of the type", () => {
  const priv = { ...ctx, purpose: "private" as const, lineCount: () => 1000 };
  const fresh = link({ id: "n", provenance: "user", status: "new", heRef2: "ברכות ב." });

  it("a private plan lists the new citation; the library plan (the default) lists none, because it holds the type back", () => {
    expect(inlineLinkerWritten(planExport([fresh], priv)).map((l) => l.id)).toEqual(["n"]);
    expect(inlineLinkerWritten(planExport([fresh], { ...ctx, lineCount: () => 1000 }))).toEqual([]);
    expect(inlineLinkerWritten(planExport([fresh], { ...ctx, purpose: "submission", lineCount: () => 1000 }))).toEqual([]);
  });

  it("an imported record that is written back untouched counts too: the file that holds it is rejected by a stable Otzaria as well", () => {
    const [imported] = parseLinksJson(JSON.stringify([{ line_index_1: 12, start: 40, end: 52, path_2: "ברכות.txt", line_index_2: 87, heRef_2: "ברכות ב.", "Conection Type": "INLINE_LINKER" }])).records.map((r, i) => recordToLink(r, i, MINE, () => BERACHOT, `f${i}`).link);
    expect(inlineLinkerWritten(planExport([imported!], priv))).toHaveLength(1);
  });

  it("an ordinary reference, and a deleted citation, are not counted", () => {
    expect(inlineLinkerWritten(planExport([link({ id: "r", declaredType: "reference", anchor: undefined, provenance: "user", status: "new", heRef2: "ברכות ב." })], priv))).toEqual([]);
    expect(inlineLinkerWritten(planExport([{ ...fresh, status: "deleted" }], priv))).toEqual([]);
  });

  it("the spelling in Hebrew counts too", () => {
    expect(inlineLinkerWritten(planExport([link({ id: "h", declaredType: "ציטוט בטקסט", provenance: "user", status: "new", heRef2: "ברכות ב." })], priv))).toHaveLength(1);
  });
});

describe("the notice an export of the type shows", () => {
  it("says how many, that a stable Otzaria rejects the file, and names the newest stable release that lacks the type", () => {
    const one = inlineLinkerExportNotice(1);
    expect(one).toContain("קישור אחד");
    expect(one).toContain("0.9.98.3+809");
    expect(one).toMatch(/ידחה אותו כסוג קישור לא מוכר/);
    expect(one).toMatch(/בחרו בסוג אחר/);
    expect(inlineLinkerExportNotice(2500)).toContain("קישורים");
    expect(inlineLinkerExportNotice(2500)).toContain((2500).toLocaleString("he"));
  });

  it("the confirmation is worded as the user's own decision", () => {
    expect(INLINE_LINKER_ACK_LABEL).toContain("גרסה יציבה");
    expect(INLINE_LINKER_ACK_LABEL).toContain("אני מייצא");
  });
});

describe("no other export path carries the type either", () => {
  it("the personal library's links.csv has words for commentary and translation only: an INLINE_LINKER row is skipped with its reason", () => {
    const mine = book("ספר שלי", { origin: "personal" });
    const official = book("ברכות", { origin: "otzaria" });
    const l = link({ source: { book: mine, line: 3 }, target: { book: official, line: 2 } });
    const { rows, skipped } = personalLinkRows([l], { isPersonal: (b) => b.key === mine.key, isOfficial: (b) => b.key === official.key, contentLine: () => true, positionOf: () => "ב." });
    expect(rows).toEqual([]);
    expect(skipped.map((x) => x.code)).toEqual(["csv/type"]);
  });
});
