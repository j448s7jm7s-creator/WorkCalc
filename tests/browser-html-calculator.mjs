import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER ?? "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT ?? "playwright");
const dist = new URL("../dist/", import.meta.url);
const profiles = engine === "webkit" ? ["iPhone 13"] : ["Desktop Chrome", "Pixel 7"];
const type = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", json: "application/json" };

test("library HTML documents, offline inputs and sandbox in " + engine, { timeout: 240_000 }, async t => {
  let offlineAtOrigin = false;
  const network = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path.startsWith("/probe/")) {
      network.push(path);
      res.writeHead(204).end();
      return;
    }
    if (offlineAtOrigin) return res.writeHead(503).end();
    const file = path.slice(1) || "index.html";
    try {
      const body = await readFile(new URL(file, dist));
      res.writeHead(200, { "Content-Type": type[file.split(".").at(-1)] ?? "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    for (const profile of profiles) await t.test(profile, async () => {
      offlineAtOrigin = false;
      network.length = 0;
      const context = await browser.newContext({ ...devices[profile], colorScheme: "dark" });
      try {
        const page = await context.newPage();
        await page.goto(base);
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        const dialog = page.locator("#html-dialog");
        const frame = dialog.frameLocator("iframe");
        const add = page.locator("#library-add summary");
        const entries = page.locator("#entries");
        const close = async () => {
          await dialog.getByRole("button", { name: "Назад", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
        };
        async function fromFile(fileName, data) {
          await add.click();
          const selection = page.waitForEvent("filechooser");
          await page.locator("#import-html").click();
          await (await selection).setFiles({ name: fileName, mimeType:"text/html", buffer: data });
          await dialog.getByRole("heading", { name: "Преглед на HTML калкулатор" }).waitFor();
        }
        async function save() {
          await dialog.getByRole("button", { name:"Запази в папката" }).click();
          await dialog.waitFor({ state: "hidden" });
        }
        await add.click();
        await page.getByRole("button", { name: "Нова папка", exact: true }).click();
        await page.locator("#entry-dialog").getByRole("textbox", { name: "Име" }).fill("Мебели");
        await page.locator("#confirm").click();
        await entries.getByRole("button", { name: "Мебели", exact: true }).click();
        await fromFile("drawer-fronts.html", await readFile(new URL("examples/drawer-fronts.html", dist)));
        assert.equal(await dialog.locator("iframe").getAttribute("sandbox"), "allow-scripts");
        await frame.getByText("Остатък: 96 мм", { exact: true }).waitFor();
        assert.equal(await frame.locator("body").evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), true);
        assert.equal(await frame.getByRole("button", { name: "Ръчни", exact:true }).count(), 1);
        await frame.getByRole("button", { name: "Ръчни", exact:true }).click();
        const field = frame.getByRole("spinbutton", { name: "Чело 1", exact:true });
        await field.fill("400");
        await frame.getByText("Превишение: 76 мм", { exact: true }).waitFor();
        assert.equal(await frame.locator("body").evaluate(() => WorkCalc.save({ mode:"manual" })), false);
        await save();
        await entries.getByRole("button", { name: "Разпределение на мебелни чела", exact:true }).click();
        await frame.getByText("Остатък: 96 мм", { exact:true }).waitFor();
        await frame.getByRole("button", { name:"Ръчни", exact:true }).click();
        await field.fill("420");
        await frame.getByText("Превишение: 96 мм", { exact:true }).waitFor();
        const drawing = frame.getByRole("img", { name:"Разпределение на челата" });
        const before = (await drawing.boundingBox()).width;
        await frame.getByRole("button", { name:"Увеличи чертежа" }).click();
        assert.ok((await drawing.boundingBox()).width > before);
        await dialog.getByRole("button", { name:"Цял екран", exact:true }).click();
        assert.ok(await dialog.evaluate(el => Math.abs(el.clientWidth - innerWidth) <= 4));
        await close();

        if (engine === "webkit") offlineAtOrigin = true;
        else await context.setOffline(true);
        await page.reload();
        await entries.getByRole("button", { name: "Мебели", exact:true }).click();
        await entries.getByRole("button", { name: "Разпределение на мебелни чела", exact:true }).click();
        await frame.getByText("Превишение: 96 мм", { exact:true }).waitFor();
        assert.equal(await field.inputValue(), "420");
        const snapshot = await page.evaluate(async () => {
          const s = await import("./storage.js");
          const db = await s.openLibrary();
          try { return await s.listEntries(db); } finally { db.close(); }
        });
        assert.equal(snapshot.find(row => row.kind === "html").parentId, snapshot.find(row => row.kind === "folder").id);

        if (engine === "webkit") offlineAtOrigin = false;
        else await context.setOffline(false);
        await close();
        await fromFile("drilling-canvas.htm", await readFile(new URL("examples/drilling-canvas.htm", dist)));
        await frame.getByText(/4 отвора · 166,67 мм/).waitFor();
        await frame.locator("canvas").waitFor();
        await close();

        await add.click();
        await page.locator("#paste-html").click();
        const source = `<html><head class="test"><title>Контролна страница</title></head><body>
          <output id="report"></output><button type="button" id="leave">Пробна навигация</button>
          <img src="${base}probe/static-image"><script>
          const report = [];
          try { void parent.document; } catch (e) { report.push("parent blocked"); }
          try { void localStorage.length; } catch (e) { report.push("localStorage blocked"); }
          try { indexedDB.open("isolated"); } catch (e) { report.push("IndexedDB blocked"); }
          if (typeof RTCPeerConnection === "undefined") report.push("peer transport blocked");
          if (window.open("about:blank") === null) report.push("popup blocked");
          fetch("${base}probe/request").catch(()=>report.push("fetch blocked")).finally(()=>{
            document.querySelector("#report").textContent=report.join(", ");
          });
          const image = new Image(); image.src="${base}probe/dynamic-image"; document.body.append(image);
          document.querySelector("#leave").onclick=()=>{location.href="${base}probe/navigation";};
          </script></body></html>`;
        await dialog.getByRole("textbox", { name:"HTML код" }).fill(source);
        await dialog.getByRole("button", { name:"Преглед", exact:true }).click();
        await frame.getByText("parent blocked, localStorage blocked, IndexedDB blocked, peer transport blocked, popup blocked, fetch blocked").waitFor();
        await frame.getByRole("button", { name:"Пробна навигация" }).click();
        await page.waitForTimeout(300);
        assert.deepEqual(network, []);
        assert.equal(page.url(), base);
        await close();
        assert.equal(await entries.getByRole("button", { name:"Контролна страница", exact:true }).count(),0);
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
});
