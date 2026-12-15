import { expect, test, type Locator, type Page } from "@playwright/test";
import { distUrl, watchPage } from "./helpers";

/*
 * Issue #55 ("טקסט מוקטן בבחירה"): clicking a line shrank its text. Root cause: the builder's list of picked books used
 * the bare class `.picked` (font-size: var(--fs-sm)), which also matched the reader's `.ln.picked`. The computed
 * font-size of a line must not change when the line is picked, by mouse or by touch, in every density.
 */
const text = (title: string, lines: string[]) => ({ name: `${title}.txt`, mimeType: "text/plain", buffer: Buffer.from([`<h1>${title}</h1>`, ...lines].join("\n"), "utf8") });
const MAIN = text("ספר הבדיקה", Array.from({ length: 9 }, (_, i) => `שורה מספר ${i + 1} של הספר`));
const NOTES = text("הערות לספר הבדיקה", ["הערה ראשונה", "הערה שנייה"]);

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(distUrl);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "קבצים", exact: true }).click();
  await (await chooser).setFiles([MAIN, NOTES]);
  const books = page.getByRole("region", { name: "קבצים ומסדים" }).locator(".book-list li");
  await books.filter({ hasText: /^ספר הבדיקה/ }).locator('button.side-btn[data-side="source"]').click({ timeout: 30_000 });
  await books.filter({ hasText: "הערות לספר הבדיקה" }).locator('button.side-btn[data-side="target"]').click();
  await expect(page.locator('.reader.source .ln[data-i="8"]')).toHaveCount(1, { timeout: 30_000 });
}

const fontSize = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).fontSize);
const metrics = (loc: Locator) => loc.evaluate((el) => {
  const cs = getComputedStyle(el);
  return { fontSize: cs.fontSize, lineHeight: cs.lineHeight, gap: cs.rowGap, height: Math.round(el.getBoundingClientRect().height) };
});

for (const mode of ["mouse", "touch"] as const) {
  test.describe(`a picked line keeps its size (${mode})`, () => {
    test.use({ hasTouch: mode === "touch" });

    test(`the computed font-size of the line text does not change when the line is picked`, async ({ page }) => {
      const seen = watchPage(page);
      await open(page);
      const src = page.locator(".reader.source");
      const line = src.locator('.ln[data-i="3"]');
      const tx = line.locator(".tx");
      const before = { line: await metrics(line), tx: await metrics(tx), sibling: await fontSize(src.locator('.ln[data-i="4"] .tx')) };
      expect(before.line.fontSize).toBe("17px");

      if (mode === "touch") await tx.tap(); else await tx.click();
      await expect(line).toHaveClass(/picked/);

      const after = { line: await metrics(line), tx: await metrics(tx), sibling: await fontSize(src.locator('.ln[data-i="4"] .tx')) };
      expect(after.line.fontSize).toBe(before.line.fontSize);
      expect(after.tx.fontSize).toBe(before.tx.fontSize);
      expect(after.line.lineHeight).toBe(before.line.lineHeight);
      expect(after.line.gap).toBe(before.line.gap);
      expect(after.line.height).toBe(before.line.height);
      expect(after.sibling).toBe(before.sibling);
      // the target reader is the same component: its picked line must not shrink either
      const tline = page.locator('.reader.target .ln[data-i="1"]');
      const tBefore = await fontSize(tline.locator(".tx"));
      if (mode === "touch") await tline.locator(".tx").tap(); else await tline.locator(".tx").click();
      await expect(tline).toHaveClass(/picked/);
      expect(await fontSize(tline.locator(".tx"))).toBe(tBefore);
      expect(seen.external).toEqual([]);
      expect(seen.errors).toEqual([]);
    });
  });
}
