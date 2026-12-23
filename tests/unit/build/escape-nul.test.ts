import { describe, expect, it } from "vitest";
import { escapeNul } from "../../../build/plugins/escape-nul.ts";

/*
 * A raw NUL inside an inline <script> reaches the program as U+FFFD (the HTML parser replaces it), so the built file must
 * hold escapes only (build/plugins/escape-nul.ts). The value of the code must not change.
 */
const NUL = "\u0000";
const run = (code: string): unknown => (0, eval)(code);

describe("escapeNul: no raw NUL is left, and the code means the same", () => {
  it.each([
    ["a template literal, before a digit too", `((n) => \`${NUL}\${n}${NUL}7\`)(5)`, `${NUL}5${NUL}7`],
    ["a string", `"a${NUL}1"`, `a${NUL}1`],
    ["an escaped backslash before the NUL", `"\\\\${NUL}"`, `\\${NUL}`],
    ["a backslash that escapes the NUL itself", `"\\${NUL}1"`, `${NUL}1`],
    ["a regular expression", `/^${NUL}(\\d)[${NUL}]$/.test("${NUL}5${NUL}")`, true],
  ])("%s", (_, code, value) => {
    expect(run(code)).toBe(value); // the raw form is valid code with this value
    const out = escapeNul(code);
    expect(out).not.toContain(NUL);
    expect(run(out)).toBe(value);
  });

  it("code without a NUL is returned as it is", () => {
    const code = 'const a = "\\0", b = "\\u0000", c = `\\x00`;';
    expect(escapeNul(code)).toBe(code);
  });
});
