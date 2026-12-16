import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { distUrl, watchPage } from "./helpers";

/*
 * UI QA (final stabilisation round): the line count in a reader's tools bar ("1,585 שורות", a database book) had flex: 1 with a zero basis,
 * so in a narrow reader it never wrapped to the next row: it shrank to the space left and its nowrap text ran out of its box,
 * past the panel's edge, where the panel clips it. The count must sit fully inside the bar, in both readers, at phone widths.
 */
const DB = { name: "seforim.db", mimeType: "application/octet-stream", buffer: readFileSync(resolve("tests/fixtures/db/seforim-v7-mini.db")) };

async function open(page: Page) {
  await page.goto(distUrl);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "קבצים", exact: true }).click();
  await (await chooser).setFiles([DB]);
  const booksTab = page.getByRole("tab", { name: "ספרים" });
  await expect(page.locator(".side-panel")).toBeVisible({ timeout: 30_000 });
  if (await booksTab.isVisible()) await booksTab.click();
  const books = page.locator(".book-list li");
  await books.filter({ hasText: /^בראשית/ }).first().locator('button.side-btn[data-side="source"]').evaluate((b) => (b as HTMLElement).click());
  await books.filter({ hasText: /^תרגום אונקלוס/ }).first().locator('button.side-btn[data-side="target"]').evaluate((b) => (b as HTMLElement).click());
  await expect(page.locator(".reader.source .reader-tools .grow")).toContainText("שורות", { timeout: 30_000 });
  await expect(page.locator(".reader.target .reader-tools .grow")).toContainText("שורות", { timeout: 30_000 });
}

for (const width of [320, 360, 390]) {
  test.describe(`${width}px wide`, () => {
    test.use({ viewport: { width, height: 740 } });

    test("the line count in each reader's tools bar stays inside the bar", async ({ page }) => {
      const seen = watchPage(page);
      await open(page);
      for (const side of ["source", "target"]) {
        const tools = page.locator(`.reader.${side} .reader-tools`);
        await expect(tools).toBeVisible();
        const fit = await tools.evaluate((bar) => {
          const b = bar.getBoundingClientRect();
          return [...bar.children].map((c) => {
            const r = c.getBoundingClientRect();
            const el = c as HTMLElement;
            return { what: `${c.tagName.toLowerCase()}.${c.className}`, left: r.left - b.left, right: b.right - r.right, textOverflow: el.scrollWidth - el.clientWidth };
          }).concat([{ what: "bar", left: 0, right: 0, textOverflow: bar.scrollWidth - bar.clientWidth }]);
        });
        for (const f of fit) {
          expect(f.left, `${side}: ${f.what} starts outside the bar`).toBeGreaterThanOrEqual(-0.5);
          expect(f.right, `${side}: ${f.what} ends outside the bar`).toBeGreaterThanOrEqual(-0.5);
          expect(f.textOverflow, `${side}: ${f.what} overflows its box`).toBeLessThanOrEqual(1);
        }
      }
      expect(await page.evaluate(() => document.scrollingElement!.scrollWidth)).toBeLessThanOrEqual(width);
      expect(seen.external).toEqual([]);
      expect(seen.errors).toEqual([]);
    });
  });
}
