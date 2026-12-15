import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_LABELS } from "../../../src/state/roles";

/*
 * Issue 54 (reverses the neutral pair of V7 §3.5 / issue 19): the two sides of a link have ONE pair of words per kind of
 * job, and every screen, message, report and guide uses it —
 *   commentary (headings, dibur hamatchil)  "ספר הפירוש" / "ספר הבסיס"
 *   notes                                    "גוף הספר" / "ספר ההערות"
 *   citations                                "הספר המפנה" / "הספר המצוטט"
 *   everything else (manual, pattern, imports, QA, exports, tables)   "ספר המקור" / "ספר היעד"
 * "מקשר"/"מקושר" (the first version of the neutral pair) is NOT a name of a side any more: the user saw it on one screen
 * and "פירוש/בסיס" on the next and could not tell why. ("מקשר" as a verb — "אינו מקשר דבר", "שורות מקושרות" — is plain
 * Hebrew and stays.) The data file or database is "קובץ" / "מסד" (source-term.test.ts). File-format field names
 * (path_1/path_2, "Conection Type") are not text for the user and are not scanned.
 */
const ROOTS = ["src", "docs/USER_GUIDE.md", "README.md"];
// the side of a link called by the retired pair: "הספר המקשר", "בספר המקושר", "הצד המקשר", "ספר שאליו מקשרים", "ספר מקושר חדש", the
// buttons "מקשר"/"מקושר", "מקשר/מקושר". A book that is "מקושר" in the state sense ("הספר מקושר ל…", "ספרים מקושרים") has no "ה" between.
const RETIRED_ROLE_WORDS = /(?:ספר|ספרי|צד|שורת|שורה בספר|בספר) ה(?:מקשר|מקושר)(?![א-ת])|ספר מקושר חדש|(?:ספר|בספר) שאליו מקשרים|"(?:מקשר|מקושר)"|מקשר\/מקושר/u;

function files(p: string): string[] {
  if (statSync(p).isFile()) return /\.(ts|tsx|md)$/.test(p) ? [p] : [];
  return readdirSync(p).flatMap((f) => files(join(p, f)));
}

/** The lines of code, without comments (a line that is a comment, and the comment at the end of a line). Markdown is kept whole. */
function textLines(file: string): { n: number; line: string }[] {
  const text = readFileSync(file, "utf8");
  if (file.endsWith(".md")) return text.split(/\r?\n/).map((line, i) => ({ n: i + 1, line }));
  const out: { n: number; line: string }[] = [];
  let block = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    let line = raw;
    if (block) {
      const end = line.indexOf("*/");
      if (end < 0) return;
      line = line.slice(end + 2);
      block = false;
    }
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*")) return;
    if (t.startsWith("/*")) {
      if (!t.includes("*/")) block = true;
      return;
    }
    out.push({ n: i + 1, line: line.replace(/\s\/\/ .*$/, "") });
  });
  return out;
}

describe("terminology (issue 54)", () => {
  it("no screen, message, report or guide names a side of a link 'מקשר' / 'מקושר'", () => {
    const found: string[] = [];
    for (const root of ROOTS)
      for (const f of files(root)) {
        const rel = relative(".", f).replaceAll("\\", "/");
        if (rel.endsWith("icon-data.ts")) continue;
        for (const { n, line } of textLines(f)) if (RETIRED_ROLE_WORDS.test(line)) found.push(`${rel}:${n}: ${line.trim().slice(0, 140)}`);
      }
    expect(found).toEqual([]);
  });

  it("the user guide has the table of names: every kind, both sides, as the roles module says them", () => {
    const guide = readFileSync("docs/USER_GUIDE.md", "utf8");
    for (const [kind, { source, target }] of Object.entries(ROLE_LABELS)) {
      expect(guide, `${kind}: ${source.name}`).toContain(source.name);
      expect(guide, `${kind}: ${target.name}`).toContain(target.name);
    }
    // the explanation of when each pair is used (the answer to "why did it change?") is in the guide, under its heading
    expect(guide).toContain("איך נקראים שני הספרים");
    expect(guide).toMatch(/פירוש ובסיס[^\n]*מקור ויעד|מקור ויעד[^\n]*פירוש ובסיס/u);
  });
});
