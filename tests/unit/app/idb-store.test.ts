import { afterEach, describe, expect, it } from "vitest";
import { COMPRESS_FROM, idbStore } from "../../../src/app/idb-store";

/*
 * #42 C30 (V7 §1.2): the autosave's IndexedDB. A failed open used to stay cached — one failure (a
 * blocked upgrade, a busy disk) stopped every autosave until the page was refreshed — and `onblocked`
 * was not handled, so the open could wait forever.
 *
 * A minimal in-memory IndexedDB, only what idb-store uses: open (with a scripted outcome per call),
 * one object store, get/put/delete/getAllKeys.
 */
type Outcome = "ok" | "error" | "blocked";
/**
 * `commits` scripts what the browser does when a read-write transaction ends, one entry per transaction: "ok" (the default), or
 * "abort" (the quota is exceeded or the disk fails when the transaction commits: the request had already said "success").
 * A write changes the data only when its transaction commits, as in a browser.
 */
function fakeIndexedDB(outcomes: Outcome[], commits: ("ok" | "abort")[] = []) {
  const data = new Map<string, unknown>();
  let opens = 0;
  let writes = 0;
  const db = {
    onversionchange: null as null | (() => void),
    onclose: null as null | (() => void),
    close() {},
    transaction: (_store: string, mode: string) => {
      const pending: (() => void)[] = [];
      const tx: { oncomplete?: () => void; onabort?: () => void; onerror?: () => void; error?: Error | null; objectStore: () => unknown } = {
        error: null,
        objectStore: () => ({
          get: (k: string) => request(() => data.get(k)),
          put: (v: unknown, k: string) => request(() => void pending.push(() => data.set(k, v))),
          delete: (k: string) => request(() => void pending.push(() => data.delete(k))),
          getAllKeys: () => request(() => [...data.keys()]),
        }),
      };
      const request = <T>(run: () => T) => {
        const req: { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void } = {};
        queueMicrotask(() => {
          req.result = run();
          req.onsuccess?.();
          // the transaction ends a moment after its last request
          setTimeout(() => {
            if (mode === "readwrite" && (commits[writes++] ?? "ok") === "abort") return (tx.error = new Error("QuotaExceededError")), tx.onabort?.();
            pending.forEach((apply) => apply());
            tx.oncomplete?.();
          }, 0);
        });
        return req;
      };
      return tx;
    },
  };
  const factory = {
    open() {
      const outcome = outcomes[opens++] ?? "ok";
      const req: { result?: typeof db; error?: Error; onsuccess?: () => void; onerror?: () => void; onblocked?: () => void; onupgradeneeded?: () => void } = {};
      queueMicrotask(() => {
        if (outcome === "error") return (req.error = new Error("UnknownError")), req.onerror?.();
        if (outcome === "blocked") return req.onblocked?.(); // and never anything else
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { factory, data, opens: () => opens };
}

const g = globalThis as { indexedDB?: unknown };
afterEach(() => void delete g.indexedDB);

describe("idbStore (C30)", () => {
  it("a failed open is not remembered: the next call opens again", async () => {
    const fake = fakeIndexedDB(["error", "ok"]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    await expect(kv.set("a", "1")).rejects.toThrow();
    await kv.set("a", "2");
    expect(fake.data.get("a")).toBe("2");
    expect(fake.opens()).toBe(2);
  });

  it("an open blocked by another window fails instead of waiting forever, and is tried again", async () => {
    const fake = fakeIndexedDB(["blocked", "ok"]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    await expect(kv.get("a")).rejects.toThrow();
    await kv.set("a", "x");
    expect(await kv.get("a")).toBe("x");
  });

  it("a write is done when its transaction commits, not when its request succeeds: a commit that fails rejects, and nothing was stored", async () => {
    const fake = fakeIndexedDB([], ["abort", "ok", "abort"]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    await expect(kv.set("a", "1")).rejects.toThrow(/Quota/);
    expect(fake.data.has("a")).toBe(false);
    await kv.set("a", "2");
    expect(fake.data.get("a")).toBe("2");
    await expect(kv.delete("a")).rejects.toThrow(/Quota/); // a delete that did not commit is no delete
    expect(fake.data.get("a")).toBe("2");
  });

  it("lists its keys (the autosave finds what closed windows left)", async () => {
    const fake = fakeIndexedDB([]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    await kv.set("autosave:v1:w:a", "1");
    await kv.set("autosave:v1:w:b", "2");
    expect((await kv.keys!()).sort()).toEqual(["autosave:v1:w:a", "autosave:v1:w:b"]);
  });
});

describe("idbStore: a big value is kept compressed (#42 C5)", () => {
  const big = (n: number, mark = "") => mark + JSON.stringify(Array.from({ length: n }, (_, i) => ({ heRef_2: `המאיר לארץ על ארצות החיים ${i} 😀`, line_index_2: i })));

  it("stored as a gzip Blob far smaller than the text, and read back exactly; a small value stays a string", async () => {
    const fake = fakeIndexedDB([]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    const text = big(40_000);
    expect(text.length).toBeGreaterThan(COMPRESS_FROM);
    await kv.set("autosave:v1", text);
    const stored = fake.data.get("autosave:v1");
    expect(stored).toBeInstanceOf(Blob);
    expect((stored as Blob).size).toBeLessThan(text.length / 5);
    expect(await kv.get("autosave:v1")).toBe(text);
    await kv.set("small", "abc");
    expect(fake.data.get("small")).toBe("abc");
    // a value written before this change (a string) is read as it is
    fake.data.set("old", text);
    expect(await kv.get("old")).toBe(text);
  }, 60_000);

  it("the text is encoded in slices, with other tasks running between them", async () => {
    const fake = fakeIndexedDB([]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    let turns = 0;
    let running = true;
    const tick = () => {
      turns++;
      if (running) setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
    await kv.set("k", big(80_000)); // ~5M characters: about ten slices
    running = false;
    expect(turns).toBeGreaterThanOrEqual(3);
  }, 60_000);

  it("writes of one key land in the order they were asked for (a slow compressed write never overwrites a later one)", async () => {
    const fake = fakeIndexedDB([]);
    g.indexedDB = fake.factory;
    const kv = idbStore();
    const first = big(40_000, "1");
    const a = kv.set("k", first);
    const b = kv.set("k", "small and later");
    await Promise.all([a, b]);
    expect(await kv.get("k")).toBe("small and later");
    const c = kv.set("k", first);
    const d = kv.delete("k");
    await Promise.all([c, d]);
    expect(fake.data.has("k")).toBe(false);
  }, 60_000);
});
