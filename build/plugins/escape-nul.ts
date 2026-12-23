import type { Plugin } from "vite";

/**
 * Writes every raw NUL character of a piece of JavaScript as the escape `\x00`.
 *
 * In valid code a raw NUL can only stand inside a string, a template, a regular expression or a comment, and in all of
 * them the escape means the same (nothing here reads a template's raw text). `\x00` and not `\0`: before a digit `\0`
 * would be an octal escape. A backslash that escapes the NUL itself is dropped with it, or it would escape ours.
 */
export function escapeNul(code: string): string {
  return code.replace(/(\\*)\0/g, (_, slashes: string) => `${slashes.length % 2 ? slashes.slice(1) : slashes}\\x00`);
}

/**
 * The bundle is inlined into the HTML file, and an HTML parser replaces a raw NUL inside <script> with U+FFFD. The
 * source writes `\u0000` in its separators, but the minifier may print the character itself (Rolldown 1.5.1, Vite 8.4.4,
 * does so in template literals): `\u0000` in a regular expression then no longer matched what the template had written, and
 * the user guide showed "�0�" in place of every `code`. Runs after minification and before the bundle is inlined;
 * scripts/package-release.mjs fails the build if a raw NUL still reaches the file.
 */
export function escapeNulInBundle(): Plugin {
  return {
    name: "otzaria-linker:escape-nul",
    apply: "build",
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") chunk.code = escapeNul(chunk.code);
    },
  };
}
