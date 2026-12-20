import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const dist = new URL("../dist/", import.meta.url);
const fixture = new URL("formats/cabloxx-diagram.example.json", dist);
const drill = new URL("formats/drill-diagram.example.json", dist);
const mime = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json" };

test(`dynamic SVG with imported WorkCalc calculators in ${engine}`, { timeout: 90000 }, async t => {
  let offlineAtOrigin = false;
  const server = createServer(async (request, response) => {
    if (offlineAtOrigin) return response.writeHead(503).end();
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
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const native = window.visualViewport;
      const simulated = new EventTarget();
      let height = 0;
      Object.defineProperties(simulated, {
        scale: { get: () => native.scale }, offsetTop: { get: () => native.offsetTop },
        height: { get: () => height || native.height },
      });
      Object.defineProperty(window, "visualViewport", { value: simulated });
      window.keyboardHeight = value => {
        height = value;
        simulated.dispatchEvent(new Event("resize"));
      };
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const screen = page.locator("#calculators-dialog");
    const add = page.locator("#library-add summary");
    const bundle = JSON.parse(await readFile(fixture, "utf8"));
    const model = bundle.calculators[0];
    const entered = screen.getByText("Стойността е запазена.", { exact: true });
    const drawing = screen.locator(".calculator-layout-diagram").first();
    const box = drawing.locator("svg");
    // Include a second drawing using formula-based visibility and one invalid
    // drawing. A label that looks like markup must remain text.
    model.layout.push({
      kind: "diagram", title: "Условен чертеж", when: { ref: "hasShort", equals: 1 },
      elements: [{ kind: "text", x: 0, y: 0, text: "<script>document.body.dataset.script = 1</script>" }],
    }, { kind: "diagram", title: "Невалиден", elements: [{ kind: "foreignObject", html: "<b>безопасност</b>" }] });
    await add.click();
    await page.locator("#paste-calculator-json").click();
    await screen.getByLabel("JSON", { exact: true }).fill(JSON.stringify(bundle));
    await screen.getByRole("button", { name: "Преглед и тест" }).click();
    await box.getByText("Свободни 163 мм").waitFor();
    await screen.getByText(/Чертежът на позиция .* е пропуснат/).waitFor();
    await screen.getByRole("button", { name: "Потвърди запис" }).click();
    await screen.waitFor({ state: "hidden" });
    await add.click();
    const chosen = page.waitForEvent("filechooser");
    await page.locator("#import-calculator-json").click();
    await (await chosen).setFiles(drill.pathname);
    await screen.locator("svg").getByText("120 мм", { exact: true }).waitFor();
    await screen.getByRole("button", { name: "Потвърди запис" }).click();
    await screen.waitFor({ state: "hidden" });

    await page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
    await box.getByText("Свободни 163 мм").waitFor();
    assert.equal(await box.getByText(/^Чекмедже \d$/u).count(), 3);
    const height = screen.getByRole("textbox", { name: /^Светла височина/ });
    await height.tap();
    await page.evaluate(() => { window.keyboardHeight(430); });
    await page.waitForFunction(() => document.querySelector("#calculators-dialog").clientHeight === 430);
    await page.waitForFunction(() => document.querySelector(".calculator-layout-diagram svg")?.hasAttribute("viewBox"));
    const scroll = await screen.evaluate(el => el.scrollTop);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("500");
    await entered.waitFor();
    assert.ok(await height.evaluate(el => el === document.activeElement));
    assert.ok(Math.abs((await screen.evaluate(el => el.scrollTop)) - scroll) < 3);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.equal(await box.getByText("Недостиг 57 мм", { exact: true }).count(), 1);
    const conditional = screen.locator(".calculator-layout-diagram").nth(1);
    assert.ok(await conditional.isVisible());
    assert.match(await conditional.locator("svg text").textContent(), /^<script>/);
    assert.equal(await conditional.locator("script, foreignObject").count(), 0);
    assert.equal(await page.locator("body").getAttribute("data-script"), null);
    await height.blur();
    await page.evaluate(() => { window.keyboardHeight(0); });
    await screen.getByRole("combobox", { name: "Брой чекмеджета" }).selectOption("2");
    await box.getByText("Свободни 157 мм").waitFor();
    assert.equal(await box.getByText(/^Чекмедже \d$/u).count(), 2);
    assert.equal(await conditional.isVisible(), false);
    await screen.getByRole("textbox", { name: /^Височина на чекмедже 2/ }).fill("180,5");
    await box.getByText("Свободни 137,5 мм").waitFor();
    await entered.waitFor();
    await drawing.scrollIntoViewIfNeeded();
    assert.ok(await drawing.evaluate(el => el.scrollWidth <= el.clientWidth));
    const text = box.getByText("180,5 мм", { exact: true });
    const daylight = await text.evaluate(el => getComputedStyle(el).fill);
    await page.emulateMedia({ colorScheme: "dark" });
    assert.notEqual(await text.evaluate(el => getComputedStyle(el).fill), daylight);

    await drawing.getByRole("button", { name: /^Отвори чертежа/ }).click();
    const viewer = page.getByRole("dialog", { name: "Шкаф с чекмеджета" });
    const fullSVG = viewer.locator("svg");
    await page.waitForFunction(() => document.querySelector(".diagram-fullscreen svg")?.hasAttribute("viewBox"));
    const fitted = await fullSVG.getAttribute("viewBox");
    await viewer.getByRole("button", { name: "Увеличи чертежа" }).click();
    assert.notEqual(await fullSVG.getAttribute("viewBox"), fitted);
    const zoomed = await fullSVG.getAttribute("viewBox");
    await viewer.getByLabel("Поле на чертежа").press("ArrowLeft");
    assert.notEqual(await fullSVG.getAttribute("viewBox"), zoomed);
    await viewer.getByRole("button", { name: "Намали чертежа" }).click();
    await viewer.getByRole("button", { name: "Побери чертежа" }).click();
    assert.equal(await fullSVG.getAttribute("viewBox"), fitted);
    await viewer.getByRole("button", { name: "Затвори чертежа" }).click();

    await screen.getByLabel("Още действия", { exact: true }).click();
    const download = page.waitForEvent("download");
    await screen.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), "utf8")).calculators[0];
    assert.deepEqual(exported.layout.filter(item => item.kind === "diagram"),
      model.layout.filter(item => item.kind === "diagram").slice(0, 2));
    assert.equal(exported.parameters.find(field => field.id === "h2").default, 180.5);

    if (engine === "webkit") offlineAtOrigin = true;
    else await context.setOffline(true);
    await page.reload();
    await box.getByText("Свободни 137,5 мм").waitFor();
    await screen.getByRole("textbox", { name: /^Височина на чекмедже 2/ }).fill("180");
    await box.getByText("Свободни 138 мм").waitFor();
    await entered.waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
