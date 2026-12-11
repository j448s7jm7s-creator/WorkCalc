import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const fixture = new URL("../public/formats/movento-example.json", import.meta.url);

test("MOVENTO cut list updates, copies its section, persists and edits through the constructor", async () => {
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.cutList = text; } } });
    });
    await page.goto(process.env.WORKCALC_TEST_URL || "http://127.0.0.1:3199/");
    const dialog = page.locator("#calculators-dialog");
    const arranged = dialog.locator(".calculator-arranged");
    const rows = arranged.locator(".calculator-combined-result");
    const content = await readFile(fixture, "utf8");
    const model = JSON.parse(content).calculators[0];
    const open = () => page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    for (const mode of ["paste", "file"]) {
      await page.locator("#library-add summary").click();
      if (mode === "paste") {
        await page.locator("#paste-calculator-json").click();
        await dialog.getByLabel("JSON", { exact: true }).fill(content);
        await dialog.getByRole("button", { name: "Преглед и тест" }).click();
      } else {
        const chosen = page.waitForEvent("filechooser");
        await page.locator("#import-calculator-json").click();
        await (await chosen).setFiles(fixture.pathname);
      }
      await rows.first().getByText("522 / 100 мм — 1 бр.", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Потвърди запис" }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    await open();
    await arranged.getByRole("combobox").selectOption("18");
    await rows.first().getByText("518 / 100 мм — 1 бр.", { exact: true }).waitFor();
    await rows.nth(1).getByText("С фалц", { exact: true }).waitFor();
    const heights = arranged.locator("input");
    for (const [index, edit, expected] of [[2,"150","518 / 150"],[3,"200","518 / 186"],[4,"250","518 / 214"]]) {
      await heights.nth(index).fill(edit);
      await rows.first().getByText(`${expected} мм — 1 бр.`, { exact: true }).waitFor();
    }
    await heights.nth(4).fill("");
    const copy = arranged.getByRole("button", { name: "Копирай разкроя · Готов разкрой" });
    assert.ok(await copy.isDisabled());
    await heights.nth(4).fill("250");
    await dialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await copy.click();
    assert.equal(await page.evaluate(() => window.cutList),
      "Готов разкрой\nПредна царга: 518 / 214 мм — 1 бр.\nСтранична царга: 490 / 228 мм — 2 бр. · С фалц\nФазерно дъно: 542 / 488 мм — 1 бр.");
    await page.reload();
    await open();
    await rows.first().getByText("518 / 214 мм — 1 бр.", { exact: true }).waitFor();
    await dialog.getByLabel("Още действия", { exact: true }).click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), "utf8")).calculators[0];
    assert.deepEqual(exported.results, model.results);
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await dialog.getByRole("button", { name: "Подредба", exact: true }).click();
    const first = dialog.locator(".combined-editor").first();
    await first.getByLabel("Вид разделител", { exact: true }).selectOption(" × ");
    await first.getByRole("button", { name: "Добави стойност", exact: true }).click();
    await first.getByLabel("Стойност 3", { exact: true }).selectOption("total");
    await first.getByRole("button", { name: "Стойност 3 · Нагоре", exact: true }).click();
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await rows.first().getByText("518 × 250 × 214 мм — 1 бр.", { exact: true }).waitFor({ timeout: 3500 }).catch(async error => { console.log(await dialog.innerText()); throw error; });
  } finally { await browser.close(); }
});
