import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

/*
 * What the CI runs (V7 §4.19, docs/RELEASE_PROCESS.md §4). A workflow cannot be run here, so these read the files: every
 * kind of check has its job or step, the heavy tests are manual only, WebKit is optional, and the report of skipped
 * tests fails on a skip that nothing explains. (No YAML parser is a dependency; the files were also checked with PyYAML.)
 */

const read = (p: string) => readFileSync(resolve(p), "utf8").replace(/\r\n/g, "\n");
const ci = read(".github/workflows/ci.yml");
const heavy = read(".github/workflows/heavy.yml");

/** The lines of a top-level job (`  name:`) up to the next job. */
function job(text: string, name: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^ {2}\S/.test(lines[i]!)) (end = i), (i = lines.length);
  return lines.slice(start, end).join("\n");
}
/** The commands of `run:` lines and blocks, comments removed. */
const runs = (text: string) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

describe("ci.yml", () => {
  it("runs on every push to main and every pull request", () => {
    expect(ci).toMatch(/^on:\n {2}push:\n {4}branches: \[main, "rewrite\/\*\*"\]\n {2}pull_request:/m);
  });

  it("has a job or step for every kind of check", () => {
    expect(runs(job(ci, "typecheck"))).toContain("npm run typecheck");
    expect(runs(job(ci, "security"))).toContain("npm audit --omit=dev");
    const tests = runs(job(ci, "tests"));
    for (const kind of ["unit", "integration", "contracts"]) expect(tests).toContain(`npx vitest run tests/${kind} `);
    expect(tests).toContain("FC_SEED=");
    expect(tests).toContain("node scripts/ci/skipped-tests.mjs reports/unit.json reports/integration.json reports/contracts.json");
    expect(runs(job(ci, "build"))).toContain("npm run build");
    expect(runs(job(ci, "visual"))).toContain("--config playwright.visual.config.ts");
  });

  it("E2E in Chrome, Edge and Firefox on the built file, each its own job", () => {
    const e2e = job(ci, "e2e");
    expect(e2e).toContain("needs: build");
    expect(e2e).toContain("fail-fast: false");
    for (const [project, install] of [["chrome", "chrome"], ["edge", "msedge"], ["firefox", "firefox"]]) {
      expect(e2e).toMatch(new RegExp(`- project: ${project}\\n\\s+install: ${install}\\n`));
    }
    expect(e2e).toContain("npx playwright test --project=${{ matrix.project }}");
    expect(e2e).toContain("name: e2e-dist");
  });

  it("WebKit only behind a repository variable, and never failing the run", () => {
    const w = job(ci, "e2e-webkit");
    expect(w).toContain("if: ${{ vars.E2E_WEBKIT == 'true' }}");
    expect(w).toContain("continue-on-error: true");
    expect(w).toContain('PW_WEBKIT: "1"');
  });

  it("the reproducible build compares the same commit built twice in one checkout and once in another", () => {
    const r = runs(job(ci, "reproducible"));
    expect(r).toContain("path: first");
    expect(r).toContain("path: second");
    expect(r).toContain('test "$(cat sha-first-1)" = "$(cat sha-first-2)"');
    expect(r).toContain('test "$(cat sha-first-1)" = "$(cat sha-second)"');
  });

  it("runs none of the heavy local-data suites", () => {
    expect(runs(ci)).not.toMatch(/validate:real|validate:browser|vitest\.validation\.config|local\.test/);
  });
});

