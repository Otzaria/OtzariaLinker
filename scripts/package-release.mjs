// Post-build: turns dist/index.html into the release artifacts and verifies they are offline-safe.
//   dist/OtzariaLinker.html            ← fixed name; .../releases/latest/download/OtzariaLinker.html
//   dist/OtzariaLinker-<version>.html  ← same bytes, versioned name
//   dist/Otzaria-Link-Manager-<tag>.html ← same bytes, the name of the v2/v3 releases (the forum link); <tag> = v4 for 4.0.0
//   dist/SHA256SUMS                    ← the SHA-256 of all three, one line each
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const html = readFileSync("dist/index.html", "utf8");

// Offline guard: nothing in the shipped page may load from the network.
const forbidden = [
  [/<script\b[^>]*\bsrc\s*=\s*["']?(?!data:|blob:)/i, "<script src> to an external file"],
  [/<link\b[^>]*\bhref\s*=\s*["']?https?:/i, "<link href> to the network"],
  [/@import\s+(url\()?["']?https?:/i, "CSS @import from the network"],
  [/url\(\s*["']?https?:/i, "CSS url() from the network"],
  [/\bimportScripts\s*\(/, "importScripts (a classic worker must not load scripts)"],
  // network APIs in the code itself (AGENTS.md §2.1). A bare call only: our own methods named fetch
  // (this.fetch, x.fetch) are fine.
  [/(?<![\w.$])fetch\s*\(/, "fetch()"],
  [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bWebSocket\b/, "WebSocket"],
  [/\bEventSource\b/, "EventSource"],
  [/\bsendBeacon\b/, "navigator.sendBeacon"],
];
const problems = forbidden.filter(([re]) => re.test(html)).map(([, what]) => what);
if (problems.length) {
  console.error("Offline guard failed:\n  " + problems.join("\n  "));
  process.exit(1);
}

// An HTML parser replaces a raw NUL inside <script> with U+FFFD, silently changing the program's strings
// (build/plugins/escape-nul.ts writes them as escapes).
if (html.includes("\0")) {
  console.error("The page contains a raw NUL character: the browser would read it as U+FFFD (build/plugins/escape-nul.ts)");
  process.exit(1);
}

const versioned = `OtzariaLinker-${pkg.version}.html`;
// The forum links to the name the earlier releases used (v2: Otzaria-Link-Manager-v2.html, v3: ...-v3.html). It is
// named after the tag, by the same rule release.yml enforces: v<major> for a plain <major>.0.0, else v<version>.
const major = /^(\d+)\.0\.0$/.exec(pkg.version)?.[1];
const forumName = `Otzaria-Link-Manager-${major ? `v${major}` : `v${pkg.version}`}.html`;
copyFileSync("dist/index.html", "dist/OtzariaLinker.html");
copyFileSync("dist/index.html", `dist/${versioned}`);
copyFileSync("dist/index.html", `dist/${forumName}`);
const sha = createHash("sha256").update(readFileSync("dist/OtzariaLinker.html")).digest("hex");
writeFileSync("dist/SHA256SUMS", `${sha}  OtzariaLinker.html\n${sha}  ${versioned}\n${sha}  ${forumName}\n`);
const bytes = readFileSync("dist/OtzariaLinker.html").length;
// size budget: the file is opened by double-click on ordinary machines; growth must be a decision
// (1.5 MiB → 1.75 MiB on 2026-11-16: the citations reference data — Mishnah/Yerushalmi chapter openings, Rambam
// topic names, ~40 KB — and the links compare/merge/table, ~33 KB; the fonts are ~190 KB of it)
// (the external_link reader, the library link-file names, per-pair controls, coverage, the personal links.csv writer and the repository screens of PR 3
// took it past 1.9 MiB; the limit is now the one below)
// (1.75 MiB → 2 MiB on 2026-11-22, on the owner's decision: the branch was already 11 KB from the cap and the V6 PR 2 fix round added ~22 KB —
// line filter, title advisor, coverage states, discovery evidence, citations gate — of code and Hebrew text)
const BUDGET = 2 * 1024 * 1024;
if (bytes > BUDGET) {
  console.error(`Size budget exceeded: ${bytes} bytes > ${BUDGET}. Raise BUDGET in scripts/package-release.mjs only on purpose.`);
  process.exit(1);
}
console.log(`OtzariaLinker.html  ${(bytes / 1024).toFixed(0)} KB (${bytes} bytes)  sha256 ${sha}`);
