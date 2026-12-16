import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { inlineLinkerWritten } from "../../../src/formats/links-json/export";
import { SourceRegistry } from "../../../src/sources/registry";
import { loadPreferences } from "../../../src/state/preferences";
import { AppStore } from "../../../src/state/store";
import { registryService } from "../../support/books-service";

/*
 * Issue #23, the export gate. "ציטוט בטקסט" (INLINE_LINKER) is a type of Otzaria's DEVELOPMENT builds only (dev, commit 38698a8e); a stable
 * Otzaria (0.9.98.3+809) rejects the whole links file that holds one. So no path of the app may download such a file silently: the library
 * purpose (the default) holds the type back, and the private purpose downloads it only after the user confirms (`exchange.inlineLinkerAck`:
 * the dialog's and the guided flow's checkbox). Over the real Bereshit slice (tests/fixtures/db/seforim-v7-mini.db), as citations-chain.test.ts.
 */
const DB = { path: "seforim.db", blob: new Blob([readFileSync("tests/fixtures/db/seforim-v7-mini.db")]) };
const LINES = ["<h1>ספר דוגמה</h1>", "כמו שנאמר (בראשית א, א) בפסוק הראשון ובעוד מקום", "וכן מבואר בבראשית א ב בהמשך הדברים", "שורה בלי הפניה לשום מקום, רק מילים רגילות של הסבר"];
const COMMENTARY = { path: "ספר דוגמה.txt", blob: new Blob([strToU8(LINES.join("\n"))]) };

async function project(citationType: "reference" | "inline-linker") {
  const saved: { name: string; data: Uint8Array | string }[] = [];
  const store = new AppStore(registryService(new SourceRegistry()), { save: (name, data) => saved.push({ name, data }) }, loadPreferences(null));
  await store.openFiles([DB, COMMENTARY]);
  const key = [...store.books.value.values()].find((b) => b.title === "ספר דוגמה")!.key;
  expect(await store.suggestions.runCitations(key, { citationType })).toBe(true);
  store.suggestions.approve(store.suggestions.run.value!.result.suggestions.filter((s) => s.confidence === "certain" || s.confidence === "high").map((s) => s.id));
  return { store, saved };
}
const errorNotices = (store: AppStore) => store.notices.value.filter((n) => n.kind === "error").map((n) => n.text);

describe("the defaults never write INLINE_LINKER", () => {
  it("a new project exports for the library, and the library holds the type back: no file, every link with its reason", async () => {
    const { store, saved } = await project("inline-linker");
    expect(store.exportPurpose.value).toBe("submission");
    const plan = (await store.exchange.prepareExport())!;
    expect(inlineLinkerWritten(plan)).toEqual([]);
    expect(plan.files).toEqual([]);
    expect(plan.heldBack.length).toBeGreaterThan(0);
    expect(plan.heldBack.every((h) => h.problems.some((p) => p.code === "export/inline-linker-private-only" && p.severity === "error"))).toBe(true);
    // nothing to download, and the button's action says so instead of downloading anything
    expect(store.exchange.saveExport(plan)).toBe(false);
    expect(saved).toEqual([]);
  });

  it("an ordinary reference export needs no confirmation: it downloads at once", async () => {
    const { store, saved } = await project("reference");
    store.exportPurpose.value = "private";
    const plan = (await store.exchange.prepareExport())!;
    expect(inlineLinkerWritten(plan)).toEqual([]);
    expect(store.exchange.saveExport(plan)).toBe(true);
    expect(saved).toHaveLength(1);
  });
});

describe("a private export that writes INLINE_LINKER is downloaded only after the user confirms", () => {
  it("without the confirmation nothing is downloaded, and the notice says why and names the stable version", async () => {
    const { store, saved } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const plan = (await store.exchange.prepareExport())!;
    expect(inlineLinkerWritten(plan).length).toBeGreaterThan(0);
    expect(store.exchange.inlineLinkerAck.value).toBe(false);
    expect(store.exchange.saveExport(plan)).toBe(false);
    expect(saved).toEqual([]);
    const text = errorNotices(store).join("\n");
    expect(text).toContain("ציטוט בטקסט");
    expect(text).toContain("0.9.98.3+809");
    expect(text).toContain("לא ירדו");
  });

  it("with the confirmation it downloads the same file the plan holds", async () => {
    const { store, saved } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const plan = (await store.exchange.prepareExport())!;
    store.exchange.inlineLinkerAck.value = true;
    expect(store.exchange.saveExport(plan)).toBe(true);
    expect(saved.at(-1)!.data).toBe(plan.files[0]!.text);
  });

  it("the confirmation belongs to one plan: a new check (a changed purpose, a changed link) takes it back", async () => {
    const { store, saved } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const first = (await store.exchange.prepareExport())!;
    store.exchange.inlineLinkerAck.value = true;
    await store.exchange.prepareExport();
    expect(store.exchange.inlineLinkerAck.value).toBe(false);
    expect(store.exchange.saveExport(first)).toBe(false);
    expect(saved).toEqual([]);
  });

  it("a Sefaria CSV carries no such type, so the CSV needs no confirmation and holds none of these links", async () => {
    const { store, saved } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const plan = (await store.exchange.prepareExport())!;
    const csv = (await store.exchange.prepareSefariaCsv(plan))!;
    expect(csv.every((f) => !f.text.includes("INLINE_LINKER"))).toBe(true);
    if (csv.length) expect(store.exchange.saveExport(plan, csv)).toBe(true);
    else expect(store.exchange.saveExport(plan, csv)).toBe(false);
    expect(saved.every((s) => !String(s.data).includes("INLINE_LINKER"))).toBe(true);
  });

  it("the export report (_report.txt) carries the version warning, with the file and its count", async () => {
    const { store } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const plan = (await store.exchange.prepareExport())!;
    const report = store.exchange.exportReport(plan);
    expect(report).toContain("אזהרה: ציטוט בטקסט תלוי בגרסת אוצריא");
    expect(report).toContain("0.9.98.3+809");
    expect(report).toContain(`links/${plan.files[0]!.name}: ${inlineLinkerWritten(plan).length.toLocaleString("he")} רשומות "ציטוט בטקסט"`);
    // an ordinary reference export has no such section
    const ref = await project("reference");
    ref.store.exportPurpose.value = "private";
    expect(ref.store.exchange.exportReport((await ref.store.exchange.prepareExport())!)).not.toContain("ציטוט בטקסט תלוי בגרסת אוצריא");
  });
});

describe("the guided flow's download asks for it too", () => {
  it("download() returns false and says nothing was downloaded until the confirmation is given", async () => {
    const { store, saved } = await project("inline-linker");
    store.exportPurpose.value = "private";
    const g = store.guided;
    await g.check();
    expect(g.bundle.value).not.toBeNull();
    expect(g.stale.value).toBe(false);
    expect(g.download()).toBe(false);
    expect(saved).toEqual([]);
    expect(g.downloaded.value).toBeNull();
    store.exchange.inlineLinkerAck.value = true;
    expect(g.download()).toBe(true);
    expect(saved).toHaveLength(1);
    expect(g.downloaded.value).not.toBeNull();
  });
});
