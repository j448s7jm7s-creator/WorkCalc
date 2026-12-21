import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const dist = new URL("../dist/", import.meta.url);
const mime = { html:"text/html", css:"text/css", js:"text/javascript", json:"application/json", wasm:"application/wasm" };
const profiles = engine === "webkit" ? ["iPhone 13"] : ["Desktop Chrome", "Pixel 7"];

test(`drawer distribution and the 256-formula editor in ${engine}`, {timeout:120_000}, async t => {
  let offlineAtOrigin = false;
  const server = createServer(async (req,res) => {
    if (offlineAtOrigin) return res.writeHead(503).end();
    const file = new URL(req.url,"http://localhost").pathname.slice(1) || "index.html";
    try {
      const body = await readFile(new URL(file,dist));
      res.writeHead(200, {"Content-Type":mime[file.split(".").at(-1)] ?? "application/octet-stream"}).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const browser = await browserType.launch(engine === "chromium" ? {executablePath:process.env.SHOPDRAW_CHROMIUM} : {});
  try {
    for (const profile of profiles) await t.test(profile,async () => {
      offlineAtOrigin = false;
      const context = await browser.newContext(devices[profile]);
      try {
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror",error=>errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
        const screen = page.locator("#calculators-dialog");
        const entries = page.locator("#entries");
        const close = async () => {
          await screen.getByRole("button",{name:"Назад",exact:true}).click();
          await screen.waitFor({state:"hidden"});
        };
        async function importJSON(name) {
          await page.locator("#library-add summary").click();
          const selected = page.waitForEvent("filechooser");
          await page.locator("#import-calculator-json").click();
          const asset = new URL(`formats/${name}.example.json`,dist);
          await (await selected).setFiles(fileURLToPath(asset));
          const source = await readFile(asset,"utf8");
          await screen.getByRole("button",{name:"Потвърди запис"}).click();
          await screen.waitFor({state:"hidden"});
          await entries.getByRole("button",{name:JSON.parse(source).calculators[0].name,exact:true}).click();
        }
        await importJSON("drawer-distribution");
        const svg = screen.locator(".calculator-layout-diagram svg");
        const manual = screen.getByRole("textbox",{name:/^Ръчна височина 1/});
        const mode = screen.getByRole("radiogroup",{name:"Разпределение"});
        await svg.getByText("Остатък: 96 мм",{exact:true}).waitFor();
        assert.equal(await mode.getByRole("radio").count(),4);
        assert.equal(await manual.isVisible(),false);
        const noOverflow = () => screen.evaluate(el=>el.scrollWidth <= el.clientWidth &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth);
        assert.ok(await noOverflow());
        const opening = screen.getByRole("textbox",{name:/^Светла височина за челата/});
        await opening.fill("606");
        await mode.getByRole("radio",{name:"Равни",exact:true}).click();
        const fronts = svg.locator('rect[width="240"][opacity="0.24"]');
        assert.deepEqual(await fronts.evaluateAll(items=>items.map(el=>[el.getAttribute("y"),el.getAttribute("height")])),
          [["0","200"],["203","200"],["406","200"]]);
        await svg.locator('rect[y="0"][height="200"][opacity="0.4"]').waitFor();
        await mode.getByRole("radio",{name:"Пропорционални",exact:true}).click();
        assert.equal(await svg.locator('rect[opacity="0.4"]').count(),0);
        await mode.getByRole("radio",{name:"Ръчни",exact:true}).click();
        await manual.waitFor();
        await manual.fill("400");
        await svg.getByText("Превишение: 120 мм",{exact:true}).waitFor();
        await svg.locator('rect[y="606"][height="120"][opacity="0.55"]').waitFor();
        await svg.locator('rect[y="403"][height="175"]').first().waitFor();
        assert.ok(await manual.evaluate(el=>el===document.activeElement));
        const fourth = screen.getByRole("combobox",{name:"Чекмедже 4",exact:true});
        const fifth = screen.getByRole("combobox",{name:"Чекмедже 5",exact:true});
        await fourth.selectOption("1");
        await fifth.selectOption("2");
        assert.equal(await fronts.count(),5);
        await svg.getByText("Превишение: 378 мм",{exact:true}).waitFor();
        await mode.getByRole("radio",{name:"Равни",exact:true}).click();
        assert.equal(await manual.isVisible(),false);
        await mode.getByRole("radio",{name:"Ръчни",exact:true}).click();
        assert.equal(await manual.inputValue(),"400");
        assert.ok(await noOverflow());
        await screen.getByText("Стойността е запазена.",{exact:true}).waitFor();
        await page.reload();
        await svg.getByText("Превишение: 378 мм",{exact:true}).waitFor();
        await close();

        await importJSON("formula-limit");
        const result = screen.getByText("Краен резултат: 266 мм");
        await result.waitFor();
        if (profile === "Desktop Chrome") {
          await screen.getByLabel("Още действия",{exact:true}).click();
          await screen.getByRole("button",{name:"Редактирай структурата",exact:true}).click();
          assert.equal(await screen.locator("section.formula-sheet").count(),256);
          assert.equal(await screen.getByRole("button",{name:"Добави формула",exact:true}).isEnabled(),false);
          const first = screen.locator("section.formula-sheet").first();
          await first.getByLabel("Още действия за формулата",{exact:true}).click();
          await first.getByRole("button",{name:/Вмъкни число · Начало/}).waitFor();
          await first.getByLabel("Още действия за формулата",{exact:true}).click();
          await screen.getByRole("button",{name:"Запази калкулатора",exact:true}).click();
          await result.waitFor();
        }
        if (engine === "webkit") offlineAtOrigin = true;
        else await context.setOffline(true);
        await page.reload();
        await result.waitFor();
        assert.deepEqual(errors,[]);
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
});
