import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { test } from "node:test";
import { makePDF } from "./pdf-fixture.mjs";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const pdf = makePDF(2);
const when = { ref: "system", equals: 1 };

const model = {
  name: "Ясен офлайн монтаж",
  parameters: [
    { id: "system", label: "Система", default: 1, choices: [1, 2, 3, 4], choiceLabels: ["MERIVOBOX", "TANDEMBOX", "LEGRABOX", "MOVENTO"] },
    { id: "length", label: "Дължина", default: 200, locked: true, choices: [200, 300, 400, 500, 600] },
    { id: "extra", label: "Допълнителен избор", default: 10, choices: [10, 20, 30, 40, 50], choiceRules: {
      dependsOn: ["system"], rows: [{ when: [1], choices: [10, 20] }, { when: [2], choices: [10, 20, 30, 40, 50] },
        { when: [3], choices: [10] }, { when: [4], choices: [20, 30] }],
    } },
    { id: "distance", label: "Отстояние", default: 14 },
  ],
  constants: [], tables: [],
  formulas: [{ id: "stage", expression: 15 }, { id: "mount", expression: { op: "add", args: [{ ref: "stage" }, { ref: "distance" }] } }],
  results: [{ id: "height", label: "Монтаж", ref: "mount", valueStyle: { color: "green" } }],
  layout: [
    { kind: "input", ref: "system" }, { kind: "input", ref: "length" }, { kind: "input", ref: "extra" },
    { kind: "input", ref: "distance", when }, { kind: "result", ref: "height", when },
    { kind: "text", text: "Монтажна справка", style: { color: "green" }, when },
    { kind: "text", text: "Допустима широчина: 150–250 мм", style: { color: "red" } },
    { kind: "pdf", name: "Blum – монтаж.pdf", data: `data:application/pdf;base64,${pdf.toString("base64")}`, when },
    { kind: "table", headers: ["Широчина"], rows: [["150–250 мм"]] },
  ],
};

