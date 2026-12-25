import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { pinch } from "./pinch-fixture.mjs";
import { crc32, deflateSync } from "node:zlib";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER ?? "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT ?? "playwright");
const dist = new URL("../dist/", import.meta.url);
const profiles = engine === "webkit" ? ["iPhone 13", "Desktop Safari"] : ["Desktop Chrome", "Pixel 7"];

function largePNG() {
  const size = Buffer.alloc(13);
  size.writeUInt32BE(1600, 0);
  size.writeUInt32BE(1000, 4);
  size[8] = 8;
  function chunk(name, data) {
    const bytes = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(bytes));
    return Buffer.concat([length, bytes, crc]);
  }
  return "data:image/png;base64," + Buffer.concat([
    Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR", size),
    chunk("IDAT", deflateSync(Buffer.alloc(1601 * 1000))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
const type = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", json: "application/json" };

test("library HTML documents, offline inputs and sandbox in " + engine, { timeout: 240_000 }, async t => {
  let offlineAtOrigin = false;
  const network = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path.startsWith("/probe/")) {
      network.push(path);
      if (path === "/probe/manual") res.writeHead(200, { "Content-Type":"text/html; charset=utf-8" }).end("<h1>Пробна спецификация</h1>");
      else res.writeHead(204).end();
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
        assert.equal(await dialog.getByRole("button", { name:"Цял екран", exact:true }).count(),0);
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

        const long = `<!doctype html><title>Дълъг технически документ</title><style>body{margin:10px}</style>
          <a href="${base}probe/manual" target="_blank" id="manual">Техническа спецификация</a>
          <a href="#end">Към края</a>
          <label>Широчина <input id="width" value="650"></label>
          <img alt="Растерна схема" src="${largePNG()}" width="1600" height="1000">
          ${Array.from({ length:36 }, (_, i) => `<p style="height:3rem">Технически ред ${i+1}</p>`).join("")}
          <svg width="1500" height="1800" viewBox="0 0 1500 1800" style="width: 1500px !important; height: 1800px !important" data-workcalc-zoom role="img" aria-label="SVG схема">
            <rect id="bounds" x="0" y="0" width="1500" height="1800" fill="#187037"/>
          </svg>
          <p id="end">Край на документа</p>
          <script>
            const field = document.querySelector("#width");
            WorkCalc.load().then(values => { if (typeof values.width === "string") field.value = values.width; });
            field.addEventListener("input", () => { void WorkCalc.save({ width:field.value }); });
            // Script-only requests are not genuine link activations.
            document.querySelector("#manual").click();
            parent.postMessage({ type:"workcalc-html-v1:link", url:"${base}probe/forged" }, "*");
          </script>`;
        await fromFile("long-document.html", Buffer.from(long));
        await frame.getByRole("img", { name:"Растерна схема" }).waitFor();
        await save();
        await entries.getByRole("button", { name:"Дълъг технически документ", exact:true }).click();
        const raster = frame.getByRole("img", { name:"Растерна схема" });
        const vector = frame.getByRole("img", { name:"SVG схема" });
        const fit = await raster.evaluate(async image => {
          await image.decode();
          const bounds = image.getBoundingClientRect();
          return { width:bounds.width, height:bounds.height, center:bounds.x + bounds.width/2,
            original:[image.naturalWidth,image.naturalHeight], viewport:[innerWidth,innerHeight],
            horizontal:document.documentElement.scrollWidth };
        });
        assert.deepEqual(fit.original,[1600,1000]);
        assert.ok(fit.width <= fit.viewport[0]*.45 && fit.height <= fit.viewport[1]*.2);
        assert.ok(Math.abs(fit.width / fit.height - 1.6) < .02);
        assert.ok(Math.abs(fit.center - fit.viewport[0]/2) < 2);
        assert.ok(fit.horizontal <= fit.viewport[0]);
        const measure = await vector.evaluate(svg => {
          const block = svg.querySelector("#bounds").getBoundingClientRect();
          const viewport = svg.getBoundingClientRect();
          return { drawing:[block.width,block.height], bounds:[viewport.width,viewport.height],
            center:viewport.x + viewport.width/2, dimensions:[innerWidth,innerHeight] };
        });
        assert.ok(measure.bounds[0] <= measure.dimensions[0]*.45);
        assert.ok(measure.bounds[1] <= measure.dimensions[1]*.2);
        assert.ok(Math.abs(measure.center - measure.dimensions[0]/2) < 2);
        const resetZoom = frame.getByRole("button",{name:"Побери чертежа"});
        const decrease = frame.getByRole("button",{name:"Намали чертежа"});
        assert.equal(await resetZoom.textContent(),"50%");
        assert.equal(await decrease.isDisabled(),true);
        assert.ok(measure.drawing.every((value,i) => value <= measure.bounds[i] + 1));
        assert.ok(Math.abs(measure.drawing[0] / measure.drawing[1] - 1500/1800) < .01);
        assert.equal(await dialog.locator("#html-content").evaluate(el=>getComputedStyle(el).overflowY),"hidden");
        assert.ok(await dialog.evaluate(el => Math.abs(el.clientWidth - innerWidth) <= 4));

        const height = locator => locator.evaluate(el => el.getBoundingClientRect().height);
        const originalViewport = page.viewportSize();
        const narrow = { width: Math.min(originalViewport.width, 420), height: originalViewport.height - 180 };
        await page.setViewportSize(narrow);
        for (const [drawing, initial] of [[raster, fit.height], [vector, measure.bounds[1]]]) {
          assert.ok(Math.abs(await height(drawing) - initial) < 1, "The fit is fixed after opening");
          // A moving visual viewport can make the client-coordinate span
          // contract while the fingers are moving apart on the screen.
          assert.deepEqual(await pinch(drawing, { screen: 6, client: .65 }),
            { nativeSuppressed: true, singlePrevented: false });
          const enlarged = await height(drawing);
          assert.ok(enlarged > initial * 5, "Spreading increases size even when client coordinates contract");
          await page.setViewportSize({ ...narrow, height: narrow.height + 70 });
          assert.ok(Math.abs(await height(drawing) - enlarged) < 1, "A viewport resize leaves manual zoom intact");
          await page.setViewportSize(narrow);
          const viewport = drawing.locator("..");
          await viewport.evaluate(el => el.scrollTo(0, 0));
          await pinch(drawing, { screen: 1, slide: -65 });
          assert.equal(await viewport.evaluate(el => el.scrollLeft > 0 && el.scrollTop > 0), true);
          await pinch(drawing, { screen: .5, client: 1.3 });
          assert.ok(await height(drawing) < enlarged && await height(drawing) > initial);
          await pinch(drawing, { screen: .2, legacy: true });
          assert.ok(Math.abs(await height(drawing) - initial) < 1, "Safari gesture fallback returns to the same fit");
        }
        await page.setViewportSize(originalViewport);

        await frame.getByRole("textbox",{name:"Широчина"}).fill("713");
        assert.deepEqual(network, []);
        const tabs = [];
        context.on("page", opened => { tabs.push(opened); });
        const externalLink = frame.getByRole("link",{name:"Техническа спецификация"});
        assert.equal(await externalLink.evaluate(anchor => {
          const menu = new MouseEvent("contextmenu", { bubbles:true, cancelable:true });
          return anchor.dispatchEvent(menu);
        }),true, "The viewer leaves the context menu alone");
        if (devices[profile].hasTouch) await externalLink.tap();
        else await externalLink.click();
        const fallback = dialog.locator("#html-external");
        for (let attempt=0; !tabs.length && !await fallback.isVisible() && attempt<30; attempt++) await page.waitForTimeout(100);
        assert.equal(await fallback.isVisible(),false, "A single tap or click should open a new tab");
        await page.waitForFunction(()=>document.querySelector("#html-dialog").open);
        assert.equal(tabs.length,1);
        await tabs[0].getByRole("heading",{name:"Пробна спецификация"}).waitFor();
        assert.equal(await tabs[0].evaluate(()=>window.opener === null),true);
        assert.deepEqual(network,["/probe/manual"]);
        await tabs[0].close();
        assert.equal(await frame.getByRole("textbox",{name:"Широчина"}).inputValue(),"713");
        if (profile === "iPhone 13") {
          await page.evaluate(() => { window.open = () => null; });
          await externalLink.tap();
          await fallback.waitFor();
          await fallback.click();
          for (let attempt=0; tabs.length<2 && attempt<30; attempt++) await page.waitForTimeout(100);
          await tabs[1].getByRole("heading",{name:"Пробна спецификация"}).waitFor();
          await tabs[1].close();
        }

        const route = page.url();
        assert.match(route,/#html=/);
        await frame.getByRole("link",{name:"Към края"}).click();
        const end = frame.getByText("Край на документа",{exact:true});
        await end.waitFor();
        assert.equal(page.url(),route);
        await end.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
        const bottom = await end.evaluate(() => scrollY);
        assert.ok(bottom > 1000);
        const box = await vector.boundingBox();
        const frameBox = await dialog.locator("iframe").boundingBox();
        if (profile === "iPhone 13") {
          // The mobile WebKit driver has no wheel or swipe API. Exercise its
          // document scroller here; the desktop WebKit case uses a wheel.
          await end.evaluate(() => window.scrollBy(0,-520));
        } else {
          await page.mouse.move(frameBox.x + 30, Math.max(frameBox.y + 10, Math.min(box.y + box.height / 2, frameBox.y + frameBox.height - 30)));
          await page.mouse.wheel(0,-520);
        }
        await end.evaluate(() => new Promise(resolve => setTimeout(resolve,300)));
        assert.ok(await end.evaluate(() => scrollY) < bottom, "Scrolling up from the bottom reaches the main frame scroller");
        await vector.scrollIntoViewIfNeeded();
        if (profile === "Pixel 7") {
          const client = await context.newCDPSession(page);
          try {
            const bounds = await vector.boundingBox();
            const x = Math.round(bounds.x + bounds.width / 2);
            const y = Math.round(Math.max(bounds.y,frameBox.y) + 35);
            const touchPoints = span => [{ x:x-span,y,id:0 },{ x:x+span,y,id:1 }];
            await client.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:touchPoints(20)});
            await client.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:touchPoints(45)});
            // Keep the second movement after touch events have reached the frame.
            await client.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:touchPoints(60)});
            const expanded = await height(vector);
            assert.ok(expanded > measure.bounds[1]);
            await client.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:touchPoints(34)});
            await client.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
            assert.ok(await height(vector) < expanded && await height(vector) > measure.bounds[1]);
            await frame.getByRole("button",{name:"Побери чертежа"}).click();
          } finally { await client.detach(); }
        }
        const heightAtMinimum = await vector.evaluate(svg=>Math.round(svg.getBoundingClientRect().height));
        await frame.getByRole("button",{name:"Увеличи чертежа"}).click();
        assert.equal(await vector.evaluate(svg=>getComputedStyle(svg.parentElement).overflowY),"auto");
        assert.ok(await vector.evaluate(svg=>svg.getBoundingClientRect().height) > measure.bounds[1]);
        assert.equal(await resetZoom.textContent(),"75%");
        await resetZoom.click();
        assert.equal(await decrease.isDisabled(),true);
        assert.equal(await vector.evaluate(svg=>Math.round(svg.getBoundingClientRect().height)),heightAtMinimum);
        await frame.getByRole("button",{name:"Увеличи чертежа"}).click();

        await page.reload();
        await frame.getByRole("textbox",{name:"Широчина"}).waitFor();
        await frame.getByRole("textbox",{name:"Широчина"}).evaluate(async el => {
          await WorkCalc.load();
          await Promise.resolve();
          if (el.value !== "713") throw Error("Stored value was not restored");
        });
        assert.equal(await vector.evaluate(svg=>Math.round(svg.getBoundingClientRect().height)),Math.round(measure.bounds[1]));
        await page.goBack();
        await dialog.waitFor({state:"hidden"});
        await entries.getByRole("button",{name:"Дълъг технически документ",exact:true}).waitFor();
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
});
