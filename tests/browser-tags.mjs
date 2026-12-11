import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const url = process.env.WORKCALC_TEST_URL || "http://127.0.0.1:3000/";
const example = new URL("../public/formats/tandembox-example.json", import.meta.url);

test("styled document file/paste import, editing, tag filtering and reload on mobile", async () => {
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const page = await context.newPage();
    await page.goto(url);
    const dialog = page.locator("#calculators-dialog");
    const document = dialog.locator(".calculator-arranged");
    const source = await readFile(example, "utf8");
    const name = JSON.parse(source).calculators[0].name;
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    for (const mode of ["paste", "file"]) {
      await page.locator("#library-add summary").click();
      if (mode === "paste") {
        await page.locator("#paste-calculator-json").click();
        await dialog.getByLabel("JSON", { exact: true }).fill(source);
        await dialog.getByRole("button", { name: "Преглед и тест" }).click();
      } else {
        const chosen = page.waitForEvent("filechooser");
        await page.locator("#import-calculator-json").click();
        await (await chosen).setFiles(new URL(example).pathname);
      }
      await document.getByText("Ширина на дъното: 489 мм", { exact: true }).waitFor();
      await document.getByText("Дълбочина на дъното: 476 мм", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Потвърди запис" }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    const row = page.locator("#entries li").filter({ has: page.getByRole("button", { name, exact: true }) });
    await row.getByText("Чекмеджета", { exact: true }).waitFor();
    await row.locator("summary").click();
    await row.getByRole("button", { name: "Тагове", exact: true }).click();
    const tags = page.locator("#entry-dialog");
    await tags.getByRole("textbox", { name: "Име на таг", exact: true }).first().fill("Чекмеджета antaro");
    await tags.getByRole("button", { name: "Запази", exact: true }).click();
    await row.getByText("Чекмеджета antaro", { exact: true }).waitFor();
    await page.locator("#library-tags > summary").click();
    await page.getByRole("checkbox", { name: "Чекмеджета antaro", exact: true }).check();
    await page.getByRole("checkbox", { name: "Разкрой", exact: true }).check();
    assert.equal(await page.locator("#entries li").count(), 2);
    await row.getByRole("button", { name, exact: true }).click();
    const heading = document.getByRole("heading", { name: "Размери за разкрой" });
    const value = document.getByText("489 мм", { exact: true });
    const label = document.getByText("Ширина на дъното", { exact: true });
    await heading.waitFor();
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      assert.equal(await value.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 242, 170)");
      assert.notEqual(await value.evaluate(node => getComputedStyle(node).color), await label.evaluate(node => getComputedStyle(node).color));
      assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    }
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await dialog.getByRole("button", { name: "Подредба", exact: true }).click();
    const section = dialog.locator('[data-kind="section"]');
    await section.getByText("Форматиране", { exact: true }).click();
    await section.getByLabel("Цвят на текста", { exact: true }).selectOption("red");
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await heading.waitFor();
    assert.equal(await heading.getAttribute("data-style-color"), "red");
    if (engine === "chromium") await context.setOffline(true);
    await page.reload();
    await row.getByRole("button", { name, exact: true }).click();
    await value.waitFor();
    assert.equal(await heading.getAttribute("data-style-size"), "xlarge");
    assert.equal(await heading.getAttribute("data-style-color"), "red");
    assert.equal(await value.getAttribute("data-style-highlight"), "yellow");
  } finally {
    await browser.close();
  }
});
