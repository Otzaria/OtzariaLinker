import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The forum links to a file named like the earlier releases (v2: Otzaria-Link-Manager-v2.html, v3:
 * Otzaria-Link-Manager-v3.html), so every Release must carry a byte-identical copy under that name, listed in
 * SHA256SUMS. The name is built from the tag (v4 for 4.0.0, v<version> otherwise), the same rule release.yml
 * enforces on the tag. The script runs here for real, in a throw-away directory with a tiny page.
 */
const SCRIPT = resolve("scripts/package-release.mjs");
const PAGE = "<!doctype html><title>t</title><p>offline page</p>\n";

function packageRelease(version: string, page = PAGE) {
  const dir = mkdtempSync(join(tmpdir(), "pkg-release-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "index.html"), page);
  execFileSync(process.execPath, [SCRIPT], { cwd: dir, stdio: "pipe" });
  return { dir, files: readdirSync(join(dir, "dist")).sort(), read: (f: string) => readFileSync(join(dir, "dist", f)) };
}

describe("scripts/package-release.mjs: the files a Release carries", () => {
  it("a plain major version gets the forum-style copy named after the tag (4.0.0 → Otzaria-Link-Manager-v4.html)", () => {
    const { files, read } = packageRelease("4.0.0");
    expect(files).toEqual(["OtzariaLinker-4.0.0.html", "OtzariaLinker.html", "Otzaria-Link-Manager-v4.html", "SHA256SUMS", "index.html"].sort());
    const sha = createHash("sha256").update(PAGE).digest("hex");
    for (const f of ["OtzariaLinker.html", "OtzariaLinker-4.0.0.html", "Otzaria-Link-Manager-v4.html"]) {
      expect(createHash("sha256").update(read(f)).digest("hex"), f).toBe(sha);
    }
    expect(read("SHA256SUMS").toString("utf8")).toBe(
      `${sha}  OtzariaLinker.html\n${sha}  OtzariaLinker-4.0.0.html\n${sha}  Otzaria-Link-Manager-v4.html\n`,
    );
  });

  it("any other version is named after its own tag (v<version>)", () => {
    const { files, read } = packageRelease("4.1.0");
    expect(files).toContain("Otzaria-Link-Manager-v4.1.0.html");
    expect(files).not.toContain("Otzaria-Link-Manager-v4.html");
    expect(read("SHA256SUMS").toString("utf8")).toContain("  Otzaria-Link-Manager-v4.1.0.html\n");
  });

  it("a page with a raw NUL is refused: the browser would read it as U+FFFD", () => {
    expect(() => packageRelease("4.0.0", "<!doctype html><script>const a = `\u00001\u0000`</script>\n")).toThrow(/raw NUL/);
  });
});
