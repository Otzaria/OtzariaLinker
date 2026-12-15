import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { distUrl, watchPage } from "./helpers";

/*
 * Issue #23 in the real single file. "ציטוט בטקסט" (INLINE_LINKER) is a type of Otzaria's development builds only; a stable Otzaria
 * (0.9.98.3+809) rejects the whole file that holds one. So the export dialog never downloads it silently: for the library (the default
 * purpose) the type is held back and nothing is offered; for private use an alert names the stable version and the download stays
 * disabled until the user confirms it, explicitly.
 */
test("export dialog: INLINE_LINKER is held for the library, and downloaded for private use only after an explicit confirmation", async ({ page }) => {
  const seen = watchPage(page);
  const book = ["<h1>חיבור לדוגמה</h1>", "<h2>פרק א</h2>", "מצוה על פריה ורביה, שנאמר (בראשית א, כח) ויברך אתם.", "ואת שם החיות קרא האדם, כמו שכתוב בבראשית פרק ב פסוק יט."].join("\n");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(distUrl);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "קבצים", exact: true }).click();
  await (await chooser).setFiles([
    { name: "seforim.db", mimeType: "application/octet-stream", buffer: readFileSync(resolve("tests/fixtures/db/seforim-v7-mini.db")) },
    { name: "חיבור לדוגמה.txt", mimeType: "text/plain", buffer: Buffer.from(book) },
  ]);
  await expect(page.locator(".source-row").first()).toBeVisible({ timeout: 30_000 });
  const books = page.getByRole("region", { name: "קבצים ומסדים" }).locator(".book-list li");
  await books.filter({ hasText: "חיבור לדוגמה" }).first().locator('button.side-btn[data-side="source"]').click();
  await page.getByRole("tab", { name: /הצעות/ }).click();
  await page.getByLabel("שיטה").selectOption({ label: "מראי מקומות" });
  await page.getByRole("button", { name: "הגדרות השיטה (מצב מתקדם)" }).click();
  await page.locator("summary", { hasText: "הגדרות השיטה" }).click();
  await page.getByLabel("סוג הקישור").selectOption({ value: "inline-linker" });
  await page.getByRole("button", { name: "חיפוש התאמות" }).click();
  await expect(page.getByRole("table", { name: "הצעות" }).locator("tbody tr").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /אישור כל הוודאיות/ }).click();
  await expect(page.getByRole("tab", { name: /קישורים/ })).toContainText("2");

  await page.getByRole("button", { name: /^ייצוא/ }).click();
  const dialog = page.getByRole("dialog", { name: "ייצוא קובצי קישורים" });
  const download = dialog.locator("footer .btn.filled");
  const alert = dialog.getByTestId("inline-linker-confirm");

  // the default purpose is the library's: held back with its reason, no confirmation to give, nothing to download
  await expect(dialog.getByLabel("למה מיועד הייצוא")).toHaveValue("submission");
  await expect(dialog.getByText(/לא ייוצאו, ולמה|לא ייוצא, ולמה/)).toBeVisible({ timeout: 30_000 });
  await expect(alert).toHaveCount(0);
  await expect(download).toBeDisabled();

  // private use: the alert is on screen (not inside a collapsed list), names the stable version, and the download waits for the checkbox
  await dialog.getByLabel("למה מיועד הייצוא").selectOption("private");
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(alert).toContainText("0.9.98.3+809");
  await expect(alert).toContainText("ציטוט בטקסט");
  await expect(download).toBeDisabled();
  const ack = alert.getByRole("checkbox", { name: /גרסה יציבה של אוצריא תדחה את הקבצים האלה/ });
  await expect(ack).not.toBeChecked();
  await ack.check();
  await expect(download).toBeEnabled();

  // changing the purpose is a new check: the confirmation is taken back
  await dialog.getByLabel("למה מיועד הייצוא").selectOption("submission");
  await dialog.getByLabel("למה מיועד הייצוא").selectOption("private");
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(ack).not.toBeChecked();
  await expect(download).toBeDisabled();

  await ack.check();
  const saved = page.waitForEvent("download");
  await download.click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/_links\.json$|\.zip$/);
  await expect(dialog.getByText("הקובץ ירד.")).toBeVisible();
  expect(seen.errors).toEqual([]);
  expect(seen.external).toEqual([]);
});
