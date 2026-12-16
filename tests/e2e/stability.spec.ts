import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { distUrl, watchPage } from "./helpers";

/*
 * Final stabilisation round, in the built single file with real tabs, IndexedDB and Web Locks:
 *  - a tab that is closed a moment after an edit still has that edit offered by the next tab (a renderer crash cannot be
 *    scripted here: Page.crash takes the whole Playwright browser context with it, so a crash is covered by autosave-tabs.spec.ts,
 *    which loses a tab without any clean-up, and by the unit tests of the recovery queue);
 *  - a damaged project file never replaces or damages the work that is open.
 */
type Notice = { id: number; kind: string; text: string; details?: string[] };
type Linker = {
  openFiles(f: { path: string; blob: Blob }[]): Promise<void>;
  allLinks: { value: unknown[] };
  autosave: { value: string };
  linkState: { value: { undo: unknown[]; revision: number; links: Map<string, unknown> } };
  notices: { value: Notice[] };
};
const linker = (page: Page) => page.evaluateHandle(() => (globalThis as unknown as { __linker: Linker }).__linker);

async function started(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  watchPage(page);
  await page.goto(distUrl);
  // the app started (its self-check ran) and the autosave runs (src/app/autosave-window.ts takes a moment) before anything is opened
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.engine ?? null)).not.toBeNull();
  await page.waitForTimeout(500);
  return page;
}

/** opens a library links file of `n` records for the book `title`: n links, no books needed */
const openLinks = (page: Page, title: string, n: number) =>
  page.evaluate(
    async ([title, n]) => {
      const records = Array.from({ length: n as number }, (_, i) => ({ line_index_1: i + 2, heRef_2: "בראשית א", path_2: "בראשית.txt", line_index_2: i + 3, "Conection Type": "commentary" }));
      const store = (globalThis as unknown as { __linker: Linker }).__linker;
      await store.openFiles([{ path: `${title}_links.json`, blob: new Blob([JSON.stringify(records)]) }]);
    },
    [title, n] as const,
  );

/** a file given to the tool as a dropped or chosen file is (store.openFiles detects a project by its content) */
const openBlob = (page: Page, path: string, text: string) =>
  page.evaluate(([path, text]) => (globalThis as unknown as { __linker: Linker }).__linker.openFiles([{ path: path as string, blob: new Blob([text as string]) }]), [path, text] as const);

const linkCount = (page: Page) => page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.allLinks.value.length);
const autosave = (page: Page) => page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.autosave.value);

/** a closed tab's Web Lock is released a moment later; a window that starts before that sees the tab as open and leaves its key alone */
async function waitLocksReleased(other: Page, open: number) {
  const held = () => other.evaluate(async () => ((await (navigator as unknown as { locks: { query(): Promise<{ held: { name: string }[] }> } }).locks.query()).held ?? []).filter((l) => l.name.startsWith("otzaria-linker:window:")).length);
  await expect.poll(held, { timeout: 15_000 }).toBe(open);
}

test("a tab closed right after an edit: the next tab is offered that edit too (not only what was saved a moment before)", async ({ context, browserName }) => {
  // Measured with a bare IndexedDB probe (a transaction started in the pagehide handler of a tab that is then closed): Chrome and Edge
  // commit it when the tab is closed, Playwright's Firefox does not (nor does either browser when the page navigates away, a refresh
  // included). Playwright's page.close() in Firefox may not run the page's unload at all, so this is not a verdict on a real
  // Firefox tab; whether a browser keeps the write of a closing page is up to the browser. What the tool guarantees is that it
  // never reports such a write as saved: a write counts only when its transaction commits (src/app/idb-store.ts), and the test
  // below this one runs in all three browsers. docs/USER_GUIDE.md §11 and the release notes say so.
  test.skip(browserName === "firefox", "Firefox does not commit an IndexedDB write started while the tab closes (probe, final stabilisation round)");
  const watcher = await started(context);
  const a = await started(context);
  await openLinks(a, "פירוש א", 5);
  await expect.poll(() => autosave(a), { timeout: 15_000 }).toBe("saved");
  // a second edit, and the tab goes at once: the browser autosave waits a moment after an edit (state/store.ts startAutosave)
  await openLinks(a, "פירוש ב", 4);
  expect(await linkCount(a)).toBe(9);
  expect(await autosave(a)).toBe("pending");
  await a.close();
  await waitLocksReleased(watcher, 1);

  const c = await context.newPage();
  watchPage(c);
  await c.goto(distUrl);
  await expect(c.locator(".recovery", { hasText: "עבודה שלא נשמרה" })).toContainText("9 קישורים");
});

