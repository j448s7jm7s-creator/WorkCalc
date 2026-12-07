import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const playwright = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const engine = process.env.WORKCALC_BROWSER || "chromium";
const ref = name => ({ ref: name });
const op = (name, ...args) => ({ op: name, args });
const model = {
  name: "Проверка на размерите",
  parameters: [
    ["w", "Ширина", 1764], ["n", "Брой", 2], ["z", "Число", 99],
    ["h", "Височина", 1764], ["d", "Число", 50], ["k", "Число", 50],
  ].map(([id, label, value]) => ({ id, label, default: value })),
  constants: [], tables: [],
  formulas: [
    { id: "width", expression: op("sub", op("div", ref("w"), ref("n")), ref("d")) },
    { id: "height", expression: op("sub", ref("h"), ref("k")) },
    { id: "dependent", expression: op("add", ref("width"), ref("n")) },
  ],
  results: [["r1", "width", "Един брой"], ["r2", "height", "Точен размер"], ["r3", "dependent", "Зависим"]]
    .map(([id, ref, label]) => ({ id, ref, label })),
  layout: ["w", "n", "z", "r1", "h", "d", "r2", "k", "r3"]
    .map(ref => ({ kind: ref.startsWith("r") ? "result" : "input", ref })),
};

test(`въвеждане и надеждност на калкулатора в ${engine}`, async t => {
  const dist = new URL("../dist/", import.meta.url);
  const mime = { js: "text/javascript", css: "text/css", html: "text/html", json: "application/json", mjs: "text/javascript", wasm: "application/wasm" };
  const server = createServer(async (req, res) => {
    const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
    try {
      res.writeHead(200, { "Content-Type": mime[file.split(".").at(-1)] ?? "application/octet-stream" })
        .end(await readFile(new URL(file, dist)));
    } catch { res.destroy(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const browser = await playwright[engine].launch(engine === "chromium" ? {
    executablePath: process.env.SHOPDRAW_CHROMIUM,
    args: process.env.WORKCALC_LIVE_URL ? ["--ignore-certificate-errors"] : [],
  } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(process.env.WORKCALC_LIVE_URL || `http://127.0.0.1:${server.address().port}/`);
    await page.getByText("Готово за работа офлайн", { exact: true }).waitFor();
    assert.equal(await page.locator("#app-version").textContent(), "1.0.7");
    await page.evaluate(async definition => {
      const storage = await import("./storage.js");
      const db = await storage.openLibrary();
      await storage.saveCalculators(db, [definition]);
      db.close();
    }, model);
    const dialog = page.locator("#calculators-dialog");
    const open = async () => {
      await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
      await dialog.getByRole("button", { name: model.name, exact: true }).click();
    await dialog.locator(".calculator-inline-result").first().waitFor();
      await dialog.getByText("Проверка на размерите", { exact: true }).waitFor();
    };
    await open();
    const field = index => dialog.getByRole("textbox").nth(index);
    const result = () => dialog.locator(".calculator-inline-result").allTextContents();
    const check = async (one, two, three) => assert.deepEqual(await result(),
      [`Един брой: ${one}`, `Точен размер: ${two}`, `Зависим: ${three}`]);
    await check("832", "1714", "834");
    await field(2).fill("43");
    await check("832", "1714", "834");
    await dialog.getByText("Не участва в изчисленията", { exact: true }).waitFor();
    await field(4).fill("");
    await check("—", "1714", "—");
    await field(4).press("4");
    await check("878", "1714", "880");
    await field(4).press("3");
    await check("839", "1714", "841");
    await field(1).fill("");
    await check("—", "1714", "—");
    await field(1).fill("0");
    await check("—", "1714", "—");
    await field(3).fill("1800");
    await check("—", "1750", "—");
    await field(1).evaluate(input => input.blur());
    await check("—", "1750", "—");

    // A user-gesture clipboard write, then the platform's paste keystroke.
    if (engine === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => {
      const button = document.createElement("button");
      button.textContent = "Зареди клипборда";
      button.onclick = async () => {
        await navigator.clipboard.writeText("2,0");
        button.dataset.ready = "yes";
      };
      document.querySelector("#calculator-actions").append(button);
    });
    const seed = dialog.getByRole("button", { name: "Зареди клипборда" });
    await seed.click();
    await page.waitForFunction(() => document.querySelector('[data-ready="yes"]'));
    await field(1).selectText();
    await field(1).press("Control+v");
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some(input => input.value === "2,0"));
    await check("839", "1750", "841");
    await seed.evaluate(button => button.remove());

    const mutate = await dialog.evaluate(dialog => {
      const inputs = dialog.querySelectorAll(".calculator-number-row input");
      const snapshots = [];
      for (const [index, raw] of [[4, "4"], [4, "45"], [3, "1900"], [4, ""], [4, "55"], [4, "56"]]) {
        inputs[index].value = raw;
        inputs[index].dispatchEvent(new Event("input", { bubbles: true }));
        snapshots.push([...dialog.querySelectorAll(".calculator-inline-result")].map(node => node.textContent));
      }
      return snapshots;
    });
    assert.deepEqual(mutate, [
      ["Един брой: 878", "Точен размер: 1750", "Зависим: 880"],
      ["Един брой: 837", "Точен размер: 1750", "Зависим: 839"],
      ["Един брой: 837", "Точен размер: 1850", "Зависим: 839"],
      ["Един брой: —", "Точен размер: 1850", "Зависим: —"],
      ["Един брой: 827", "Точен размер: 1850", "Зависим: 829"],
      ["Един брой: 826", "Точен размер: 1850", "Зависим: 828"],
    ]);
    const lock = dialog.getByRole("button", { name: "Заключи Число", exact: true }).nth(1);
    await lock.click();
    await dialog.getByText("Полето е заключено.", { exact: true }).waitFor();
    await check("826", "1850", "828");
    assert.equal(await field(4).getAttribute("readonly"), "");
    await dialog.getByRole("button", { name: "Отключи Число", exact: true }).click();
    await dialog.getByText("Полето е отключено.", { exact: true }).waitFor();
    await check("826", "1850", "828");
    await dialog.getByRole("button", { name: "Назад", exact: true }).click();
    await dialog.getByRole("button", { name: model.name, exact: true }).click();
    await dialog.locator(".calculator-inline-result").first().waitFor();
    await check("826", "1850", "828");
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    if (engine === "webkit" && !process.env.WORKCALC_LIVE_URL) {
      // Physically stop the origin, leaving WebKit's Service Worker network process running.
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      const response = await page.goto(new URL("?offline=1", page.url()).href);
      assert.equal(response.status(), 200);
    } else {
      await context.setOffline(true);
      await page.reload();
    }
    await open();
    await check("826", "1850", "828");
    await field(1).fill("");
    await check("—", "1850", "—");
    await page.evaluate(() => {
      // Capture the value passed to the browser clipboard API in both engines.
      navigator.clipboard.writeText = async value => { window.workcalcCopied = value; };
    });
    await dialog.locator("summary[aria-label='Още действия']").click();
    await dialog.getByRole("button", { name: "Копирай резултатите", exact: true }).click();
    assert.equal(await page.evaluate(() => window.workcalcCopied), "Проверка на размерите\nТочен размер: 1850");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
