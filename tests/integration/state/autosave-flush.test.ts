import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreferences } from "../../../src/state/preferences";
import type { BooksService, KeyValueStore } from "../../../src/state/services";
import { AppStore } from "../../../src/state/store";
import { syntheticLinksFile, SYNTH_SOURCE } from "../../support/synthetic-links";

/*
 * Final stabilisation round: the autosave waits a moment after an edit (a debounce, then an idle moment of the page). A tab that
 * is closed, or sent to the background and killed, inside that moment lost the edit without a word — the next start offered
 * the work as it was before the last change(s). The page now writes at once when it is hidden or going away (visibilitychange to
 * "hidden", pagehide), if a write is waiting.
 */
afterEach(() => vi.unstubAllGlobals());
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** the page's event targets, scripted: what the autosave listens to is fired by hand */
function page() {
  const handlers = new Map<string, Set<() => void>>();
  const add = (type: string, fn: () => void) => void (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(fn);
  const remove = (type: string, fn: () => void) => void handlers.get(type)?.delete(fn);
  const doc = { visibilityState: "visible", addEventListener: add, removeEventListener: remove };
  vi.stubGlobal("addEventListener", add);
  vi.stubGlobal("removeEventListener", remove);
  vi.stubGlobal("document", doc);
  return { fire: (type: string) => handlers.get(type)?.forEach((fn) => fn()), doc, listeners: () => [...handlers.values()].reduce((n, s) => n + s.size, 0) };
}

const newStore = () => new AppStore({} as BooksService, { save: () => {} }, loadPreferences(null));
const memKv = () => {
  const writes: string[] = [];
  const kv: KeyValueStore = { get: async () => null, set: async (k, v) => void writes.push(`${k}:${JSON.parse(v).links.length}`), delete: async () => {} };
  return { writes, kv };
};

describe("the autosave of a page that is going away", () => {
  it("pagehide writes the edit that was still waiting for its delay", async () => {
    const p = page();
    const store = newStore();
    const { writes, kv } = memKv();
    const stop = store.startAutosave(kv, 60_000); // the delay is a minute: without a flush nothing is written in this test
    await tick();
    store.exchange.importLinksFile(`${SYNTH_SOURCE}_links.json`, syntheticLinksFile(3));
    await tick();
    expect(writes).toEqual([]);
    expect(store.autosave.value).toBe("pending");
    p.fire("pagehide");
    await tick();
    expect(writes).toEqual(["autosave:v1:3"]);
    expect(store.autosave.value).toBe("saved");
    stop();
  });

  it("a tab sent to the background writes too, once; coming back writes nothing; a second flush has nothing to write", async () => {
    const p = page();
    const store = newStore();
    const { writes, kv } = memKv();
    const stop = store.startAutosave(kv, 60_000);
    await tick();
    store.exchange.importLinksFile(`${SYNTH_SOURCE}_links.json`, syntheticLinksFile(2));
    await tick();
    p.doc.visibilityState = "visible";
    p.fire("visibilitychange"); // not hidden: nothing to do yet
    await tick();
    expect(writes).toEqual([]);
    p.doc.visibilityState = "hidden";
    p.fire("visibilitychange");
    p.fire("pagehide"); // closing a hidden tab fires both
    await tick();
    expect(writes).toEqual(["autosave:v1:2"]);
    p.doc.visibilityState = "visible";
    p.fire("visibilitychange");
    await tick();
    expect(writes).toEqual(["autosave:v1:2"]);
    stop();
  });

  it("the newest state is what a flush writes, and the waiting timer does not write it a second time", async () => {
    const p = page();
    const store = newStore();
    const { writes, kv } = memKv();
    const stop = store.startAutosave(kv, 30);
    await tick();
    store.exchange.importLinksFile(`${SYNTH_SOURCE}_links.json`, syntheticLinksFile(3));
    store.exchange.importLinksFile(`ספר אחר_links.json`, syntheticLinksFile(2));
    await tick(1);
    p.fire("pagehide");
    await tick(80);
    expect(writes).toEqual(["autosave:v1:5"]);
    stop();
  });

  it("stopping the autosave removes the page's listeners", async () => {
    const p = page();
    const store = newStore();
    const { kv } = memKv();
    const stop = store.startAutosave(kv, 60_000);
    expect(p.listeners()).toBeGreaterThan(0);
    stop();
    expect(p.listeners()).toBe(0);
  });
});