test("a write the browser's storage cannot commit is reported as failed, never as saved (real IndexedDB)", async ({ page }) => {
  const seen = watchPage(page);
  await page.goto(distUrl);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.engine ?? null)).not.toBeNull();
  await page.waitForTimeout(500);
  // the request of every put is accepted, and the transaction is then aborted: what a full disk or a quota error does at commit time
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
      const req = put.apply(this, args);
      req.addEventListener("success", () => this.transaction.abort());
      return req;
    };
  });
  await openLinks(page, "פירוש א", 5);
  await expect.poll(() => autosave(page), { timeout: 15_000 }).toBe("failed");
  expect(await page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.notices.value.some((n) => n.kind === "warning" && n.text.includes("השמירה האוטומטית")))).toBe(true);
  expect(seen.external).toEqual([]);
});

/* ---------------- a damaged project file ---------------- */

const project = (over: Record<string, unknown> = {}) => ({ format: "otzaria-linker-project", version: 1, savedAt: "2026-11-01T10:00:00.000Z", app: "4.0.0", sources: [], links: [], rejectedSuggestions: [], view: { source: null, target: null }, ...over });
const goodLink = (i: number) => ({
  id: `u:good:${i}`, status: "new", provenance: "user", declaredType: "commentary", heRef2: "בראשית א",
  source: { book: { title: "פירוש", origin: "personal" }, line: i + 1 },
  target: { book: { title: "בראשית", origin: "otzaria" }, line: i + 2 },
});
const DAMAGED: { name: string; text: string; says: RegExp }[] = [
  { name: "empty file", text: "", says: /הקובץ ריק/ },
  { name: "cut in the middle (a half-written download)", text: JSON.stringify(project({ links: [goodLink(1), goodLink(2)] })).slice(0, 180), says: /JSON תקין/ },
  { name: "binary garbage", text: "\u0000\u0001\u0002PK\u0003\u0004 not json at all", says: /קובץ בינארי/ },
  { name: "another tool's JSON", text: JSON.stringify({ hello: "world", links: [1, 2, 3] }), says: /שאין בו רשומות קישורים/ },
  { name: "a newer version", text: JSON.stringify(project({ version: 99, links: [goodLink(1)] })), says: /גרסה חדשה יותר/ },
  { name: "no list of links", text: JSON.stringify(project({ links: "nope" })), says: /חסרה רשימת הקישורים/ },
];

test("a damaged project file is refused with what to do, and the open work stays exactly as it was", async ({ page }) => {
  const seen = watchPage(page);
  await page.goto(distUrl);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.engine ?? null)).not.toBeNull();
  await openLinks(page, "פירוש", 3);
  const before = await page.evaluate(() => JSON.stringify([...(globalThis as unknown as { __linker: Linker }).__linker.linkState.value.links]));
  const steps = await page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.linkState.value.undo.length);
  for (const bad of DAMAGED) {
    // by id, not by position: the tool keeps the last six notices and a success notice closes itself, so an index into the list moves
    const known = await page.evaluate(() => Math.max(0, ...(globalThis as unknown as { __linker: Linker }).__linker.notices.value.map((x) => x.id)));
    await openBlob(page, "פרויקט.otzlinker.json", bad.text);
    // what the user is told: every notice this file raised, with its details
    const told = async () =>
      (await page.evaluate((n) => (globalThis as unknown as { __linker: Linker }).__linker.notices.value.filter((x) => x.id > n).map((x) => ({ kind: x.kind, text: [x.text, ...(x.details ?? [])].join(" | ") })), known)) as { kind: string; text: string }[];
    await expect.poll(async () => (await told()).map((x) => x.text).join("\n"), { message: bad.name }).toMatch(bad.says);
    const notices = await told();
    expect(notices.map((n) => n.kind), bad.name).not.toContain("success");
    // nothing changed: the same links, and no new history entry
    expect(await page.evaluate(() => JSON.stringify([...(globalThis as unknown as { __linker: Linker }).__linker.linkState.value.links])), bad.name).toBe(before);
    expect(await page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.linkState.value.undo.length), bad.name).toBe(steps);
  }
  expect(seen.external).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("a project with some damaged links opens with the good ones, and says how many were skipped", async ({ page }) => {
  const seen = watchPage(page);
  await page.goto(distUrl);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.engine ?? null)).not.toBeNull();
  const links = [goodLink(1), { id: "broken", status: "new" }, goodLink(2), { ...goodLink(3), source: { book: { title: "פירוש" }, line: -4 } }, null, 7, goodLink(4)];
  await openBlob(page, "פרויקט.otzlinker.json", JSON.stringify(project({ links })));
  await expect.poll(() => linkCount(page)).toBe(3);
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __linker: Linker }).__linker.notices.value.map((n) => n.text).join("\n"))).toContain("4 רשומות פגומות בפרויקט דולגו");
  expect(seen.errors).toEqual([]);
});
