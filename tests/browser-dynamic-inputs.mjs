import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const fixture = new URL("../public/formats/tandem-example.json", import.meta.url);

test("TANDEM mode and linked heights update, lock, restore and export on mobile", async () => {
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await page.goto(process.env.WORKCALC_TEST_URL || "http://127.0.0.1:3204/");
    const dialog = page.locator("#calculators-dialog");
    const arranged = dialog.locator(".calculator-arranged");
    const content = await readFile(fixture, "utf8");
    const model = JSON.parse(content).calculators[0];
    const open = () => page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
    const mode = arranged.getByRole("radiogroup", { name: "Вид дъно" });
    const choose = value => mode.locator(`[role="radio"][value="${value}"]`).click();
    const groove = arranged.getByRole("textbox", { name: /Дебелина на нута/ });
    const front = arranged.getByRole("textbox", { name: /Височина на предна/ });
    const side = arranged.getByRole("textbox", { name: /Височина на странична/ });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    for (const kind of ["paste", "file"]) {
      await page.locator("#library-add summary").click();
      if (kind === "paste") {
        await page.locator("#paste-calculator-json").click();
        await dialog.getByLabel("JSON", { exact: true }).fill(content);
        await dialog.getByRole("button", { name: "Преглед и тест" }).click();
      } else {
        const chosen = page.waitForEvent("filechooser");
        await page.locator("#import-calculator-json").click();
        await (await chosen).setFiles(fixture.pathname);
      }
      await arranged.getByText("Дължина на дъното: 457 мм", { exact: true }).waitFor();
      assert.equal(await groove.inputValue(), "–");
      assert.ok(await groove.isDisabled());
      await dialog.getByRole("button", { name: "Потвърди запис" }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    await open();
    await choose("1");
    assert.equal(await groove.inputValue(), "3");
    assert.equal(await side.inputValue(), "116");
    await groove.fill("4,5");
    assert.equal(await side.inputValue(), "117,5");
    await side.fill("150");
    assert.equal(await front.inputValue(), "132,5");
    await front.fill("120");
    assert.equal(await side.inputValue(), "137,5");
    await arranged.getByRole("button", { name: /^Заключи Височина на странична/ }).click();
    await dialog.getByText("Полето е заключено.", { exact: true }).waitFor();
    assert.equal(await side.getAttribute("readonly"), "");
    await choose("0");
    assert.equal(await side.inputValue(), "133");
    assert.equal(await groove.inputValue(), "–");
    assert.ok(await groove.isDisabled());
    await dialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await page.reload();
    await groove.waitFor();
    assert.equal(await groove.inputValue(), "–");
    await choose("1");
    assert.equal(await groove.inputValue(), "4,5");
    assert.equal(await side.inputValue(), "137,5");
    assert.equal(await side.getAttribute("readonly"), "");
    await arranged.getByText("Дължина на дъното: 488 мм", { exact: true }).waitFor();
    await dialog.getByLabel("Още действия", { exact: true }).click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), "utf8")).calculators[0];
    assert.deepEqual(exported.linkedInputs, model.linkedInputs);
    assert.deepEqual(exported.parameters.find(field => field.id === "groove").activeWhen, {ref:"bottomType",equals:1});
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await dialog.getByText("Свързани числови полета", { exact: true }).click();
    await dialog.getByRole("button", { name: "Разкачи", exact: true }).click();
    await dialog.getByLabel("Основно поле", { exact: true }).selectOption("front");
    await dialog.getByLabel("Формула за отместване · Височина на странична царга", { exact: true }).selectOption("sideOffset");
    await dialog.getByRole("button", { name: "Свържи полетата", exact: true }).click();
    await dialog.getByText("Условно деактивиране", { exact: true }).click();
    const activation = dialog.getByLabel("Активирай · Дебелина на нута", { exact: true });
    await activation.selectOption("");
    await activation.selectOption("bottomType");
    await dialog.getByLabel("Равно на · Дебелина на нута", { exact: true }).fill("1");
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await side.waitFor();
    assert.equal(await side.inputValue(), "137,5");
    await choose("0");
    assert.equal(await side.inputValue(), "133");
    assert.ok(await groove.isDisabled());

  } finally { await browser.close(); }
});
