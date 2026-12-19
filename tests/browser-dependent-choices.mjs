import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const fixture = new URL("../public/formats/tandem-example.json", import.meta.url);

test("TANDEM dependent options update, reject unavailable combinations, persist and edit visually", async () => {
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await page.goto(process.env.WORKCALC_TEST_URL || "http://127.0.0.1:3205/");
    const dialog = page.locator("#calculators-dialog");
    const arranged = dialog.locator(".calculator-arranged");
    const content = JSON.parse(await readFile(fixture, "utf8"));
    const model = content.calculators[0];
    const open = () => page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
    const nl = arranged.locator('select[aria-label^="Номинална дължина NL"]');
    const choose = (group, value) => group.locator(`[role="radio"][value="${value}"]`).click();
    const extension = arranged.getByRole("radiogroup", { name: "Вид изтегляне" });
    const mechanism = arranged.getByRole("radiogroup", { name: "Механизъм" });
    const series = arranged.getByRole("radiogroup", { name: /Серия по дебелина/ });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    for (const kind of ["paste", "file"]) {
      await page.locator("#library-add summary").click();
      if (kind === "paste") {
        model.parameters.find(field => field.id === "nl").choiceRules.rows.pop();
        await page.locator("#paste-calculator-json").click();
        await dialog.getByLabel("JSON", { exact: true }).fill(JSON.stringify(content));
        await dialog.getByRole("button", { name: "Преглед и тест" }).click();
      } else {
        const chosen = page.waitForEvent("filechooser");
        await page.locator("#import-calculator-json").click();
        await (await chosen).setFiles(fixture.pathname);
      }
      await arranged.getByRole("radiogroup", { name: /Номинална дължина NL/ }).waitFor();
      assert.equal(await nl.inputValue(), "500");
      await dialog.getByRole("button", { name: "Потвърди запис" }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    await open();
    await choose(series, "2");
    assert.equal(await nl.inputValue(), "500");
    await choose(extension, "2");
    assert.equal(await nl.inputValue(), "300");
    assert.deepEqual(await nl.locator("option").evaluateAll(options => options.map(option => option.value)), ["300","350","450"]);
    await choose(mechanism, "2");
    assert.equal(await mechanism.getByRole("radio", { checked: true }).getAttribute("value"),"1");
    await arranged.getByText(/няма допустими стойности за тази комбинация/).waitFor();
    await choose(arranged.getByRole("radiogroup", { name: /Номинална дължина NL/ }), "450");
    await arranged.getByText("Дължина на дъното: 407 мм", { exact: true }).waitFor();
    await dialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await page.reload();
    await series.waitFor();
    assert.equal(await nl.inputValue(),"450");
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name:"Редактирай структурата",exact:true }).click();
    await dialog.getByText("Падащи менюта", { exact:true }).click();
    await dialog.getByLabel("Поле за падащо меню",{exact:true}).selectOption("nl");
    await dialog.getByRole("button",{name:"Добави комбинация",exact:true}).click();
    const row = dialog.locator("fieldset").filter({has:page.getByRole("button",{name:"Премахни комбинацията",exact:true})}).last();
    await row.getByLabel("Вид изтегляне",{exact:true}).selectOption("2");
    await row.getByLabel("Механизъм",{exact:true}).selectOption("2");
    await row.getByLabel("Серия по дебелина на материала",{exact:true}).selectOption("2");
    await row.getByLabel("Разреши 350",{exact:true}).check();
    await dialog.getByRole("button",{name:"Приложи правилата",exact:true}).click();
    await dialog.getByRole("button",{name:"Запази калкулатора",exact:true}).click();
    await choose(mechanism, "2");
    assert.equal(await nl.inputValue(),"350");
    await arranged.getByText("Дължина на дъното: 307 мм",{exact:true}).waitFor();
  } finally { await browser.close(); }
});