describe("release.yml", () => {
  const release = read(".github/workflows/release.yml");
  const all = runs(release);

  const tagStep = release.split("\n      - ").find((b) => b.includes("Tag matches package.json version"));

  it("runs when a Release is published, checks out its tag and fails when the tag is neither v<version> nor, for <major>.0.0, v<major>", () => {
    expect(release).toMatch(/release:\n\s+types: \[published\]/);
    expect(release).toContain("ref: ${{ github.event.release.tag_name }}");
    expect(tagStep, "a step that compares the tag with package.json").toBeTruthy();
    expect(tagStep).toContain("TAG: ${{ github.event.release.tag_name }}");
    expect(tagStep).toContain("require('./package.json').version");
    // exactly two spellings pass, both derived from package.json: v<version>, and v<major> only for a plain <major>.0.0
    expect(tagStep).toContain('[ "$TAG" = "v$version" ]');
    expect(tagStep).toContain('[ "$version" = "$major.0.0" ] && [ "$TAG" = "v$major" ]');
    expect(tagStep).toMatch(/exit 1/);
    // and it runs before anything is built or attached
    expect(release.indexOf("Tag matches package.json version")).toBeLessThan(release.indexOf("npm run build"));
  });

  it("the versioned asset is named after package.json, not after the tag (the tag of 4.0.0 is v4)", () => {
    const upload = release.split("\n      - ").find((b) => b.includes("gh release upload"))!;
    expect(upload).toContain("require('./package.json').version");
    // (the Hebrew label of the forum copy is built from the tag on purpose; the versioned file never is)
    expect(upload).toContain("dist/OtzariaLinker-${version}.html");
    expect(upload).not.toMatch(/OtzariaLinker-\$\{TAG/);
  });

  it("a version with a hyphen must be published as a pre-release; a plain one may start as one (releases/latest must never point at a beta)", () => {
    // GitHub's releases/latest is the newest non-pre-release: a beta published without the box ticked would take the
    // permanent download link away from the stable build. A plain version published as a pre-release for a trial
    // period is promoted later by clearing the box on the same tag
    const step = release.split("\n      - ").find((b) => b.includes("github.event.release.prerelease"));
    expect(step, "a step that reads github.event.release.prerelease").toBeTruthy();
    expect(step).toMatch(/PRERELEASE: \$\{\{ github\.event\.release\.prerelease \}\}/);
    expect(step).toMatch(/\*-\*\)/);
    expect(step).toContain('[ "$PRERELEASE" != "true" ]');
    expect(step).toMatch(/exit 1/);
    // and it runs before anything is built or attached
    expect(release.indexOf("github.event.release.prerelease")).toBeLessThan(release.indexOf("npm run build"));
  });

  it("builds twice and compares before it attaches the four files", () => {
    expect(all.indexOf("test \"$sha1\" = \"$sha2\"")).toBeGreaterThan(-1);
    expect(all.indexOf("test \"$sha1\" = \"$sha2\"")).toBeLessThan(all.indexOf("gh release upload"));
    // the forum-style copy is named after the tag, which the tag check above ties to package.json
    // ...with the Hebrew label of the v2/v3 assets ("מנהל הקישורים של אוצריא גרסא 3.html"), built from the tag
    expect(all).toContain("dist/Otzaria-Link-Manager-${TAG}.html#מנהל הקישורים של אוצריא גרסא ${TAG#v}.html");
    for (const f of ["dist/OtzariaLinker.html", "dist/OtzariaLinker-${version}.html", "dist/Otzaria-Link-Manager-${TAG}.html", "dist/SHA256SUMS"]) expect(all).toContain(f);
  });
});

describe("heavy.yml", () => {
  it("is manual only", () => {
    expect(heavy).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
    expect(heavy).not.toMatch(/^ {2}(push|pull_request|schedule|workflow_run):/m);
  });

  it("runs the local-data tests, the validation and the browser validation, and reports what skipped", () => {
    const h = runs(job(heavy, "heavy"));
    expect(h).toContain("npx vitest run local.test");
    expect(h).toContain("--config vitest.validation.config.ts");
    expect(h).toContain("npm run validate:browser");
    expect(h).toContain("node scripts/ci/skipped-tests.mjs");
    expect(h).toContain('test -f "$OTZARIA_DB"');
  });
});

describe("playwright.config.ts", () => {
  afterAll(() => vi.unstubAllEnvs());
  const projects = async () => ((await import("../../playwright.config.ts")).default.projects ?? []).map((p) => p.name);

  it("has Chrome, Edge and Firefox, and WebKit only with PW_WEBKIT=1", async () => {
    vi.stubEnv("PW_WEBKIT", "");
    vi.resetModules();
    expect(await projects()).toEqual(["chrome", "edge", "firefox"]);
    vi.stubEnv("PW_WEBKIT", "1");
    vi.resetModules();
    expect(await projects()).toEqual(["chrome", "edge", "firefox", "webkit"]);
  });
});

