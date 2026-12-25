import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { makePDF } from "./pdf-fixture.mjs";
import { pinch } from "./pinch-fixture.mjs";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER ?? "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT ?? "playwright");
const dist = new URL("../dist/", import.meta.url);
const mime = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json" };

test("page fit and pinch in PDF and JSON viewers (" + engine + ")", async t => {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://localhost").pathname.slice(1) || "index.html";
    try {
      const body = await readFile(new URL(path, dist));
      response.writeHead(200, { "Content-Type": mime[path.split(".").at(-1)] ?? "application/octet-stream" }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage(devices[engine === "webkit" ? "iPhone 13" : "Pixel 7"]);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const bytes = [...makePDF(3)];
    const pdf = page.locator("#pdf-scroll");
    const first = pdf.locator(".page").first();
    const size = () => first.evaluate(el => [el.clientWidth, el.clientHeight]);
    async function openEmbeddedPDF() {
      await page.evaluate(async bytes => {
        const { showEmbeddedPDF } = await import("./viewer.js");
        await showEmbeddedPDF("Чертеж.pdf", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
      }, bytes);
      await first.locator("canvas").waitFor();
    }
    await openEmbeddedPDF();
    const fitted = await size();
    assert.ok(await pdf.evaluate((el, [w, h]) => w <= el.clientWidth && h <= el.clientHeight, fitted));
    assert.deepEqual(await pinch(first, { screen: 5, client: .65 }),
      { nativeSuppressed: true, singlePrevented: false });
    await page.waitForFunction(w => document.querySelector("#pdf-scroll .page").clientWidth > w * 2, fitted[0]);
    await pdf.evaluate(el => el.scrollTo(0, 0));
    await pinch(first, { screen: 1, slide: -65, legacy: true });
    await page.waitForFunction(() => {
      const el = document.querySelector("#pdf-scroll");
      return el.scrollLeft > 0 && el.scrollTop > 0;
    });
    const enlarged = await size();
    await pinch(first, { screen: .5, client: 1.3 });
    await page.waitForFunction(w => document.querySelector("#pdf-scroll .page").clientWidth < w, enlarged[0]);
    await pdf.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.getByText("3 / 3", { exact: true }).waitFor();
    await pdf.evaluate(el => { el.scrollTop = 0; });
    await page.getByText("1 / 3", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Назад към калкулатора" }).click();
    await page.locator("#pdf-dialog").waitFor({ state: "hidden" });
    await openEmbeddedPDF();
    assert.deepEqual(await size(), fitted);
    await page.getByRole("button", { name: "Назад към калкулатора" }).click();
    await page.locator("#pdf-dialog").waitFor({ state: "hidden" });

    await page.locator("#library-add summary").click();
    await page.locator("#paste-calculator-json").click();
    const calculator = page.locator("#calculators-dialog");
    const bundle = JSON.parse(await readFile(new URL("formats/drill-diagram.example.json", dist), "utf8"));
    await calculator.getByLabel("JSON", { exact: true }).fill(JSON.stringify(bundle));
    await calculator.getByRole("button", { name: "Преглед и тест" }).click();
    await calculator.getByRole("button", { name: "Потвърди запис" }).click();
    await page.locator("#entries").getByRole("button", { name: bundle.calculators[0].name, exact: true }).click();
    const diagram = calculator.locator(".diagram-canvas svg");
    await diagram.waitFor();
    await page.waitForFunction(() => document.querySelector(".diagram-canvas svg")?.hasAttribute("viewBox"));
    const view = async () => (await diagram.getAttribute("viewBox")).split(" ").map(Number);
    const old = await view();
    await pinch(diagram, { screen: 3, client: .65 });
    const large = await view();
    assert.ok(large[2] < old[2] / 2);
    await pinch(diagram, { screen: 1, slide: -30 });
    const panned = await view();
    assert.ok(panned[0] > large[0] && panned[1] > large[1]);
    await pinch(diagram, { screen: .5, client: 1.3 });
    assert.ok((await view())[2] > panned[2]);
    await calculator.getByRole("button", { name: /Отвори чертежа/ }).click();
    const full = page.locator(".diagram-fullscreen .diagram-canvas svg");
    await full.waitFor();
    await page.waitForFunction(() => document.querySelector(".diagram-fullscreen svg")?.hasAttribute("viewBox"));
    const width = async () => Number((await full.getAttribute("viewBox")).split(" ")[2]);
    const before = await width();
    await pinch(full, { legacy: true });
    assert.ok(await width() < before);
    await page.getByRole("button", { name: "Затвори чертежа" }).click();
    const imageBytes = await readFile(new URL("icons/icon-512.png", dist));
    // Test the production viewer independently of Linux WebKit's IndexedDB Blob writes.
    await calculator.evaluate(async (host, data) => {
      const { layoutContent } = await import("./calculator-layout-ui.js");
      host.append(layoutContent({ kind: "image", alt: "Контролно изображение", data }, new Map(), true));
    }, `data:image/png;base64,${imageBytes.toString("base64")}`);
    const openImage = calculator.getByRole("button", { name: "Увеличи изображението · Контролно изображение" });
    const imageDialog = page.getByRole("dialog", { name: "Контролно изображение" });
    const image = imageDialog.getByRole("img");
    const imageSize = () => image.evaluate(el => [el.clientWidth, el.clientHeight]);
    await openImage.click();
    await page.waitForFunction(() => document.querySelector(".calculator-image-viewport img")?.style.width);
    const initialImage = await imageSize();
    assert.ok(await image.evaluate(el => el.clientWidth <= el.parentElement.clientWidth &&
      el.clientHeight <= el.parentElement.clientHeight && el.naturalWidth === 512));
    await pinch(image);
    assert.ok((await imageSize())[0] > initialImage[0]);
    await imageDialog.getByRole("button", { name: "Затвори" }).click();
    await openImage.click();
    await page.waitForFunction(() => document.querySelector(".calculator-image-viewport img")?.style.width);
    assert.deepEqual(await imageSize(), initialImage);
  } finally { await browser.close(); }
});
