import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Since fast-check 5 every runner is asynchronous. A runner nobody awaits checks nothing inside its test: the test ends
 * first and passes, and TypeScript does not object to a promise that is dropped. So every call must be awaited (or returned).
 */
const RUNNER = /\bfc\.(?:assert|check|sample|statistics|logStatistics)\(/g;
const HANDLED = /\b(?:await|return)\s+$/;

const unhandled = (code: string) => [...code.matchAll(RUNNER)].filter((m) => !HANDLED.test(code.slice(0, m.index)));

describe("property tests", () => {
  it("await every fast-check runner", () => {
    const files = (readdirSync("tests", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.endsWith("property-tests-awaited.test.ts"));
    let runners = 0;
    const bad: string[] = [];
    for (const f of files) {
      const code = readFileSync(join("tests", f), "utf8");
      runners += [...code.matchAll(RUNNER)].length;
      for (const m of unhandled(code)) bad.push(`${f}:${code.slice(0, m.index).split("\n").length}`);
    }
    expect(runners).toBeGreaterThan(40); // the scan does find them
    expect(bad).toEqual([]);
  });

  it("the check sees a runner that is not awaited", () => {
    expect(unhandled("  fc.assert(p);")).toHaveLength(1);
    expect(unhandled("  await fc.assert(p);\n  return fc.check(p);\n  (await fc.sample(a))[0]")).toHaveLength(0);
  });
});
