import { describe, expect, it } from "vitest";
import { SourceRegistry } from "../../../src/sources/registry";
import { loadPreferences } from "../../../src/state/preferences";
import type { KeyValueStore } from "../../../src/state/services";
import { AppStore, type AutosaveWindow } from "../../../src/state/store";
import { registryService } from "../../support/books-service";

/*
 * Final stabilisation round, review of the recovery queue: a copy of the user's work is deleted only after another copy of it was
 * stored. Before, (1) restoring an offer took it out of the queue at once, while the restored project was still waiting for
 * this window's own autosave — a full disk or a tab closed in that moment lost it; (2) the keys of closed windows were deleted one
 * by one while the queue was built, before the queue was written — a failed write of the queue lost them.
 */
const RECOVERED = "autosave:v1:recovered";
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const newStore = () => new AppStore(registryService(new SourceRegistry()), { save: () => {} }, loadPreferences(null));
const links = (title: string, n: number) => ({
  path: `${title}_links.json`,
  blob: new Blob([JSON.stringify(Array.from({ length: n }, (_, i) => ({ line_index_1: i + 2, heRef_2: "בראשית א", path_2: "בראשית.txt", line_index_2: i + 3, "Conection Type": "commentary" })))]),
});
const windowOf = (id: string, live: () => Set<string>): AutosaveWindow => ({ id, live: async () => live() });

/** a store of keys where a write can be made to fail, or to wait, per key; every change is logged in order */
function faultyKv() {
  const mem = new Map<string, string>();
  const log: string[] = [];
  const rules = { failSet: (_k: string) => false, hold: null as null | { key: string; release: () => void; waiting: Promise<void> } };
  const kv: Required<KeyValueStore> = {
    get: async (k) => mem.get(k) ?? null,
    set: async (k, v) => {
      log.push(`set ${k}`);
      if (rules.failSet(k)) throw new Error("QuotaExceededError");
      if (rules.hold && rules.hold.key === k) await rules.hold.waiting;
      mem.set(k, v);
    },
    delete: async (k) => void (log.push(`delete ${k}`), mem.delete(k)),
    keys: async () => [...mem.keys()],
  };
  const holdWrites = (key: string) => {
    let release!: () => void;
    const waiting = new Promise<void>((r) => (release = r));
    rules.hold = { key, release, waiting };
    return release;
  };
  return { mem, kv, log, rules, holdWrites };
}

/** window "a" works on `n` links and is then closed; returns the store the closed window's work sits in */
async function closedWindowWork(kv: Required<KeyValueStore>, n: number) {
  const open = new Set(["a"]);
  const a = newStore();
  a.startAutosave(kv, 0, windowOf("a", () => open));
  await a.openFiles([links("פירוש א", n)]);
  await tick();
  open.delete("a");
  open.add("c");
  return open;
}

const queued = (mem: Map<string, string>) => (JSON.parse(mem.get(RECOVERED) ?? "[]") as string[]).map((t) => (JSON.parse(t) as { links: unknown[] }).links.length);

describe("restoring a recovery offer", () => {
  it("leaves it in the queue until the restored project is stored in this window's own key; a failed store keeps it, and says so", async () => {
    const { mem, kv, rules } = faultyKv();
    const open = await closedWindowWork(kv, 5);
    rules.failSet = (k) => k === "autosave:v1:w:c"; // this window's own key cannot be written
    const c = newStore();
    c.startAutosave(kv, 0, windowOf("c", () => open));
    await tick();
    expect(c.recovery.value?.links).toBe(5);
    c.recovery.value!.restore();
    expect(c.allLinks.value).toHaveLength(5);
    await tick();
    expect(queued(mem)).toEqual([5]); // the only stored copy of the work is still there
    expect(c.autosave.value).toBe("failed");
    expect(c.notices.value.some((n) => n.kind === "warning" && n.text.includes("השמירה האוטומטית"))).toBe(true);
  });

  it("takes it out of the queue only after the restored project was stored", async () => {
    const { mem, kv, holdWrites } = faultyKv();
    const open = await closedWindowWork(kv, 5);
    const release = holdWrites("autosave:v1:w:c"); // the write of this window's key is slow
    const c = newStore();
    c.startAutosave(kv, 0, windowOf("c", () => open));
    await tick();
    c.recovery.value!.restore();
    await tick(60);
    expect(mem.has("autosave:v1:w:c")).toBe(false); // not stored yet
    expect(queued(mem)).toEqual([5]); // so the queue still holds it
    release();
    await tick(60);
    expect(JSON.parse(mem.get("autosave:v1:w:c")!).links).toHaveLength(5);
    expect(mem.has(RECOVERED)).toBe(false); // now it is the stored copy that counts: the queue is empty
  });

  it("the same for the notice's action that brings back the work an opened project replaced", async () => {
    const { mem, kv, rules } = faultyKv();
    const open = new Set(["a"]);
    const a = newStore();
    a.startAutosave(kv, 0, windowOf("a", () => open));
    await a.openFiles([links("פירוש גדול", 30)]);
    await tick();
    const small = newStore();
    await small.openFiles([links("פירוש קטן", 5)]);
    a.openProject("קטן.otzlinker.json", small.projectText());
    await tick();
    expect(queued(mem)).toEqual([30]); // the replaced work is kept in the queue
    const notice = a.notices.value.find((n) => n.action && n.text.includes("30"))!;
    expect(notice).toBeTruthy();
    rules.failSet = (k) => k === "autosave:v1:w:a";
    notice.action!.run();
    expect(a.allLinks.value).toHaveLength(30);
    await tick();
    expect(queued(mem)).toEqual([30]); // still there: the own key could not be written
  });
});

describe("the keys of windows that were closed", () => {
  it("are deleted only after the queue that now holds their work was written; a queue that cannot be written leaves them where they are", async () => {
    const { mem, kv, log, rules } = faultyKv();
    const open = await closedWindowWork(kv, 5);
    expect(mem.has("autosave:v1:w:a")).toBe(true);
    rules.failSet = (k) => k === RECOVERED;
    const c = newStore();
    c.startAutosave(kv, 0, windowOf("c", () => open));
    await tick();
    expect(mem.has("autosave:v1:w:a")).toBe(true); // the work of the closed window is still in its key
    expect(log.filter((e) => e === "delete autosave:v1:w:a")).toEqual([]);
    // and the user is not left with nothing: the work is still offered, and he is told that the browser's storage failed
    expect(c.recovery.value?.links).toBe(5);
    expect(c.notices.value.some((n) => n.kind === "warning" && n.text.includes("רשימת השחזור"))).toBe(true);
    // a later start, when the storage works again, finds it
    rules.failSet = () => false;
    const d = newStore();
    d.startAutosave(kv, 0, windowOf("c", () => open));
    await tick();
    expect(d.recovery.value?.links).toBe(5);
    expect(mem.has("autosave:v1:w:a")).toBe(false);
  });

  it("when the queue is written first, the order is: the queue, then the deletes", async () => {
    const { kv, log } = faultyKv();
    const open = await closedWindowWork(kv, 4);
    log.length = 0;
    const c = newStore();
    c.startAutosave(kv, 0, windowOf("c", () => open));
    await tick();
    expect(log.indexOf(`set ${RECOVERED}`)).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("delete autosave:v1:w:a")).toBeGreaterThan(log.indexOf(`set ${RECOVERED}`));
  });
});
