import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SourceRegistry } from "../../src/sources/registry";
import { loadPreferences } from "../../src/state/preferences";
import { AppStore } from "../../src/state/store";
import { rejectionKey } from "../../src/state/suggestions";
import { registryService } from "../support/books-service";
import { DB, fileBlob, fingerprint, gitBlobs, gitFiles, LIBRARY } from "./env";

/*
 * V4 beta.1 QA, check 4 (docs/validation/V4_BETA1_QA.md): decisions (approve, reject) and the output are the same across sessions on
 * the REAL database. A decision is kept by rejectionKey (book titles and lines, never the session's book keys), so a project saved in
 * one session and opened in another — where the same database has other keys ("s2:" instead of "s1:") — must show the same
 * suggestions in the same state, and approving the "certain" ones must write the same bytes. Read-only on the database.
 *
 *   OTZARIA_DB=… BETA1_OUT=<folder> npx vitest run --config vitest.validation.config.ts tests/validation/beta1-decisions.test.ts
 */
const OUT = process.env.BETA1_OUT;
const PAIRS: readonly [commentary: string, base: string][] = [
  ["תוספות יום טוב על משנה ברכות", "משנה ברכות"],
  ['רש"י על בראשית', "בראשית"],
];

describe.runIf(DB && OUT)("beta.1 QA: decisions and output across two sessions", () => {
  const before = DB ? fingerprint(DB) : "";
  const report: Record<string, unknown> = {};
  beforeAll(() => mkdirSync(OUT!, { recursive: true }));
  afterAll(() => {
    writeFileSync(join(OUT!, "decisions.json"), JSON.stringify(report, null, 1));
    if (DB) expect(fingerprint(DB)).toBe(before);
  });

  /** a session: a new registry and store; `decoys` text files are opened first, so the database gets a higher source id */
  async function session(decoys: number) {
    const reg = new SourceRegistry();
    const saved: { name: string; data: Uint8Array | string }[] = [];
    const store = new AppStore(registryService(reg), { save: (name, data) => void saved.push({ name, data }) }, loadPreferences(null));
    for (let i = 0; i < decoys; i++) await store.openFiles([{ path: `decoy${i}.txt`, blob: new Blob([`<h1>decoy${i}</h1>\nשורה`]) }]);
    await store.openFiles([{ path: "seforim.db", blob: await fileBlob(DB!) }]);
    const key = (title: string) => [...store.books.value.values()].find((b) => b.title === title && b.origin !== "personal")!.key;
    return { store, saved, key };
  }
  /** what the export would write and what it holds back, without any session key (titles and lines only) */
  const exportOf = async (store: AppStore, purpose: "private" | "submission") => {
    store.exportPurpose.value = purpose;
    const plan = (await store.exchange.prepareExport())!;
    const at = (e: { book: { title: string }; line: number; end?: number }) => `${e.book.title}#${e.line}${e.end !== undefined ? `-${e.end}` : ""}`;
    const sig = (l: { source: { book: { title: string }; line: number; end?: number }; target: { book: { title: string }; line: number; end?: number } }) => `${at(l.source)}>${at(l.target)}`;
    return {
      files: plan.files.map((f) => ({ name: f.name, text: f.text, records: f.records })),
      held: plan.heldBack.map((h) => `${sig(h.link)} ${h.problems.map((p) => p.code).sort().join("+")}`).sort(),
      counts: plan.counts,
    };
  };

  for (const [commentary, base] of PAIRS)
    it(`${commentary} → ${base}`, async () => {
      const A = await session(0);
      const [cA, bA] = [A.key(commentary), A.key(base)];
      const rows: Record<string, unknown> = { commentary, base, sessionAKeys: [cA, bA] };
      report[commentary] = rows;

      for (const engine of ["headings", "dibur-hamatchil"] as const) {
        // 1. the same session, run twice: the same suggestions, byte for byte
        expect(await A.store.suggestions.runEngine(engine, cA, bA)).toBe(true);
        const first = JSON.stringify(A.store.suggestions.run.value!.result.suggestions);
        expect(await A.store.suggestions.runEngine(engine, cA, bA)).toBe(true);
        const second = JSON.stringify(A.store.suggestions.run.value!.result.suggestions);
        rows[`${engine}:twiceInOneSession`] = first === second ? "identical" : "DIFFERENT";
        expect(second).toBe(first);

        // 2. decide: reject 15 and approve 15 (picked evenly), save the project
        const all = A.store.suggestions.run.value!.result.suggestions;
        const step = Math.max(1, Math.floor(all.length / 30));
        const picked = all.filter((_, i) => i % step === 0).slice(0, 30);
        const toReject = picked.filter((_, i) => i % 2 === 0);
        const toApprove = picked.filter((_, i) => i % 2 === 1);
        A.store.suggestions.reject(toReject.map((s) => s.id));
        A.store.suggestions.approve(toApprove.map((s) => s.id));
        const stateA = A.store.suggestions.state.value;
        rows[`${engine}:decidedInA`] = { suggestions: all.length, rejected: toReject.length, approved: toApprove.length, rejectedHold: toReject.every((s) => stateA.get(s.id) === "rejected") };
        const project = A.store.projectText();
        const keysA = new Map(all.map((s) => [rejectionKey(s), s.id]));

        // 3. another session: the database has other keys; the project is opened, the engine run again
        const B = await session(1);
        const [cB, bB] = [B.key(commentary), B.key(base)];
        rows[`${engine}:sessionBKeys`] = [cB, bB];
        expect([cB, bB]).not.toEqual([cA, bA]);
        B.store.openProject("p.otzlinker.json", project);
        expect(await B.store.suggestions.runEngine(engine, cB, bB)).toBe(true);
        const runB = B.store.suggestions.run.value!.result.suggestions;
        const stateB = B.store.suggestions.state.value;
        const byKeyB = new Map(runB.map((s) => [rejectionKey(s), s]));
        const sameKeys = keysA.size === byKeyB.size && [...keysA.keys()].every((k) => byKeyB.has(k));
        const rejectedStill = toReject.filter((s) => stateB.get(byKeyB.get(rejectionKey(s))!.id) === "rejected").length;
        const approvedStill = toApprove.filter((s) => ["approved", "exists"].includes(stateB.get(byKeyB.get(rejectionKey(s))!.id) ?? "")).length;
        const otherRejected = runB.filter((s) => stateB.get(s.id) === "rejected").length;
        rows[`${engine}:openedInB`] = { sameSuggestionKeys: sameKeys, runB: runB.length, rejectedKept: `${rejectedStill}/${toReject.length}`, approvedKept: `${approvedStill}/${toApprove.length}`, rejectedInBTotal: otherRejected };
        expect(sameKeys).toBe(true);
        expect(rejectedStill).toBe(toReject.length);
        expect(approvedStill).toBe(toApprove.length);
        expect(otherRejected).toBe(toReject.length);

        // 4. approve every "certain" in each session: the same export, byte for byte (the session keys differ, the output must not)
        A.store.suggestions.approve(A.store.suggestions.pendingAtLeast("certain"));
        B.store.suggestions.approve(B.store.suggestions.pendingAtLeast("certain"));
        for (const purpose of ["private", "submission"] as const) {
          const [ea, eb] = [await exportOf(A.store, purpose), await exportOf(B.store, purpose)];
          const same = JSON.stringify(ea) === JSON.stringify(eb);
          rows[`${engine}:export:${purpose}`] = { filesA: ea.files.map((f) => `${f.name} ${f.records}`), filesB: eb.files.map((f) => `${f.name} ${f.records}`), heldA: ea.held.length, heldB: eb.held.length, counts: ea.counts, identical: same };
          expect(same).toBe(true);
        }
        // undo everything in both, for the next engine
        A.store.goToHistory(0);
      }
    }, 3_600_000);

  /**
   * The same two-session check on a pair the database does NOT link: the library's two text files, opened as a user drops them. Here
   * the approved links are new, so the export has files, and the two sessions' files must be byte-identical.
   */
  it.runIf(LIBRARY)("library text files (no links in any database): the same approvals write the same bytes in two sessions", async () => {
    const wanted = ["המאיר לארץ על ארצות החיים.txt", "ארצות החיים.txt"];
    const files = gitFiles(LIBRARY!, (p) => p.startsWith("pninimToOtzaria/") && wanted.some((w) => p.endsWith(`/${w}`)));
    expect(files.length).toBe(2);
    const blobs = [...gitBlobs(LIBRARY!, files)].map(([f, b]) => ({ path: f.path.split("/").at(-1)!, blob: new Blob([new Uint8Array(b)]) }));
    const open = async (decoys: number) => {
      const reg = new SourceRegistry();
      const store = new AppStore(registryService(reg), { save: () => undefined }, loadPreferences(null));
      for (let i = 0; i < decoys; i++) await store.openFiles([{ path: `decoy${i}.txt`, blob: new Blob([`<h1>decoy${i}</h1>\nשורה`]) }]);
      await store.openFiles(blobs);
      const key = (t: string) => [...store.books.value.values()].find((b) => b.title === t)!.key;
      return { store, key };
    };
    const rows: Record<string, unknown> = {};
    report["libraryText"] = rows;
    for (const engine of ["headings", "dibur-hamatchil"] as const) {
      const A = await open(0);
      const B = await open(2);
      const [cA, bA, cB, bB] = [A.key("המאיר לארץ על ארצות החיים"), A.key("ארצות החיים"), B.key("המאיר לארץ על ארצות החיים"), B.key("ארצות החיים")];
      expect([cA, bA]).not.toEqual([cB, bB]);
      for (const x of [[A, cA, bA], [B, cB, bB]] as const) expect(await x[0].store.suggestions.runEngine(engine, x[1], x[2])).toBe(true);
      const runA = A.store.suggestions.run.value!.result.suggestions;
      const runB = B.store.suggestions.run.value!.result.suggestions;
      const strip = (list: typeof runA) => list.map((s) => ({ ...s, id: undefined, source: { ...s.source, book: s.source.book.title }, target: { ...s.target, book: s.target.book.title }, alternatives: s.alternatives.map((a) => ({ ...a, target: { ...a.target, book: a.target.book.title } })) }));
      const sameRun = JSON.stringify(strip(runA)) === JSON.stringify(strip(runB));
      for (const x of [A, B]) x.store.suggestions.approve(x.store.suggestions.pendingAtLeast("high"));
      const out: Record<string, unknown> = { suggestions: runA.length, sameSuggestionsExceptSessionKeys: sameRun };
      for (const purpose of ["private", "submission"] as const) {
        const [ea, eb] = [await exportOf(A.store, purpose), await exportOf(B.store, purpose)];
        out[purpose] = { files: ea.files.map((f) => `${f.name} ${f.records}`), held: ea.held.length, heldSample: ea.held.slice(0, 3), counts: ea.counts, certainApproved: A.store.suggestions.counts.value, identical: JSON.stringify(ea) === JSON.stringify(eb) };
        rows[engine] = out;
        writeFileSync(join(OUT!, "decisions.json"), JSON.stringify(report, null, 1));
        expect(JSON.stringify(ea)).toBe(JSON.stringify(eb));
        if (purpose === "private") expect(ea.files.length).toBeGreaterThan(0);
      }
      rows[engine] = out;
      expect(sameRun).toBe(true);
    }
  }, 1_200_000);
});
