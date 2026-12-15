import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main, parseArgs, USAGE } from "../../../src/cli/main";
import { REPORT_JSON, type RunReport } from "../../../src/cli/run";

/*
 * Issue #23 on the command line. "ציטוט בטקסט" (INLINE_LINKER) is a type of Otzaria's development builds only; a stable Otzaria rejects the whole
 * links file that holds one. The CLI's default purpose is "submission" (the library's rules: the type is held back, nothing is written for it);
 * with `--purpose private` a run that WRITES such a record stops before writing anything, unless `--allow-inline-linker` says it is wanted.
 * The fixture is the Otzarya-Unofficial-Books-shaped repository with one INLINE_LINKER record added to the file of "ביאור ישן".
 */
const DB = "tests/fixtures/db/seforim-v7-mini.db";
const UNOFFICIAL = "tests/fixtures/repos/unofficial-books";
const HIGH = ["--min-confidence", "high"];
const OLD = "ספרים/משנה/מפרשים/links/ביאור ישן על ספר בסיס לדוגמה_links.json";
const tmp: string[] = [];
const fresh = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `linker-${name}-`));
  tmp.push(d);
  return d;
};
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

const withInline = (): string => {
  const repo = join(fresh("inline-repo"), "unofficial-books");
  cpSync(UNOFFICIAL, repo, { recursive: true });
  const records = JSON.parse(readFileSync(join(repo, OLD), "utf8")) as Record<string, unknown>[];
  records.push({ line_index_1: 4, start: 0, end: 3, heRef_2: "ספר בסיס לדוגמה 4", path_2: "ספר בסיס לדוגמה.txt", line_index_2: 4, "Conection Type": "INLINE_LINKER" });
  writeFileSync(join(repo, OLD), JSON.stringify(records, null, 2));
  return repo;
};
async function cli(args: string[]) {
  let out = "";
  let err = "";
  const code = await main(args, { out: (t) => void (out += t), err: (t) => void (err += t) });
  return { code, out, err };
}
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);

describe("the CLI never writes INLINE_LINKER unasked", { timeout: 60_000 }, () => {
  it("the default purpose is submission, and the usage says so (it used to say private)", () => {
    expect(USAGE).toMatch(/--purpose <מטרה>\s+submission \(ברירת מחדל/);
    expect(USAGE).not.toMatch(/private \(ברירת מחדל/);
    expect(parseArgs(["--repo", "x", "--dry-run"])).not.toHaveProperty("purpose");
    expect(parseArgs(["--repo", "x", "--dry-run", "--allow-inline-linker"])).toMatchObject({ acknowledgeInlineLinker: true });
    expect(USAGE).toContain("--allow-inline-linker");
  });

  it("by default (submission) the type is held back: the run finishes, and no written file carries it", async () => {
    const repo = withInline();
    const out = fresh("inline-default");
    const r = await cli(["--repo", repo, "--db", DB, "--out", out, ...HIGH]);
    expect(r.code, r.err).toBe(0);
    for (const f of readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith("_links.json")))
      expect(readFileSync(join(f.parentPath, f.name), "utf8"), f.name).not.toMatch(/INLINE_LINKER/);
  });

  it("--purpose private writes it only with --allow-inline-linker: without, the run stops with its own exit code and writes nothing", async () => {
    const repo = withInline();
    const out = fresh("inline-private");
    const r = await cli(["--repo", repo, "--db", DB, "--out", out, "--purpose", "private", ...HIGH]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("0.9.98.3+809");
    expect(r.err).toContain("--allow-inline-linker");
    expect(files(out)).toEqual([]);
  });

  it("with --allow-inline-linker the private run writes the file, and the report says what was written", async () => {
    const repo = withInline();
    const out = fresh("inline-allowed");
    const r = await cli(["--repo", repo, "--db", DB, "--out", out, "--purpose", "private", "--allow-inline-linker", ...HIGH]);
    expect(r.code, r.err).toBe(0);
    const rep = JSON.parse(readFileSync(join(out, REPORT_JSON), "utf8")) as RunReport;
    expect(rep.files.length).toBeGreaterThan(0);
    const written = readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith("_links.json")).map((e) => readFileSync(join(e.parentPath, e.name), "utf8"));
    expect(written.some((t) => t.includes("INLINE_LINKER"))).toBe(true);
  });

  it("a private run on a repository without the type needs no flag", async () => {
    const out = fresh("inline-none");
    const r = await cli(["--repo", UNOFFICIAL, "--db", DB, "--out", out, "--purpose", "private", ...HIGH]);
    expect(r.code, r.err).toBe(0);
  });
});
