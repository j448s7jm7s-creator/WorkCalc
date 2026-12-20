import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const dist = new URL("../dist/", import.meta.url);
const mime = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json" };
const cabloxx = new URL("formats/cabloxx-rows.example.json", dist);
const mixed = new URL("formats/mixed-layout-rows.example.json", dist);
const profiles = engine === "webkit" ? ["iPhone 13"] : ["Desktop Chrome", "Pixel 7"];

test(`responsive calculator rows in ${engine}`, { timeout: 90000 }, async t => {
  const server = createServer(async (request, response) => {
    const file = new URL(request.url, "http://localhost").pathname.slice(1) || "index.html";
    try {
      const body = await readFile(new URL(file, dist));
      response.writeHead(200, { "Content-Type": mime[file.split(".").at(-1)] ?? "application/octet-stream" }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => server.close());
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    for (const profile of profiles) await t.test(profile, async () => {
      const mobile = devices[profile].isMobile;
      const context = await browser.newContext(devices[profile]);
      try {
        const page = await context.newPage();
        if (mobile) await page.addInitScript(() => {
          const native = window.visualViewport;
          const viewport = new EventTarget();
          let height = 0;
          Object.defineProperties(viewport, {
            scale: { get: () => native.scale }, offsetTop: { get: () => native.offsetTop },
            height: { get: () => height || native.height },
          });
          Object.defineProperty(window, "visualViewport", { value: viewport });
          window.keyboardHeight = value => { height = value; viewport.dispatchEvent(new Event("resize")); };
        });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        const screen = page.locator("#calculators-dialog");
        const add = page.locator("#library-add summary");
        const open = name => page.locator("#entries").getByRole("button", { name, exact: true }).click();
        const close = async () => {
          await screen.getByRole("button", { name: "Назад", exact: true }).click();
          await screen.waitFor({ state: "hidden" });
        };
        const save = async () => {
          await screen.getByRole("button", { name: "Потвърди запис" }).click();
          await screen.waitFor({ state: "hidden" });
        };
        const rows = screen.locator(".calculator-layout-row");
        const oldScroll = () => screen.evaluate(el => el.scrollTop);
        const svg = screen.locator(".calculator-layout-diagram svg");
        const cabinetField = screen.getByRole("textbox", { name: /^Светла височина/ });
        const noOverflow = () => screen.evaluate(element => element.scrollWidth <= element.clientWidth &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth);
        await add.click();
        await page.locator("#paste-calculator-json").click();
        await screen.getByLabel("JSON", { exact: true }).fill(await readFile(cabloxx, "utf8"));
        await screen.getByRole("button", { name: "Преглед и тест" }).click();
        await svg.getByText("Свободни 163 мм").waitFor();
        await save();
        await open("CABLOXX — хоризонтална подредба");
        await rows.first().waitFor();
        const shares = await rows.first().locator(":scope > div").evaluateAll(cells => cells.map(el => el.getBoundingClientRect().width));
        assert.ok(Math.abs(shares[0] / shares[1] - 2) < .05, JSON.stringify(shares));
        const selectors = rows.nth(1).getByRole("combobox");
        assert.equal(await selectors.count(), 5);
        assert.deepEqual(await selectors.first().getByRole("option").allTextContents(), ["Без", "N", "M", "K", "E"]);
        const positions = () => rows.nth(1).locator(":scope > div").evaluateAll(cells => cells.map(el => Math.round(el.getBoundingClientRect().top)));
        assert.equal(new Set(await positions()).size > 1, mobile);
        assert.ok(await noOverflow());
        await selectors.nth(0).selectOption("4");
        await svg.getByText("Свободни 33 мм").waitFor();
        await selectors.nth(1).selectOption("0");
        await svg.getByText("Свободни 203 мм").waitFor();
        assert.equal(await svg.getByText("Чекмедже 2", { exact: true }).count(), 0);
        await (mobile ? cabinetField.tap() : cabinetField.click());
        if (mobile) {
          await page.evaluate(() => { window.keyboardHeight(430); });
          await page.waitForFunction(() => document.querySelector("#calculators-dialog").clientHeight === 430);
          await page.waitForTimeout(150); // The one-time viewport reveal has settled.
        }
        const offset = await oldScroll();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText("620");
        await svg.getByText("Свободни 103 мм").waitFor();
        assert.ok(await cabinetField.evaluate(el => el === document.activeElement));
        assert.ok(Math.abs(await oldScroll() - offset) <= 2);
        assert.ok(await noOverflow());
        await screen.getByText("Стойността е запазена.", { exact: true }).waitFor();
        await cabinetField.blur();
        if (mobile) await page.evaluate(() => { window.keyboardHeight(0); });
        await page.reload();
        await svg.getByText("Свободни 103 мм").waitFor();
        assert.equal(await cabinetField.inputValue(), "620");
        await page.setViewportSize({ width: 320, height: 740 });
        assert.ok(new Set(await positions()).size > 1);
        assert.ok(await noOverflow());
        await close();

        await add.click();
        const chosen = page.waitForEvent("filechooser");
        await page.locator("#import-calculator-json").click();
        await (await chosen).setFiles(mixed.pathname);
        await screen.getByText("Общ размер: 136 мм").waitFor();
        await save();
        await open("Хоризонтален ред — смесени полета");
        const dropdown = rows.getByRole("combobox", { name: "Дебелина", exact: true });
        const segmented = rows.getByRole("radiogroup", { name: "Покритие", exact: true });
        const note = rows.getByText("Този текст се вижда при 18 мм.", { exact: true });
        await dropdown.waitFor();
        await segmented.waitFor();
        assert.equal(await dropdown.getByRole("option").count(), 3);
        assert.equal(await segmented.getByRole("radio").count(), 3);
        assert.equal(await note.isVisible(), false);
        await dropdown.selectOption("18");
        await note.waitFor();
        await screen.getByText("Общ размер: 138 мм").waitFor();
        const side = rows.locator('[data-label="side"]');
        assert.equal(await side.count(), 1);
        assert.ok(await noOverflow());
        await screen.getByRole("radio", { name: "Не", exact: true }).click();
        assert.equal(await rows.isVisible(), false);
        await screen.getByRole("radio", { name: "Да", exact: true }).click();
        assert.equal(await dropdown.inputValue(), "18");

        await screen.getByLabel("Още действия", { exact: true }).click();
        await screen.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
        await screen.getByRole("button", { name: "Подредба", exact: true }).click();
        const editor = screen.getByRole("textbox", { name: "Хоризонтален ред (JSON)", exact: true });
        const row = JSON.parse(await editor.inputValue());
        await editor.fill(JSON.stringify({ ...row, gap: 12 }));
        await screen.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
        await screen.getByText("Общ размер: 138 мм").waitFor();
        assert.equal(await rows.evaluate(el => getComputedStyle(el).gap), "12px");
        assert.equal(await dropdown.inputValue(), "18");
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
});
