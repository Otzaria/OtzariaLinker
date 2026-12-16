import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { SourceRegistry } from "../../../src/sources/registry";
import { loadPreferences } from "../../../src/state/preferences";
import { AppStore } from "../../../src/state/store";
import { registryService } from "../../support/books-service";

/*
 * Final stabilisation round (undo/redo of EVERY kind of user action): one project is built action by action, and after each
 * action the whole saved state — links, alt_toc, library-file records, rejections, removed books — is compared with what it was:
 * undo restores it exactly, redo gives the action's result exactly, and the action is ONE history entry (architecture rule 2.5).
 * At the end the whole history is walked back to the empty project and forward again. A silent wrong state after an undo (a link
 * left behind, a rejection forgotten, a library file record kept) is what this is for.
 */
const DB = { path: "seforim.db", blob: new Blob([readFileSync("tests/fixtures/db/seforim-v7-mini.db")]) };
const txt = (path: string, lines: string[]) => ({ path, blob: new Blob([strToU8(lines.join("\n"))]) });
const BASE = ["<h1>ספר ב</h1>", "שורה ב1", "שורה ב2", "שורה ב3", "שורה ב4", "שורה ב5"];
const NOTES = ["<h1>ביאור על ספר ב</h1>", "ביאור 1", "ביאור 2", "ביאור 3", "ביאור 4", "ביאור 5"];
const OTHER = ["<h1>ספר ג</h1>", "שורה ג1", "שורה ג2", "שורה ג3"];
const HEB = ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י"];
const BIUR = txt("ביאור על בראשית.txt", ["<h1>ביאור על בראשית</h1>", "<h2>פרק א</h2>", ...HEB.flatMap((h, i) => [`<h3>פסוק ${h}</h3>`, `ביאור לפסוק ${i + 1}`])]);

