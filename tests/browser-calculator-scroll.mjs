import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { makePDF } from "./pdf-fixture.mjs";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const mime = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json" };
const dist = new URL("../dist/", import.meta.url);

const names = ["Начално число", "Средно число", "Последно число"];
function fixture(embedded) {
  const parameters = names.map((label, index) => ({
    id: `field${index}`, label, default: 10 + index,
    ...(index === 1 ? { style: { size: "small" } } : {}),
  }));
  const description = { kind: "text", text: "Монтажна справка. Техническите пояснения остават видими." };
  const pdf = { kind: "pdf", name: "Монтаж.pdf", data: `data:application/pdf;base64,${makePDF(1).toString("base64")}` };
  return {
    name: embedded ? "Дълъг калкулатор с PDF" : "Дълъг калкулатор",
    parameters, constants: [], tables: [],
    formulas: parameters.map(({ id }, index) => ({ id: `sum${index}`, expression: { op: "add", args: [{ ref: id }, 1] } })),
    results: parameters.map((_, index) => ({ id: `answer${index}`, ref: `sum${index}`, label: `Размер ${index + 1}` })),
    layout: parameters.flatMap(({ id }, index) => [
      { kind: "input", ref: id }, { kind: "result", ref: `answer${index}` },
      ...(index === 1 && embedded ? [pdf] : []),
      ...Array.from({ length: 28 }, () => description),
    ]),
  };
}

test(`long calculators retain focus and manual scrolling while editing in ${engine}`, async t => {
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
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.addInitScript(() => {
      // Playwright's Linux browsers have no software keyboard. Model only the
      // VisualViewport resize it produces while exercising real focus and input.
      const nativeViewport = window.visualViewport;
      const viewport = new EventTarget();
      let simulatedHeight;
      Object.defineProperties(viewport, {
        height: { get: () => simulatedHeight ?? nativeViewport.height },
        offsetTop: { get: () => nativeViewport.offsetTop },
        scale: { get: () => nativeViewport.scale },
      });
      Object.defineProperty(window, "visualViewport", { value: viewport });
      window.resizeForKeyboard = height => {
        simulatedHeight = height;
        viewport.dispatchEvent(new Event("resize"));
      };
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const models = [fixture(false), fixture(true)];
    await page.evaluate(async definitions => {
      const storage = await import("./storage.js");
      const db = await storage.openLibrary();
      await storage.saveCalculators(db, definitions);
      db.close();
    }, models);
    await page.reload();
    const screen = page.locator("#calculators-dialog");
    const scrollPosition = () => screen.evaluate(element => element.scrollTop);
    const active = field => field.evaluate(element => element === document.activeElement);
    const settle = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 180)));
    const manualScroll = async delta => {
      if (engine === "webkit") {
        // Playwright does not implement a scroll gesture for mobile WebKit.
        await screen.dispatchEvent("touchmove");
        await screen.evaluate((element, distance) => { element.scrollTop += distance; }, delta);
      } else {
        await page.mouse.move(70, 220);
        await page.mouse.wheel(0, delta);
      }
    };
    for (const [modelIndex, model] of models.entries()) {
      await page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
      await screen.getByRole("heading", { name: model.name, exact: true }).waitFor();
      assert.ok(await screen.evaluate(element => element.scrollHeight > 2400));
      for (const [index, name] of names.entries()) {
        const field = screen.getByRole("textbox", { name, exact: true });
        await field.evaluate((input, placement) => {
          const container = input.closest("#calculators-dialog");
          container.scrollTop += input.getBoundingClientRect().top - placement;
        }, index === 0 ? 85 : 600);
        const beforeFocus = await scrollPosition();
        await field.tap();
        assert.ok(await active(field));
        assert.ok(Math.abs((await scrollPosition()) - beforeFocus) <= 2);
        assert.equal(await page.evaluate(() => window.scrollY), 0);
        const fontSizes = await field.evaluate(input => [input, input.previousElementSibling].map(element => parseFloat(getComputedStyle(element).fontSize)));
        assert.ok(fontSizes[0] >= 16);
        assert.equal(...fontSizes);
        await page.evaluate(() => { window.resizeForKeyboard(430); });
        await page.waitForFunction(() => document.querySelector("#calculators-dialog").clientHeight === 430);
        await settle();
        const bounds = await field.boundingBox();
        assert.ok(bounds.y >= 44 && bounds.y + bounds.height <= 430, JSON.stringify(bounds));
        const afterKeyboard = await scrollPosition();
        assert.ok(afterKeyboard - beforeFocus < 300);
        if (!index) {
          await manualScroll(170);
          await page.waitForFunction(previous => document.querySelector("#calculators-dialog").scrollTop > previous + 80, afterKeyboard);
        }
        const beforeUp = await scrollPosition();
        await manualScroll(-150);
        await page.waitForFunction(previous => document.querySelector("#calculators-dialog").scrollTop < previous - 70, beforeUp);
        await settle();
        const afterManual = await scrollPosition();
        assert.ok(await active(field));
        // A subsequent keyboard or toolbar resize must not snap back to the field.
        await page.evaluate(() => { window.resizeForKeyboard(415); });
        await settle();
        assert.ok(Math.abs((await scrollPosition()) - afterManual) <= 2);
        assert.equal(await page.evaluate(() => window.scrollY), 0);
        // Return with the scroll pane, leaving native focus and caret intact.
        await field.evaluate(input => {
          const container = input.closest("#calculators-dialog");
          container.scrollTop += input.getBoundingClientRect().top - 180;
        });
        const beforeEdit = await scrollPosition();
        const newValue = 1200 + index * 10 + modelIndex;
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(String(newValue));
        await screen.getByText(`Размер ${index + 1}: ${new Intl.NumberFormat("bg").format(newValue + 1)}`, { exact: true }).waitFor();
        await screen.getByText("Стойността е запазена.", { exact: true }).waitFor();
        assert.ok(await active(field));
        assert.ok(Math.abs((await scrollPosition()) - beforeEdit) <= 2);
        await field.blur();
        await page.evaluate(() => { window.resizeForKeyboard(undefined); });
      }
      await screen.getByRole("button", { name: "Назад", exact: true }).click();
      await screen.waitFor({ state: "hidden" });
      await page.locator("#entries").getByRole("button", { name: model.name, exact: true }).click();
      assert.equal(await screen.getByRole("textbox", { name: names[2] }).inputValue(), String(1220 + modelIndex));
      assert.equal(await scrollPosition(), 0);
      await screen.getByRole("button", { name: "Назад", exact: true }).click();
      await screen.waitFor({ state: "hidden" });
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