describe("scripts/ci/skipped-tests.mjs", () => {
  const dir = mkdtempSync(join(tmpdir(), "skipped-tests-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const report = (files: Record<string, string[]>) => {
    const p = join(dir, `r${Math.random().toString(36).slice(2)}.json`);
    const testResults = Object.entries(files).map(([name, statuses]) => ({
      name: resolve(name),
      assertionResults: statuses.map((status, i) => ({ status, fullName: `t${i}` })),
    }));
    writeFileSync(p, JSON.stringify({ testResults }));
    return p;
  };
  const run = (reports: string[], env: Record<string, string | undefined> = {}) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OTZARIA_|V52_|V7_|TITLE_FIT_|SOME_FLAG$|GITHUB_STEP_SUMMARY$)/.test(k)));
    return spawnSync(process.execPath, ["scripts/ci/skipped-tests.mjs", ...reports], { encoding: "utf8", env: { ...clean, ...env } });
  };
  const LOCAL = "tests/integration/database/real-db.local.test.ts";
  const PLAIN = "tests/unit/ai/ai-review.test.ts";

  it("lists a skipped local-data file with the variable it is missing, and passes", () => {
    const r = run([report({ [LOCAL]: ["skipped", "skipped"], [PLAIN]: ["passed"] })]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`SKIPPED   2/2   ${LOCAL} — needs local data: OTZARIA_DB not set`);
    expect(r.stdout).toContain("Tests run: 1. Tests skipped: 2 in 1 file(s).");
  });

  it("fails when a local-data file skipped although its variable is set", () => {
    const r = run([report({ [LOCAL]: ["skipped"] })], { OTZARIA_DB: "/some/seforim.db" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${LOCAL}: 1 test(s) skipped although its gate variables are set`);
  });

  it("fails on a skip in a file with no data gate and no explicit skip", () => {
    const r = run([report({ [PLAIN]: ["passed", "skipped"] })]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no data gate and no explicit skip");
  });

  it("reads the validation helper's names (DB, LIBRARY) as their variables", () => {
    const r = run([report({ "tests/validation/library-texts.test.ts": ["skipped"] })], { OTZARIA_DB: "/x.db" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("needs local data: OTZARIA_LIBRARY not set (set: OTZARIA_DB)");
  });

  // V7 PR4 review, finding 1: a local test can also wait for a variable that is not a data path (V7_PERF, TITLE_FIT_SAMPLE,
  // V7_BENCH_OUT). Its skip is expected while that variable is missing, and must still fail once every gate variable is set.
  it("a skip is expected while any variable of the file's gates is missing, not only the OTZARIA_* ones", () => {
    const env = { OTZARIA_DB: "/x.db" };
    const perfDb = run([report({ "tests/integration/database/v7-perf-db.local.test.ts": ["skipped", "skipped"] })], env);
    expect(perfDb.status, perfDb.stderr).toBe(0);
    expect(perfDb.stdout).toContain("needs local data: V7_PERF not set (set: OTZARIA_DB)");
    const titleFit = run([report({ "tests/integration/linking/title-fit.local.test.ts": ["passed", "skipped"] })], env);
    expect(titleFit.status, titleFit.stderr).toBe(0);
    expect(titleFit.stdout).toContain("TITLE_FIT_SAMPLE not set");
    const bench = run([report({ "tests/integration/linking/v7-matching-benchmark.local.test.ts": ["skipped"] })], env);
    expect(bench.status, bench.stderr).toBe(0);
    expect(bench.stdout).toContain("V7_BENCH_OUT");
  });

  it("fails when every gate variable is set and the file still skipped, also for a gate with no OTZARIA_* variable", () => {
    const perfDb = run([report({ "tests/integration/database/v7-perf-db.local.test.ts": ["skipped"] })], { OTZARIA_DB: "/x.db", V7_PERF: "1" });
    expect(perfDb.status).toBe(1);
    expect(perfDb.stderr).toContain("v7-perf-db.local.test.ts: 1 test(s) skipped although its gate variables are set");
    const perf = run([report({ "tests/integration/state/v7-perf-measure.local.test.ts": ["skipped"] })], { V7_PERF: "1" });
    expect(perf.status).toBe(1);
    expect(perf.stderr).toContain("v7-perf-measure.local.test.ts: 1 test(s) skipped although its gate variables are set");
  });

  it("a variable the file only reads (not in a runIf/skipIf gate) does not excuse a skip", () => {
    // v52-encyclopedia reads V52_LETTERS for its sample, but runs on OTZARIA_PERSONAL_DB alone
    const r = run([report({ "tests/integration/linking/footnotes/v52-encyclopedia.local.test.ts": ["skipped"] })], { OTZARIA_PERSONAL_DB: "/v52.db" });
    expect(r.status).toBe(1);
  });

  it("reads an explicit `// gated-by:` comment as the file's gate variables", () => {
    const src = join(dir, "explicit.local.test.ts");
    writeFileSync(src, `// gated-by: OTZARIA_DB SOME_FLAG\nconst on = check();\ndescribe.runIf(on)("x", () => {});\n`);
    const missing = run([report({ [src]: ["skipped"] })], { OTZARIA_DB: "/x.db" });
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toContain("SOME_FLAG not set (set: OTZARIA_DB)");
    const all = run([report({ [src]: ["skipped"] })], { OTZARIA_DB: "/x.db", SOME_FLAG: "1" });
    expect(all.status).toBe(1);
  });

  // QA beta.1: v7-load-staged and v7-robustness register one test per stage of OTZARIA_LOAD_STAGES / OTZARIA_ROBUST_STAGES, so without the
  // variable the file has NO test at all: it "passed" with 0 assertions and the report never named it (97 skips listed, 2 files hidden)
  it("a local-data file with no registered test is listed with the variable it waits for, and fails when that variable is set", () => {
    const STAGED = "tests/integration/state/v7-load-staged.local.test.ts";
    const missing = run([report({ [STAGED]: [], [PLAIN]: ["passed"] })], { OTZARIA_DB: "/x.db" });
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toContain(`SKIPPED   0/0   ${STAGED} — no test registered (one is made per stage): needs local data: OTZARIA_LOAD_STAGES not set (set: OTZARIA_DB)`);
    expect(missing.stdout).toContain("Tests run: 1. Tests skipped: 0 in 1 file(s).");
    const set = run([report({ [STAGED]: [] })], { OTZARIA_DB: "/x.db", OTZARIA_LOAD_STAGES: "10" });
    expect(set.status).toBe(1);
    expect(set.stderr).toContain(`${STAGED}: no test was registered although its gate variables are set`);
  });

  it("an ordinary file with no registered test is not the script's business", () => {
    expect(run([report({ [PLAIN]: [] })]).status).toBe(0);
  });

  it("fails when a report is missing (the test step did not run)", () => {
    const r = run([join(dir, "missing.json")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no report");
  });
});