const sorted = <T>(m: ReadonlyMap<string, T>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
/** everything a project keeps, as text: equal text = equal state */
const snap = (s: AppStore) => {
  const ls = s.linkState.value;
  return JSON.stringify({ links: sorted(ls.links), altToc: sorted(ls.altToc), files: sorted(ls.files), rejected: [...ls.rejected].sort(), removedBooks: [...ls.removedBooks].sort() });
};

async function opened() {
  const store = new AppStore(registryService(new SourceRegistry()), { save: () => {} }, loadPreferences(null));
  await store.openFiles([DB, BIUR, txt("lib/ספר ב.txt", BASE), txt("lib/ביאור על ספר ב.txt", NOTES), txt("lib/ספר ג.txt", OTHER)]);
  const key = (t: string) => [...store.books.value.values()].find((b) => b.title === t)!.key;
  return { store, key };
}

describe("undo and redo restore the exact state, for every kind of action", () => {
  it("each action is one history entry, undone and redone exactly, and the whole history walks back to empty and forward again", async () => {
    const { store, key } = await opened();
    const empty = snap(store);
    const ledger: string[] = [];
    const ids = (pred: (l: ReturnType<typeof live>[number]) => boolean = () => true) => live().filter(pred).map((l) => l.id);
    function live() {
      return store.allLinks.value.filter((l) => l.status !== "deleted");
    }
    /** runs `act` and checks it: it changed something, it is one history entry, undo and redo are exact */
    async function step(name: string, act: () => unknown | Promise<unknown>) {
      const before = snap(store);
      const steps = store.linkState.value.undo.length;
      await act();
      const after = snap(store);
      expect(after, `${name}: the action changed nothing`).not.toBe(before);
      expect(store.linkState.value.undo.length, `${name}: not exactly one history entry`).toBe(steps + 1);
      store.undo();
      expect(snap(store), `${name}: undo did not restore the state`).toBe(before);
      store.redo();
      expect(snap(store), `${name}: redo did not give the result back`).toBe(after);
      ledger.push(name);
    }

    // an imported sheet: three anchored rows, a pair of identical rows, a row on a line past the end of the base
    await step("import a links sheet", () =>
      store.exchange.importLinksCsv(
        "ביאור על ספר ב_links.csv",
        [
          "line_index_1,heRef_2,path_2,line_index_2,Conection Type,start,end",
          "1,ב,ספר ב.txt,1,commentary,0,3",
          "2,ב,ספר ב.txt,2,commentary,0,3",
          "3,ב,ספר ב.txt,3,commentary,0,3",
          "4,ב,ספר ב.txt,4,reference,,",
          "4,ב,ספר ב.txt,4,reference,,",
        ].join("\n") + "\n",
      ),
    );
    expect(live().length).toBeGreaterThanOrEqual(5);

    // a library links file: its records are "existing", so deleting one marks it for deletion (it does not vanish)
    await step("import a library links file", () =>
      store.exchange.importLinksFile(
        "ספר ג_links.json",
        JSON.stringify([
          { line_index_1: 2, heRef_2: "ספר ב", path_2: "ספר ב.txt", line_index_2: 2, "Conection Type": "reference" },
          { line_index_1: 3, heRef_2: "ספר ב", path_2: "ספר ב.txt", line_index_2: 3, "Conection Type": "reference" },
        ]),
      ),
    );

    // a link by hand
    await step("create a link", () => {
      store.pickLine("source", key("ספר ג"), 1);
      store.pickLine("target", key("ספר ב"), 5);
      store.draftType.value = "reference";
      store.draftTypeTouched.value = true;
      expect(store.createFromDraft()).not.toBeNull();
    });
    const created = ids((l) => l.provenance === "user")[0]!;
    await step("edit a link in the builder", () => {
      store.editInBuilder(created);
      store.pickLine("target", key("ספר ב"), 4);
      expect(store.createFromDraft()).not.toBeNull();
    });
    store.clearPicks();

    await step("change the type of links", () => store.setType(ids((l) => l.provenance === "user" || l.declaredType === "commentary"), "quotation"));
    await step("remove the anchor of a link", () => store.dropAnchors(ids((l) => !!l.anchor).slice(0, 2)));
    await step("delete a user link and an imported one", () => store.deleteLinks([created, ...ids((l) => l.provenance === "file").slice(0, 1)]));
    await step("restore the deleted links", () => store.restoreLinks(store.allLinks.value.filter((l) => l.status === "deleted").map((l) => l.id)));

    // group fixes of the links table
    await step("remove duplicates", () => expect(store.fixes.removeDuplicates(ids())).toBeGreaterThan(0));
    await step("point links at another target book", () => expect(store.fixes.retarget(ids((l) => l.provenance === "import").slice(0, 2), "ספר ג")).toBeGreaterThan(0));

    // alt_toc
    await step("set alt_toc structures", () => store.altToc.set("ספר ב", [{ key: "parts", title: "Parts", heTitle: "חלקים", entries: [{ heTitle: "חלק א", line: 1, level: 1 }] }]));
    await step("change alt_toc structures", () => store.altToc.set("ספר ב", [{ key: "parts", title: "Parts", heTitle: "חלקים", entries: [{ heTitle: "חלק א", line: 1, level: 1 }, { heTitle: "חלק ב", line: 3, level: 1 }] }]));
    await step("import an alt_toc file", () => store.altToc.importFile("ספר ג_alt_toc.json", JSON.stringify([{ key: "x", title: "X", heTitle: "איקס", entries: [{ heTitle: "א", line: 1, level: 1 }] }])));
    await step("drop alt_toc structures", () => store.altToc.drop("ספר ב"));

    // suggestions: approve, reject, take back
    expect(await store.suggestions.runEngine("headings", key("ביאור על בראשית"), key("בראשית"))).toBe(true);
    const [first, second, third] = store.suggestions.pendingAtLeast("certain");
    await step("approve a suggestion", () => store.suggestions.approve([first!]));
    await step("reject a suggestion", () => store.suggestions.reject([second!]));
    await step("approve in bulk", () => expect(store.suggestions.approve([third!])).toBe(1));
    await step("take a decision back", () => store.suggestions.reset([first!, second!]));

    // a book removed from the tool with its links, and brought back
    await step("remove a book with its links", () => expect(store.removeBook(key("ספר ג"))).toBe(true));

    // a project opened over the work
    const text = store.projectText();
    await step("open a saved project over the work", () => {
      store.undo();
      store.undo();
      store.redo();
      store.redo();
      store.openProject("עבודה", JSON.stringify({ ...JSON.parse(text), links: JSON.parse(text).links.slice(0, 2), altToc: [], rejectedSuggestions: [] }));
    });

    // the history walks back to the empty project and forward again, whatever the order the actions were made in
    const final = snap(store);
    const total = store.linkState.value.undo.length;
    expect(total).toBeGreaterThanOrEqual(ledger.length);
    store.goToHistory(0);
    expect(snap(store)).toBe(empty);
    store.goToHistory(total);
    expect(snap(store)).toBe(final);
    // and the middle of the history is reached from either side
    store.goToHistory(Math.floor(total / 2));
    const middle = snap(store);
    store.goToHistory(0);
    store.goToHistory(Math.floor(total / 2));
    expect(snap(store)).toBe(middle);
  });
});
