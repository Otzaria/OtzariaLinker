import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BookRef, Link } from "../../../src/core/links/model";
import { ProjectError, parseProject, serializeProject } from "../../../src/projects/project-format";

/*
 * Final stabilisation round: a project file is untrusted input (also the browser's autosave, which other local pages can write, and
 * a file cut by a full disk). Whatever is damaged, opening it must either give a project (damaged links counted as skipped) or
 * refuse with a ProjectError the user can read — never an exception from the middle of the parser, which the store would show as a
 * crash instead of "what to do". The text is a real project, with every optional section, damaged at a random place.
 */
const A: BookRef = { key: "s1:7", title: 'רש"י על בראשית', origin: "sefaria", isBaseBook: false };
const B: BookRef = { key: "s1:1", title: "בראשית", origin: "sefaria", isBaseBook: true };
const links: Link[] = [
  { id: "u:1", status: "new", provenance: "user", source: { book: A, line: 3 }, target: { book: B, line: 4, end: 6 }, declaredType: "commentary", heRef2: "בראשית א, ב", ref2: "Genesis 1:2", anchor: { rawStart: 2, rawEnd: 9, label: "x" }, matched: { source: { rawStart: 1, rawEnd: 3 } }, continued: { kind: "copy", side: "target", fromLine: 2, from: "u:0" } },
  { id: "file:x:0", status: "deleted", provenance: "file", restoreStatus: "existing", source: { book: A, line: 1 }, target: { book: B, line: 2 }, declaredType: "commentary", heRef2: "x", keyOrder: ["line_index_1"], passthrough: { anchor_src_hash: "ab" }, origins: ["a", "b"] },
];
const text = serializeProject(
  {
    sources: [{ label: "seforim.db", kind: "otzaria-db", books: 9, files: ["a.txt"], titles: ["בראשית"], library: true }],
    links,
    rejectedSuggestions: ["headings:1"],
    view: { source: A.title, target: B.title },
    altToc: [{ title: "בראשית", origin: "user", structures: [{ key: "k", title: "T", heTitle: "כ", entries: [{ heTitle: "א", line: 1, level: 1 }] }] }],
    libraryFiles: [{ title: "בראשית", records: 2, hash: "ab-12", layout: { indent: "  ", finalNewline: true, escapeNonAscii: "lower" } }],
    bookLines: [{ title: "בראשית", lines: 100, origin: "sefaria", source: "seforim.db", edition: "100:0123456789abcdef" }],
    coverage: [{ title: "בראשית", lines: 100, buckets: { linked: 3 }, ranges: [[1, 5]], at: 1 }],
  },
  "4.0.0",
);
const bind = (b: { title: string }): BookRef => ({ key: `unresolved:${b.title}`, title: b.title, origin: "unknown" });
const parsed = JSON.parse(text) as Record<string, unknown>;

/** parses, or refuses with a readable ProjectError; anything else is a defect */
function outcome(input: string) {
  try {
    const p = parseProject(input, bind);
    // what it returns is usable: every link has the fields the store and the export rely on
    for (const l of p.links) {
      expect(typeof l.id).toBe("string");
      expect(Number.isInteger(l.source.line) && l.source.line >= 0).toBe(true);
      expect(Number.isInteger(l.target.line) && l.target.line >= 0).toBe(true);
    }
    return "opened";
  } catch (err) {
    expect(err, String(err)).toBeInstanceOf(ProjectError);
    expect((err as ProjectError).message).toMatch(/[א-ת]/);
    return "refused";
  }
}

describe("a damaged project file (untrusted input)", () => {
  it("cut at any length: refused with a ProjectError, never an exception from inside the parser", () => {
    for (let n = 0; n < text.length; n += Math.max(1, Math.floor(text.length / 300))) expect(["opened", "refused"]).toContain(outcome(text.slice(0, n)));
    expect(outcome(text)).toBe("opened");
  });

  it("any JSON value in any field: opened (damaged parts skipped or dropped) or refused with a ProjectError", async () => {
    const json: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
      v: fc.oneof(
        { depthSize: "small" },
        fc.constant(null),
        fc.boolean(),
        fc.integer(),
        fc.double({ noNaN: true }),
        fc.constantFrom(-1, 1e21, 0.5, "__proto__", "constructor", "", "x"),
        fc.string({ maxLength: 12 }),
        fc.array(tie("v"), { maxLength: 4 }),
        fc.dictionary(fc.constantFrom("id", "status", "provenance", "source", "target", "book", "title", "origin", "line", "end", "anchor", "rawStart", "keyOrder", "passthrough", "__proto__", "x"), tie("v"), { maxKeys: 5 }),
      ),
    })).v;
    const paths: string[][] = [];
    const walk = (v: unknown, at: string[]) => {
      if (v && typeof v === "object") {
        paths.push(at);
        for (const [k, c] of Object.entries(v)) walk(c, [...at, k]);
      }
    };
    walk(parsed, []);
    await fc.assert(
      fc.property(fc.constantFrom(...paths), fc.boolean(), json, (path, drop, value) => {
        const copy = structuredClone(parsed) as Record<string, unknown>;
        let at: Record<string, unknown> = copy;
        for (const k of path.slice(0, -1)) at = at[k] as Record<string, unknown>;
        if (path.length) {
          const last = path.at(-1)!;
          if (drop) delete at[last];
          else at[last] = value;
        } else if (!drop) return ["opened", "refused"].includes(outcome(JSON.stringify(value)));
        return ["opened", "refused"].includes(outcome(JSON.stringify(copy)));
      }),
      { numRuns: 1500 },
    );
  });

  it("links with damaged fields are skipped and counted; the good ones around them open", () => {
    const good = (parsed.links as unknown[])[0];
    const broken = [
      null,
      7,
      "x",
      {},
      { ...(good as object), id: 5 },
      { ...(good as object), status: "weird" },
      { ...(good as object), source: { book: { title: "x" }, line: -1 } },
      { ...(good as object), target: { book: null, line: 1 } },
      { ...(good as object), anchor: { rawStart: "a" } },
      { ...(good as object), keyOrder: [1] },
      { ...(good as object), passthrough: [1] },
    ];
    const p = parseProject(JSON.stringify({ ...parsed, links: [good, ...broken, good] }), bind);
    expect(p.links).toHaveLength(2);
    expect(p.skipped).toBe(broken.length);
  });
});
