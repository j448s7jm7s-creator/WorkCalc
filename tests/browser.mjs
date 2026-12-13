import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { makePDF } from "./pdf-fixture.mjs";
import { makeZip } from "./zip-fixture.mjs";

const require = createRequire(import.meta.url);
const playwright = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const engine = process.env.WORKCALC_BROWSER || "chromium";
const mimeTypes = {
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  webmanifest: "application/manifest+json",
  png: "image/png",
  mjs: "text/javascript",
  svg: "image/svg+xml",
  gif: "image/gif",
  wasm: "application/wasm",
};

test("статичен PWA проект, локално хранилище и работа офлайн", async t => {
  const dist = new URL("../dist/", import.meta.url);
  const paths = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => relative(fileURLToPath(dist), `${entry.parentPath}/${entry.name}`));
  const files = await Promise.all(paths.map(async name => [name, await readFile(new URL(name, dist))]));
  const assets = new Map(files);

  let offlineAtOrigin = false;
  const server = createServer((request, response) => {
    if (offlineAtOrigin) return response.writeHead(503).end();
    const { pathname } = new URL(request.url, "http://localhost");
    const file = pathname === "/shopdraw/" ? "index.html" : pathname.replace(/^\/shopdraw\//, "");
    if (!assets.has(file)) {
      response.writeHead(404).end();
      return;
    }
    const extension = file.split(".").at(-1);
    response.writeHead(200, { "Content-Type": mimeTypes[extension] ?? "application/octet-stream" }).end(assets.get(file));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/shopdraw/`;
  const browser = await playwright[engine].launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    async function visibleBack(control) {
      assert.equal(await control.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(191, 255, 0)");
      assert.ok(await control.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.top >= 0 && bounds.bottom < innerHeight;
      }));
    }
    await page.goto(url);
    await page.getByText("Готово за работа офлайн", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "bg");
    await page.getByText("Версия 2.5.3", { exact: true }).click();
    await page.getByRole("button", { name: "Провери за обновяване" }).click();
    await page.getByText("Заредената версия е актуална.", { exact: true }).waitFor();
    await page.getByText("Версия 2.5.3", { exact: true }).click();
    await page.getByText("Инсталиране", { exact: true }).click();
    assert.equal(await page.getByText(/Добавяне към началния екран/).isVisible(), true);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `viewport ${width}`);
    }

    const manifest = await (await context.request.get(new URL("manifest.webmanifest", url).href)).json();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "./");
    for (const icon of manifest.icons) {
      const png = await (await context.request.get(new URL(icon.src, url).href)).body();
      assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
    }

    const stores = await page.evaluate(async () => {
      const { openLibrary } = await import("./storage.js");
      const database = await openLibrary();
      const names = Array.from(database.objectStoreNames);
      database.close();
      return names;
    });
    assert.deepEqual(stores, ["backupState", "calculatorImages", "calculators", "documentLinks", "entries", "notes", "pdfs", "thumbnails"]);

    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    if (engine === "webkit") offlineAtOrigin = true;
    else await context.setOffline(true);
    for (const path of ["?offline=1", "index.html"]) {
      const navigation = await page.goto(new URL(path, url).href);
      assert.equal(navigation.status(), 200);
      if (engine === "chromium") assert.equal(navigation.fromServiceWorker(), true);
      await page.getByRole("heading", { name: "Библиотеката е празна" }).waitFor();
      await page.getByText("Готово за работа офлайн", { exact: true }).waitFor();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const modal = page.getByRole("dialog");
    async function addFolder(name) {
      await page.locator("#library-add summary").click();
      await page.getByRole("button", { name: "Нова папка" }).click();
      await modal.getByLabel("Име").fill(name);
      await modal.getByRole("button", { name: "Запази" }).click();
      await page.getByRole("button", { name, exact: true }).waitFor();
    }

    await addFolder("Чертежи");
    await page.getByRole("button", { name: "Чертежи", exact: true }).click();
    await addFolder("Подпапка");
    const pdf = makePDF(4);
    const duplicatePDFs = [
      { name: "Монтаж.pdf", mimeType: "application/pdf", buffer: pdf },
      { name: "монтаж.PDF", mimeType: "application/pdf", buffer: pdf },
    ];
    await page.locator("#pdf-picker").setInputFiles(duplicatePDFs);
    await page.getByText("монтаж (2).pdf", { exact: true }).waitFor({ timeout: 5000 }).catch(async error => {
      console.error(await page.locator("#library").innerText(), await page.locator("#storage-status").textContent(), errors);
      throw error;
    });
    await page.getByLabel("Действия за Монтаж.pdf", { exact: true }).click();
    await page.getByRole("button", { name: "Преименувай" }).click();
    await modal.getByLabel("Име").fill("Схема");
    await modal.getByRole("button", { name: "Запази" }).click();
    await page.getByText("Схема.pdf", { exact: true }).waitFor();
    await page.getByLabel("Действия за Схема.pdf").click();
    await page.getByRole("button", { name: "Премести", exact: true }).click();
    await modal.getByRole("button", { name: "Чертежи", exact: true }).click();
    await modal.getByRole("button", { name: "Подпапка", exact: true }).click();
    await modal.getByRole("button", { name: "Премести тук" }).click();
    await page.getByText("Промяната е запазена.", { exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Чертежи", exact: true }).click();
    await page.getByRole("button", { name: "Подпапка", exact: true }).click();
    await page.getByText("Схема.pdf", { exact: true }).waitFor();

    const persistedBytes = await page.evaluate(async () => {
      const { openLibrary, listEntries } = await import("./storage.js");
      const database = await openLibrary();
      const entry = (await listEntries(database)).find(item => item.name === "Схема.pdf");
      const blob = await new Promise((resolve, reject) => {
        const request = database.transaction("pdfs").objectStore("pdfs").get(entry.id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    assert.deepEqual(persistedBytes, [...pdf]);

    const search = page.getByRole("searchbox", { name: "Търсене в библиотеката" });
    await search.fill("СХЕМА");
    await page.getByText("Библиотека / Чертежи / Подпапка").waitFor();
    await page.locator("#entries .entry-kind img").waitFor();
    await page.getByRole("button", { name: "Схема.pdf", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "1 / 4");
    const viewport = page.locator("#pdf-scroll");
    await viewport.locator('canvas').first().waitFor();
    await viewport.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "4 / 4");
    await page.waitForFunction(async () => {
      const { openLibrary, listEntries } = await import("./storage.js");
      const db = await openLibrary();
      try { return (await listEntries(db)).some(entry => entry.name === "Схема.pdf" && entry.lastPage === 4); }
      finally { db.close(); }
    });
    await visibleBack(page.locator("#pdf-close"));
    const downloadPending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Изтегли" }).click();
    const download = await downloadPending;
    assert.deepEqual(await readFile(await download.path()), pdf);
    await page.getByRole("button", { name: "Назад към библиотеката" }).click();
    await page.reload();
    await search.fill("схема");
    await page.getByRole("button", { name: "Схема.pdf", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "4 / 4");
    await page.getByRole("button", { name: "Назад към библиотеката" }).click();
    await search.fill("");
    await page.getByRole("button", { name: "Чертежи", exact: true }).click();
    await page.getByRole("button", { name: "Подпапка", exact: true }).click();

    await page.getByLabel("Действия за Схема.pdf").click();
    await page.getByRole("button", { name: "Изтрий", exact: true }).click();
    await modal.getByRole("button", { name: "Отказ" }).click();
    assert.equal(await page.getByRole("button", { name: "Схема.pdf", exact: true }).isVisible(), true);
    await page.getByLabel("Действия за Схема.pdf").click();
    await page.getByRole("button", { name: "Изтрий", exact: true }).click();
    await modal.getByRole("button", { name: "Изтрий", exact: true }).click();
    await page.getByText("Папката е празна", { exact: true }).waitFor();
    const zip = makeZip([
      { name: "ZIP папка/План.pdf", data: pdf, deflate: true },
      { name: "ZIP папка/Бележки.txt", data: "текст" },
    ]);
    await page.locator("#zip-picker").setInputFiles({ name: "Library.zip", mimeType: "application/zip", buffer: zip });
    const zipDialog = page.getByRole("dialog", { name: "Импортирай ZIP архив" });
    await zipDialog.getByText(/1 PDF, 1 папки/).waitFor();
    await zipDialog.getByText("Целева папка: Библиотека / Чертежи / Подпапка", { exact: true }).waitFor();
    await zipDialog.getByRole("button", { name: "Импортирай", exact: true }).click();
    await zipDialog.getByText(/Импортирани PDF файлове: 1. Пропуснати файлове: 1/).waitFor();
    await zipDialog.getByRole("button", { name: "Готово", exact: true }).click();
    await page.getByRole("button", { name: "ZIP папка", exact: true }).click();
    await page.getByRole("button", { name: "План.pdf", exact: true }).waitFor();
    const calculatorGuide = await readFile(new URL("../CALCULATOR_FORMAT.md", import.meta.url), "utf8");
    const calculatorJSON = calculatorGuide.split("## Пример за два калкулатора")[1].match(/```json\n([\s\S]+?)\n```/u)[1];
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    const calculatorDialog = page.locator("#calculators-dialog");
    await calculatorDialog.getByText("Все още няма записани калкулатори.").waitFor();
    const calculatorFile = page.waitForEvent("filechooser");
    await calculatorDialog.getByRole("button", { name: "Импортирай JSON" }).click();
    await (await calculatorFile).setFiles({
      name: "calculators.json", mimeType: "application/json", buffer: Buffer.from(calculatorJSON),
    });
    await calculatorDialog.getByText("Предварителен преглед · 2 калкулатора").waitFor();
    await calculatorDialog.getByLabel("Ширина (mm)").fill("700");
    await calculatorDialog.getByText("Дължина на рафта: 664 mm").waitFor();
    await calculatorDialog.getByRole("button", { name: "Потвърди запис" }).click();
    await calculatorDialog.getByRole("button", { name: "Рафт между страници", exact: true }).click();
    const more = () => calculatorDialog.getByLabel("Още действия", { exact: true }).click();
    await more();
    const jsonDownload = page.waitForEvent("download");
    await calculatorDialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await jsonDownload).path(), "utf8"));
    assert.deepEqual(exported.calculators, JSON.parse(calculatorJSON).calculators.slice(0, 1));
    await calculatorDialog.getByRole("button", { name: "Назад", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Нов калкулатор", exact: true }).click();
    await calculatorDialog.getByLabel("Име на калкулатора").fill("Тест на конструктора");
    const formula = index => calculatorDialog.getByRole("region", { name: `Формула ${index}`, exact: true });
    const first = formula(1);
    const second = formula(2);
    await first.getByLabel("Пояснение 1", { exact: true }).fill("Таван");
    await first.getByLabel("Число 1", { exact: true }).fill("18");
    await first.getByRole("button", { name: "+", exact: true }).click();
    await first.getByLabel("Пояснение 3", { exact: true }).fill("Пластина");
    await first.getByLabel("Число 3", { exact: true }).fill("0");
    assert.equal(await first.getByLabel("Резултат 1", { exact: true }).textContent(), "18");
    await first.getByLabel("Още действия за формулата").click();
    await first.getByLabel("Показвай резултата").uncheck();
    await first.getByLabel("Още действия за формулата").click();
    await calculatorDialog.getByRole("button", { name: "Добави формула", exact: true }).click();
    await second.getByLabel("Още действия за формулата").click();
    await second.getByRole("button", { name: "Вмъкни резултат · Формула 1", exact: true }).click();
    await second.getByRole("button", { name: "+", exact: true }).click();
    await second.getByLabel("Още действия за формулата").click();
    await second.getByRole("button", { name: "Вмъкни число · Таван", exact: true }).click();
    await second.getByLabel("Пояснение на резултат 2", { exact: true }).fill("Монтажна позиция");
    assert.equal(await second.getByLabel("Резултат 2", { exact: true }).textContent(), "36");
    await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await calculatorDialog.getByText("Монтажна позиция: 36", { exact: true }).waitFor();
    await calculatorDialog.getByLabel("Пластина", { exact: true }).fill("6");
    await calculatorDialog.getByText("Монтажна позиция: 42", { exact: true }).waitFor();
    const ceiling = calculatorDialog.getByLabel("Таван", { exact: true });
    assert.equal(await ceiling.getAttribute("inputmode"), "decimal");
    await ceiling.fill("18,5");
    await calculatorDialog.getByText("Монтажна позиция: 43", { exact: true }).waitFor();
    await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await ceiling.fill("18.25");
    await calculatorDialog.getByText("Монтажна позиция: 42,5", { exact: true }).waitFor();
    await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await more();
    assert.equal(await calculatorDialog.getByRole("button", { name: "Копирай резултатите", exact: true }).count(), 0);

    await page.reload();
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Тест на конструктора", exact: true }).click();
    await calculatorDialog.getByText("Монтажна позиция: 42,5", { exact: true }).waitFor();
    assert.equal(await ceiling.inputValue(), "18,25");
    assert.equal(await calculatorDialog.getByLabel("Име на калкулатора").count(), 0);
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 320, height: 640 });
      assert.equal(await calculatorDialog.evaluate(el => el.scrollWidth <= el.clientWidth), true, scheme);
    }

    await more();
    await calculatorDialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await second.getByRole("button", { name: "Смени знак +", exact: true }).click();
    await second.getByRole("button", { name: "×", exact: true }).click();
    assert.equal(await second.getByLabel("Резултат 2", { exact: true }).textContent(), "442,5625");
    await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await calculatorDialog.getByText("Монтажна позиция: 442,5625", { exact: true }).waitFor();
    await more();
    await calculatorDialog.getByRole("button", { name: "Връзки", exact: true }).click();
    const linksDialog = page.getByRole("dialog", { name: "Връзки", exact: true });
    const drawing = linksDialog.getByLabel("Съществуващ чертеж");
    const drawingValue = await drawing.locator("option").filter({ hasText: "План.pdf" }).getAttribute("value");
    await drawing.selectOption(drawingValue);
    await linksDialog.getByRole("button", { name: "Свържи", exact: true }).click();
    await linksDialog.getByText("Връзката е добавена.", { exact: true }).waitFor();
    await linksDialog.getByRole("button", { name: "Затвори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Чертеж", exact: true }).click();
    await page.getByRole("heading", { name: "План.pdf", exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "1 / 4");
    await page.locator("#pdf-scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "4 / 4");
    await page.getByRole("button", { name: "Калкулатор", exact: true }).click();
    await calculatorDialog.getByText("Монтажна позиция: 442,5625", { exact: true }).waitFor();
    assert.equal(await calculatorDialog.getByLabel("Таван", { exact: true }).inputValue(), "18,25");
    await calculatorDialog.getByRole("button", { name: "Чертеж", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "4 / 4");
    const pdfDialog = page.locator("#pdf-dialog");
    await pdfDialog.getByRole("button", { name: "Връзки", exact: true }).click();
    await linksDialog.getByRole("button", { name: "Премахни връзката с Тест на конструктора", exact: true }).click();
    await linksDialog.getByText("Връзката е премахната.", { exact: true }).waitFor();
    await linksDialog.getByRole("button", { name: "Създай свързан калкулатор", exact: true }).click();
    await calculatorDialog.getByLabel("Име на калкулатора").fill("Към чертежа");
    await first.getByLabel("Пояснение 1", { exact: true }).fill("Дължина");
    await first.getByLabel("Число 1", { exact: true }).fill("15");
    await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Чертеж", exact: true }).waitFor();
    await calculatorDialog.getByRole("button", { name: "Назад", exact: true }).click();
    await search.fill("КЪМ ЧЕРТЕЖА");
    await page.getByRole("button", { name: "Към чертежа", exact: true }).waitFor();
    await search.fill("");
    await page.locator("#library-add summary").click();
    await page.getByRole("button", { name: "Нова бележка", exact: true }).click();
    const note = page.getByRole("dialog", { name: "Нова бележка", exact: true });
    const text = note.getByRole("textbox", { name: "Текст на бележката" });
    await text.fill("Кирилица и φ");
    await text.evaluate(el => {
      const transfer = new DataTransfer();
      transfer.setData("text/html", '<b>Размер M6</b><img src="https://invalid.test/x" onerror="throw Error()"><script>throw Error()</script>');
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await note.getByText("Запазено", { exact: true }).waitFor();
    await visibleBack(note.locator("#note-close"));
    assert.equal(await text.locator("img, script").count(), 0);
    await note.getByRole("button", { name: "Назад към библиотеката" }).click();
    await search.fill("РАЗМЕР M6");
    await page.getByRole("button", { name: "Нова бележка", exact: true }).click();
    assert.equal(await text.locator("strong").textContent(), "Размер M6");
    await note.getByRole("button", { name: "Назад към библиотеката" }).click();
    await page.getByRole("button", { name: "Резервни копия", exact: true }).click();
    const backups = page.getByRole("dialog", { name: "Резервни копия", exact: true });
    await backups.getByRole("button", { name: "Създай резервно копие", exact: true }).click();
    const zipDownload = page.waitForEvent("download");
    await backups.getByRole("link", { name: "Изтегли ZIP", exact: true }).click();
    const file = await zipDownload;
    const backupBytes = await readFile(await file.path());
    await backups.getByRole("button", { name: "Затвори", exact: true }).click();
    await page.getByLabel("Действия за Нова бележка", { exact: true }).click();
    await page.getByRole("button", { name: "Изтрий", exact: true }).click();
    await modal.getByRole("button", { name: "Изтрий", exact: true }).click();
    await page.getByText("Няма съвпадения", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Резервни копия", exact: true }).click();
    await page.locator("#backup-file").setInputFiles({ name: file.suggestedFilename(), mimeType: "application/zip", buffer: backupBytes });
    const restore = backups.getByRole("button", { name: "Възстанови", exact: true });
    await restore.waitFor();
    assert.equal(await restore.isDisabled(), true);
    await backups.getByRole("checkbox").check();
    await restore.click();
    await backups.getByText("Библиотеката е възстановена.", { exact: true }).waitFor();
    await backups.getByRole("button", { name: "Затвори", exact: true }).click();
    await page.getByRole("button", { name: "Нова бележка", exact: true }).waitFor();
    for (const count of [1, 2, 3, 10]) {
      await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
      await calculatorDialog.getByRole("button", { name: "Нов калкулатор", exact: true }).click();
      const calculatorName = count === 2 ? "Tandembox" : `Проверка с ${count} формули`;
      await calculatorDialog.getByLabel("Име на калкулатора").fill(calculatorName);
      const expected = [];
      for (let row = 1; row <= count; row++) {
        if (row > 1) await calculatorDialog.getByRole("button", { name: "Добави формула", exact: true }).click();
        const current = formula(row);
        const [left, right] = row === 1 ? [564, 75] : [500, 24];
        await current.getByLabel("Пояснение 1", { exact: true }).fill(`Вход ${row}`);
        await current.getByLabel("Число 1", { exact: true }).fill(String(left));
        await current.getByRole("button", { name: "−", exact: true }).click();
        await current.getByLabel("Число 3", { exact: true }).fill(String(right));
        assert.equal(await current.getByLabel(`Резултат ${row}`, { exact: true }).textContent(), String(left - right));
        expected.push(`Резултат ${row}: ${left - right}`);
      }
      if (count === 2 && process.env.WORKCALC_SCREENSHOTS) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({path: `${process.env.WORKCALC_SCREENSHOTS}/constructor.png`});
      }
      await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
      const rendered = calculatorDialog.locator(".calculator-inline-result");
      await calculatorDialog.getByText(expected.at(-1), { exact: true }).waitFor();
      assert.deepEqual(await rendered.allTextContents(), expected);
      if (count === 2) {
        const ready = calculatorDialog.locator(".calculator-arranged");
        assert.deepEqual(await ready.locator(":scope > :not([hidden])").evaluateAll(items => items.map(item => item.tagName)),
          ["DIV", "DIV", "P", "HR", "DIV", "DIV", "P"]);
      }
      await page.reload();
      await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
      await calculatorDialog.getByRole("button", { name: calculatorName, exact: true }).click();
      await calculatorDialog.getByText(expected.at(-1), { exact: true }).waitFor();
      assert.deepEqual(await rendered.allTextContents(), expected);
      if (count === 2 && process.env.WORKCALC_SCREENSHOTS) {
        await calculatorDialog.getByRole("button", { name: "Заключи Вход 1", exact: true }).click();
        await calculatorDialog.getByText("Полето е заключено.", { exact: true }).waitFor();
        await page.screenshot({path: `${process.env.WORKCALC_SCREENSHOTS}/calculator.png`});
      }
      if (count === 10) {
        const input = calculatorDialog.getByLabel("Вход 1", { exact: true });
        await calculatorDialog.getByRole("button", { name: "Заключи Вход 1", exact: true }).click();
        await calculatorDialog.getByText("Полето е заключено.", { exact: true }).waitFor();
        assert.equal(await input.getAttribute("readonly"), "");
        await page.reload();
        await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
        await calculatorDialog.getByRole("button", { name: calculatorName, exact: true }).click();
        assert.equal(await input.getAttribute("readonly"), "");
        assert.equal(await input.inputValue(), "564");
        await calculatorDialog.getByRole("button", { name: "Отключи Вход 1", exact: true }).click();
        await calculatorDialog.getByText("Полето е отключено.", { exact: true }).waitFor();
        await input.fill("565");
        expected[0] = "Резултат 1: 490";
        await calculatorDialog.getByText(expected[0], { exact: true }).waitFor();
        await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
        assert.deepEqual(await rendered.allTextContents(), expected);
      }
      await more();
      assert.equal(await calculatorDialog.getByRole("button", { name: "Копирай резултатите", exact: true }).count(), 0);
      await calculatorDialog.getByRole("button", { name: "Назад", exact: true }).click();
      await calculatorDialog.getByRole("button", { name: "Затвори", exact: true }).click();
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Нов калкулатор", exact: true }).click();
    await calculatorDialog.getByLabel("Име на калкулатора").fill("Blum AVENTOS HK-XS");
    await first.getByLabel("Пояснение 1", { exact: true }).fill("Общ отстъп");
    await first.getByLabel("Число 1", { exact: true }).fill("100");
    await first.getByRole("button", { name: "+", exact: true }).click();
    await first.getByLabel("Пояснение 3", { exact: true }).fill("Преден кант");
    await first.getByLabel("Число 3", { exact: true }).fill("37");
    await first.getByLabel("Пояснение на резултат 1", { exact: true }).fill("Насрещник");
    await calculatorDialog.getByRole("button", { name: "Добави формула", exact: true }).click();
    await second.getByLabel("Още действия за формулата").click();
    await second.getByRole("button", { name: "Вмъкни число · Общ отстъп", exact: true }).click();
    await second.getByRole("button", { name: "+", exact: true }).click();
    await second.getByLabel("Пояснение 3", { exact: true }).fill("Позиция");
    await second.getByLabel("Число 3", { exact: true }).fill("40,5");
    await second.getByLabel("Пояснение на резултат 2", { exact: true }).fill("Вертикален размер");

    await calculatorDialog.getByRole("button", { name: "Подредба", exact: true }).click();
    const layout = calculatorDialog.getByRole("list", { name: "Подредба на елементите" });
    const addLayout = async kind => {
      await calculatorDialog.getByText("Добави елемент", { exact: true }).click();
      await calculatorDialog.getByRole("button", { name: kind, exact: true }).click();
    };
    await addLayout("Секция");
    await layout.getByRole("textbox", { name: "Секция", exact: true }).fill("Монтаж на страницата");
    assert.equal(await layout.locator('[data-kind="divider"]').count(), 1);
    await addLayout("Подзаглавие");
    await layout.getByRole("textbox", { name: "Подзаглавие", exact: true }).fill("Вертикално позициониране");
    await addLayout("Пояснение");
    await layout.getByRole("textbox", { name: "Пояснение", exact: true }).fill("37 мм от предния кант.");
    await addLayout("Изображение");
    const picture = await readFile(new URL("icons/icon-192.png", dist));
    await calculatorDialog.locator('.calculator-layout-editor input[type=file]').setInputFiles({
      name: "scheme.png", mimeType: "image/png", buffer: picture,
    });
    await layout.getByRole("textbox", { name: "Описание на изображението" }).fill("Техническа схема");
    const largeImage = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 512;
      const ctx = canvas.getContext("2d");
      const pixels = ctx.createImageData(512, 512);
      for (let offset = 0; offset < pixels.data.length; offset += 4) {
        pixels.data[offset] = Math.random() * 256;
        pixels.data[offset + 1] = Math.random() * 256;
        pixels.data[offset + 2] = Math.random() * 256;
        pixels.data[offset + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const largePicture = Buffer.from(largeImage, "base64");
    assert.ok(largePicture.length > 512 * 1024);
    for (let index = 1; index <= 2; index++) {
      await addLayout("Изображение");
      await calculatorDialog.locator('.calculator-layout-editor input[type=file]').setInputFiles({
        name: `detail-${index}.png`, mimeType: "image/png", buffer: largePicture,
      });
      await layout.getByRole("textbox", { name: "Описание на изображението" }).nth(index).fill(`Детайл ${index}`);
    }
    const move = async (item, direction, times = 1) => {
      for (let index = 0; index < times; index++) await item.getByRole("button", { name: direction }).click();
    };
    await move(layout.locator('[data-kind="section"]'), "Нагоре", 6);
    await move(layout.locator('[data-kind="subtitle"]'), "Нагоре", 2);
    await move(layout.locator('[data-kind="text"]'), "Нагоре", 2);
    await move(layout.locator('[data-kind="image"]').first(), "Нагоре", 2);
    const order = ["section", "input", "input", "result", "divider", "subtitle", "text", "image", "input", "result", "image", "image"];
    assert.deepEqual(await layout.getByRole("listitem").evaluateAll(items => items.map(item => item.dataset.kind)), order);
    assert.equal(await calculatorDialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await calculatorDialog.getByRole("button", { name: "Формули", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Подредба", exact: true }).click();
    assert.deepEqual(await layout.getByRole("listitem").evaluateAll(items => items.map(item => item.dataset.kind)), order);
    await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    const arranged = calculatorDialog.locator(".calculator-arranged");
    await arranged.getByText("Вертикален размер: 140,5", { exact: true }).waitFor();
    assert.deepEqual(await arranged.locator(":scope > :not([hidden])").evaluateAll(items => items.map(item => item.tagName)),
      ["H4", "DIV", "DIV", "P", "HR", "H5", "P", "BUTTON", "DIV", "P", "BUTTON", "BUTTON"]);
    const shared = arranged.getByLabel("Общ отстъп", { exact: true });
    assert.equal(await shared.count(), 1);
    await shared.fill("101");
    await arranged.getByText("Насрещник: 138", { exact: true }).waitFor();
    await arranged.getByText("Вертикален размер: 141,5", { exact: true }).waitFor();
    await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await arranged.getByRole("button", { name: "Заключи Общ отстъп", exact: true }).click();
    await calculatorDialog.getByText("Полето е заключено.", { exact: true }).waitFor();
    if (engine === "webkit") offlineAtOrigin = true;
    else await context.setOffline(true);
    await page.reload();
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Blum AVENTOS HK-XS", exact: true }).click();
    await arranged.getByText("Вертикален размер: 141,5", { exact: true }).waitFor();
    const schemeImage = arranged.getByRole("img", { name: "Техническа схема" });
    await schemeImage.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector(".calculator-arranged img")?.naturalWidth > 0);
    const enlargedName = "Детайл 1";
    await arranged.getByRole("button", { name: `Увеличи изображението · ${enlargedName}`, exact: true }).click();
    const enlarged = page.getByRole("dialog", { name: enlargedName, exact: true });
    await enlarged.getByRole("button", { name: "Действителен размер" }).click();
    assert.equal(await enlarged.getByRole("img").evaluate(image => image.naturalWidth), 512);
    await enlarged.getByRole("button", { name: "Затвори", exact: true }).click();
    await more();
    const exportedImageJSON = page.waitForEvent("download");
    await calculatorDialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const imageJSON = JSON.parse(await readFile(await (await exportedImageJSON).path(), "utf8"));
    const exportedImages = imageJSON.calculators[0].layout.filter(item => item.kind === "image");
    assert.equal(exportedImages.length, 3);
    assert.deepEqual(Buffer.from(exportedImages.find(item => item.alt === enlargedName).data.split(",")[1], "base64"), largePicture);
    assert.equal(await shared.inputValue(), "101");
    assert.equal(await shared.getAttribute("readonly"), "");
    assert.equal(await calculatorDialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await more();
    await calculatorDialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Подредба", exact: true }).click();
    await move(layout.locator('[data-kind="text"]'), "Нагоре");
    await calculatorDialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    assert.equal(await arranged.locator("p + h5").textContent(), "Вертикално позициониране");
    if (process.env.WORKCALC_SCREENSHOTS) await page.screenshot({path: `${process.env.WORKCALC_SCREENSHOTS}/sections.png`});
    await more();
    await calculatorDialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Подредба", exact: true }).click();
    await layout.getByRole("textbox", { name: "Секция", exact: true }).fill("Незаписана промяна");
    await calculatorDialog.getByRole("button", { name: "Назад", exact: true }).click();
    await arranged.getByRole("heading", { name: "Монтаж на страницата", exact: true }).waitFor();
    assert.equal(await arranged.getByText("Незаписана промяна", { exact: true }).count(), 0);
    await page.reload();
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Премести Blum AVENTOS HK-XS", exact: true }).click();
    await modal.getByRole("button", { name: "Чертежи", exact: true }).click();
    await modal.getByRole("button", { name: "Подпапка", exact: true }).click();
    await modal.getByRole("button", { name: "Премести тук", exact: true }).click();
    await modal.waitFor({ state: "hidden" });
    await search.fill("Blum");
    const resultRow = page.locator("#entries li").filter({ hasText: "Blum AVENTOS HK-XS" });
    assert.match(await resultRow.textContent(), /Чертежи.*Подпапка/u);
    await page.getByRole("button", { name: "Избери", exact: true }).click();
    await page.getByRole("checkbox", { name: "Избери Blum AVENTOS HK-XS", exact: true }).check();
    await search.fill("План.pdf");
    await page.getByRole("checkbox", { name: "Избери План.pdf", exact: true }).check();
    await page.getByRole("button", { name: "Премести избраните", exact: true }).click();
    await modal.getByRole("button", { name: "Премести тук", exact: true }).click();
    await modal.waitFor({ state: "hidden" });
    await page.reload();
    await page.locator("#entries").getByRole("button", { name: "Blum AVENTOS HK-XS", exact: true }).waitFor();
    await page.locator("#entries").getByRole("button", { name: "План.pdf", exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
      const storage = await import("./storage.js");
      const db = await storage.openLibrary();
      await storage.createFolder(db, null, "Навигация");
      const folder = (await storage.listEntries(db)).find(entry => entry.name === "Навигация");
      await storage.createFolder(db, folder.id, "Я — Вложена папка");
      for (let index = 0; index < 19; index++) await storage.createFolder(db, folder.id, `Папка ${index}`);
      await storage.saveCalculators(db, [{
        name: "Я — Дълъг калкулатор", parameters: [], constants: [{ id: "n", value: 1 }],
        tables: [], formulas: [], results: [{ id: "out", label: "Стойност", ref: "n" }],
        layout: Array.from({ length: 30 }, () => ({ kind: "text", text: "Дълъг документ за превъртане." })),
      }], undefined, { parentId: folder.id });
      db.close();
    });
    await page.reload();
    await page.getByRole("button", { name: "Навигация", exact: true }).click();
    const parentTitle = page.locator("#folder-title");
    const back = page.locator("#back");
    const child = page.getByRole("button", { name: "Я — Вложена папка", exact: true });
    await child.scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => window.scrollY);
    assert.ok(position > 0);
    await visibleBack(back);
    await child.click();
    assert.equal(await parentTitle.textContent(), "Я — Вложена папка");
    await back.click();
    assert.equal(await parentTitle.textContent(), "Навигация");
    assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - position) < 3);
    await page.getByRole("button", { name: "Я — Дълъг калкулатор", exact: true }).click();
    const calculatorBack = calculatorDialog.getByRole("button", { name: "Назад", exact: true });
    await calculatorBack.waitFor();
    assert.equal(await calculatorDialog.locator("#calculators-title").textContent(), "Я — Дълъг калкулатор");
    const openedAt = await page.evaluate(() => window.scrollY);
    await calculatorDialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(await calculatorDialog.evaluate(el => el.scrollTop > 100));
    await visibleBack(calculatorBack);
    await calculatorBack.click();
    await calculatorDialog.waitFor({ state: "hidden" });
    assert.equal(await parentTitle.textContent(), "Навигация");
    assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - openedAt) < 3);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