test("full-screen calculator restores folder and scroll, switches controls, opens and exports a PDF offline", async t => {
  const dist = new URL("../dist/", import.meta.url);
  const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => relative(fileURLToPath(dist), `${entry.parentPath}/${entry.name}`));
  const assets = new Set(files);
  const types = {
    js: "text/javascript", mjs: "text/javascript", css: "text/css", html: "text/html",
    json: "application/json", webmanifest: "application/manifest+json", wasm: "application/wasm", png: "image/png",
  };
  let offlineAtOrigin = false;
  const server = createServer(async (request, response) => {
    if (offlineAtOrigin) return response.writeHead(503).end();
    const file = new URL(request.url, "http://localhost").pathname.slice(1) || "index.html";
    if (!assets.has(file)) return response.writeHead(404).end();
    const bytes = await readFile(new URL(file, dist));
    response.writeHead(200, { "Content-Type": types[file.split(".").at(-1)] ?? "application/octet-stream" }).end(bytes);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
      const storage = await import("./storage.js");
      const db = await storage.openLibrary();
      await storage.createFolder(db, null, "Чекмеджета");
      const [folder] = await storage.listEntries(db);
      for (let i = 0; i < 35; i++) await storage.createFolder(db, folder.id, `Папка ${i}`);
      db.close();
    });
    await page.reload();
    await page.getByRole("button", { name: "Чекмеджета", exact: true }).click();
    const calculator = page.locator("#calculators-dialog");
    const pdfViewer = page.locator("#pdf-dialog");
    const bundle = JSON.stringify({ format: "shopdraw-calculators", version: 1, calculators: [model] });
    await page.locator("#library-add summary").click();
    await page.locator("#paste-calculator-json").click();
    await calculator.getByLabel("JSON", { exact: true }).fill(bundle);
    await calculator.getByRole("button", { name: "Преглед и тест" }).click();
    await calculator.getByRole("button", { name: "Потвърди запис" }).click();
    try { await calculator.waitFor({ state: "hidden", timeout: 5000 }); }
    catch (error) {
      const current = await page.evaluate(() => ({
        url: location.href, busy: document.querySelector("#calculator-actions").inert, state: history.state,
      }));
      throw new Error(JSON.stringify({ current, status: await calculator.locator("#calculator-status").innerText() }), { cause: error });
    }
    const open = page.locator("#entries").getByRole("button", { name: model.name, exact: true });
    await open.evaluate(button => button.scrollIntoView());
    await open.click();
    const libraryScroll = await page.evaluate(() => history.state.position.scroll);
    assert.ok(libraryScroll > 0);
    await calculator.getByRole("heading", { name: model.name }).waitFor();
    assert.match(page.url(), /#calculator=/);
    assert.equal(await calculator.evaluate(element => element.tagName), "SECTION");
    assert.equal(await calculator.getByRole("radio", { name: "MERIVOBOX" }).getAttribute("aria-checked"), "true");
    assert.equal(await calculator.getByRole("radiogroup", { name: "Допълнителен избор" }).getByRole("radio").count(), 2);
    assert.ok(await calculator.getByRole("combobox", { name: "Дължина" }).isEnabled());
    assert.equal(await calculator.locator("p[data-style-color=red]").innerText(), "Допустима широчина: 150–250 мм");
    await calculator.getByRole("radio", { name: "TANDEMBOX" }).click();
    await calculator.getByRole("combobox", { name: "Допълнителен избор" }).waitFor();
    assert.equal(await calculator.getByRole("combobox", { name: "Допълнителен избор" }).inputValue(), "10");
    assert.equal(await calculator.getByText("Монтажна справка").isVisible(), false);
    assert.equal(await calculator.getByRole("button", { name: pdfViewerName() }).count(), 0);
    await calculator.getByRole("radio", { name: "MERIVOBOX" }).click();
    await calculator.getByRole("button", { name: pdfViewerName() }).waitFor();
    await calculator.getByRole("textbox", { name: "Отстояние" }).fill("21");
    await calculator.getByText("36", { exact: true }).waitFor();
    assert.equal(await calculator.getByText(/Резултат \d/).count(), 0);
    const green = calculator.locator("p[data-style-color=green]");
    const lightColor = await green.evaluate(el => getComputedStyle(el).color);
    await page.emulateMedia({ colorScheme: "dark" });
    assert.notEqual(await green.evaluate(el => getComputedStyle(el).color), lightColor);
    await page.goBack();
    await calculator.waitFor({ state: "hidden" });
    try { await page.waitForFunction(scroll => Math.abs(window.scrollY - scroll) <= 3, libraryScroll, { timeout: 5000 }); }
    catch (error) { throw new Error(`Scroll ${await page.evaluate(() => window.scrollY)} instead of ${libraryScroll}`, { cause: error }); }
    await page.goForward();
    await calculator.getByRole("textbox", { name: "Отстояние" }).waitFor();
    assert.equal(await calculator.getByRole("textbox", { name: "Отстояние" }).inputValue(), "21");
    if (engine === "webkit") offlineAtOrigin = true;
    else await context.setOffline(true);
    await page.reload();
    await calculator.getByRole("button", { name: pdfViewerName() }).click();
    await pdfViewer.locator("canvas").first().waitFor();
    await pdfViewer.getByText("1 / 2", { exact: true }).waitFor();
    const downloading = page.waitForEvent("download");
    await pdfViewer.getByRole("button", { name: "Изтегли" }).click();
    assert.deepEqual(await readFile(await (await downloading).path()), pdf);
    await pdfViewer.getByRole("button", { name: "Назад към калкулатора" }).click();
    await calculator.getByRole("button", { name: "Назад" }).click();
    await page.getByRole("heading", { name: "Чекмеджета", exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

function pdfViewerName() { return model.layout.find(item => item.kind === "pdf").name; }
