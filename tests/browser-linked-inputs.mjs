import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const fixture = new URL("../public/formats/movento-linked-inputs-example.json", import.meta.url);

test("MOVENTO import, live edits from each field, group lock, export and reopen", async () => {
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await page.goto(process.env.WORKCALC_TEST_URL || "http://127.0.0.1:3198/");
    const dialog = page.locator("#calculators-dialog");
    const arranged = dialog.locator(".calculator-arranged");
    const fields = arranged.locator("input");
    const content = await readFile(fixture, "utf8");
    const model = JSON.parse(content).calculators[0];
    const open = () => page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
    const shown = () => fields.evaluateAll(nodes => nodes.map(node => node.value));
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
      await arranged.getByText("Предна царга: 100 мм", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Потвърди запис" }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    await open();
    await fields.first().waitFor();
    assert.deepEqual(await shown(), ["100", "114", "136"]);
    for (const [index, edit, expected, result] of [
      [0, "150", ["150", "164", "186"], "Предна царга: 150 мм"],
      [1, "200", ["186", "200", "222"], "Предна царга: 186 мм"],
      [2, "250", ["214", "228", "250"], "Странична царга: 228 мм"],
      [1, "", ["", "", ""], "Предна царга: — мм"],
      [2, "250,5", ["214,5", "228,5", "250,5"], "Предна царга: 214,5 мм"],
    ]) {
      await fields.nth(index).fill(edit);
      assert.deepEqual(await shown(), expected);
      await arranged.getByText(result, { exact: true }).waitFor();
    }
    await arranged.getByRole("button", { name: /^Заключи/ }).nth(1).click();
    await dialog.getByText("Полето е заключено.", { exact: true }).waitFor();
    assert.ok((await fields.evaluateAll(nodes => nodes.map(node => node.readOnly))).every(Boolean));
    await page.reload();
    await arranged.waitFor();
    await fields.first().waitFor();
    assert.deepEqual(await shown(), ["214,5", "228,5", "250,5"]);
    assert.ok((await fields.evaluateAll(nodes => nodes.map(node => node.readOnly))).every(Boolean));
    await arranged.getByRole("button", { name: /^Отключи/ }).last().click();
    await dialog.getByText("Полето е отключено.", { exact: true }).waitFor();
    await dialog.getByLabel("Още действия", { exact: true }).click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), "utf8")).calculators[0];
    assert.deepEqual(exported.linkedInputs, model.linkedInputs);
    assert.deepEqual(exported.parameters.map(field => field.default), [214.5, 228.5, 250.5]);
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await dialog.getByText("Свързани числови полета", { exact: true }).click();
    await dialog.getByRole("button", { name: "Разкачи", exact: true }).click();
    await dialog.getByLabel("Основно поле", { exact: true }).selectOption("front");
    await dialog.getByLabel("Отместване · Височина на странична царга", { exact: true }).fill("14");
    await dialog.getByLabel("Отместване · Обща височина на чекмеджето", { exact: true }).fill("36");
    await dialog.getByRole("button", { name: "Свържи полетата", exact: true }).click();
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await arranged.getByText("Предна царга: 214,5 мм", { exact: true }).waitFor();
    await fields.first().fill("150");
    assert.deepEqual(await shown(), ["150", "164", "186"]);

  } finally { await browser.close(); }
});
