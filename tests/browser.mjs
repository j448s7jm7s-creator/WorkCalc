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
const { chromium } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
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

  const server = createServer((request, response) => {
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
  const browser = await chromium.launch({ executablePath: process.env.SHOPDRAW_CHROMIUM });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    await page.getByText("Готово за работа офлайн", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "bg");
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
    assert.deepEqual(stores, ["backupState", "calculators", "documentLinks", "entries", "notes", "pdfs", "thumbnails"]);

    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    for (const path of ["?offline=1", "index.html"]) {
      const navigation = await page.goto(new URL(path, url).href);
      assert.equal(navigation.fromServiceWorker(), true);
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
    await page.locator("#pdf-picker").setInputFiles([
      { name: "Монтаж.pdf", mimeType: "application/pdf", buffer: pdf },
      { name: "монтаж.PDF", mimeType: "application/pdf", buffer: pdf },
    ]);
    await page.getByText("монтаж (2).pdf", { exact: true }).waitFor();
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
    assert.equal(await page.getByText("Схема.pdf", { exact: true }).isVisible(), true);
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
    const calculatorDialog = page.getByRole("dialog", { name: "Калкулатори" });
    await calculatorDialog.getByText("Все още няма записани калкулатори.").waitFor();
    await page.locator("#calculator-files").setInputFiles({
      name: "calculators.json", mimeType: "application/json", buffer: Buffer.from(calculatorJSON),
    });
    await calculatorDialog.getByText("Предварителен преглед · 2 калкулатора").waitFor();
    await calculatorDialog.getByLabel("Ширина (mm)").fill("700");
    await calculatorDialog.getByText("Дължина на рафта: 664 mm").waitFor();
    await calculatorDialog.getByRole("button", { name: "Потвърди запис" }).click();
    await calculatorDialog.getByRole("button", { name: "Рафт между страници" }).click();
    const jsonDownload = page.waitForEvent("download");
    await calculatorDialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await jsonDownload).path(), "utf8"));
    assert.deepEqual(exported.calculators, JSON.parse(calculatorJSON).calculators.slice(0, 1));
    await calculatorDialog.getByRole("button", { name: "Назад", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Нов калкулатор", exact: true }).click();
    await calculatorDialog.getByLabel("Име на калкулатора").fill("Тест на конструктора");
    async function addNumber(value, hint, choices = "") {
      await calculatorDialog.getByRole("button", { name: "Число", exact: true }).click();
      await calculatorDialog.getByLabel("Стойност", { exact: true }).fill(value);
      await calculatorDialog.getByLabel("Пояснение (по избор)", { exact: true }).fill(hint);
      if (choices) await calculatorDialog.getByLabel(/Стойности за избор/).fill(choices);
      await calculatorDialog.getByRole("button", { name: "Добави поле", exact: true }).click();
    }
    await addNumber("18", "Таван");
    await calculatorDialog.getByRole("button", { name: "+", exact: true }).click();
    await addNumber("0", "Пластина", "0; 3; 6");
    await calculatorDialog.getByLabel("Показвай резултата").uncheck();
    await calculatorDialog.getByRole("button", { name: "Добави формула", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Резултат от формула", exact: true }).click();
    await calculatorDialog.getByLabel("Избери резултат").selectOption({ label: "R1" });
    await calculatorDialog.getByRole("button", { name: "Вмъкни", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "+", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Съществуващо поле", exact: true }).click();
    await calculatorDialog.getByLabel("Избери числово поле").selectOption({ label: "Таван" });
    await calculatorDialog.getByRole("button", { name: "Вмъкни", exact: true }).click();
    await calculatorDialog.getByLabel("Формула", { exact: true }).selectOption({ label: "R1" });
    await calculatorDialog.getByRole("button", { name: "Изтрий формула", exact: true }).click();
    await calculatorDialog.getByText(/Стойността се използва в друга формула/).waitFor();
    await calculatorDialog.getByRole("button", { name: "= Изчисли формулата" }).click();
    await calculatorDialog.getByText("R2: 36", { exact: true }).waitFor();
    assert.equal(await calculatorDialog.getByText("R1: 18", { exact: true }).count(), 0);
    await calculatorDialog.getByRole("button", { name: "Потвърди запис" }).click();
    await calculatorDialog.getByRole("button", { name: "Тест на конструктора", exact: true }).click();
    await calculatorDialog.getByLabel("Пластина", { exact: true }).selectOption("6");
    await calculatorDialog.getByText("R2: 42", { exact: true }).waitFor();
    const ceiling = calculatorDialog.getByLabel("Таван", { exact: true });
    assert.equal(await ceiling.getAttribute("inputmode"), "decimal");
    await ceiling.fill("18,5");
    await calculatorDialog.getByText("R2: 43", { exact: true }).waitFor();
    await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await ceiling.fill("18.25");
    await calculatorDialog.getByText("R2: 42,5", { exact: true }).waitFor();
    await calculatorDialog.getByText("Стойността е запазена.", { exact: true }).waitFor();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await calculatorDialog.getByRole("button", { name: "Копирай резултатите", exact: true }).click();
    await calculatorDialog.getByText("Резултатите са копирани.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Тест на конструктора\nR2: 42,5");

    await page.reload();
    await page.getByRole("button", { name: "Калкулатори", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Тест на конструктора", exact: true }).click();
    await calculatorDialog.getByText("R2: 42,5", { exact: true }).waitFor();
    assert.equal(await ceiling.inputValue(), "18,25");
    assert.equal(await calculatorDialog.getByLabel("Име на калкулатора").count(), 0);
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 320, height: 640 });
      assert.equal(await calculatorDialog.evaluate(el => el.scrollWidth <= el.clientWidth), true, scheme);
    }

    await calculatorDialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await calculatorDialog.getByLabel("Формула", { exact: true }).selectOption({ label: "R2" });
    await calculatorDialog.getByLabel("Елементи на формулата").getByRole("button", { name: "+", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "Замени знак", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "×", exact: true }).click();
    await calculatorDialog.getByRole("button", { name: "= Изчисли формулата" }).click();
    await calculatorDialog.getByText("R2: 442,5625", { exact: true }).waitFor();
    await calculatorDialog.getByRole("button", { name: "Потвърди запис" }).click();
    await calculatorDialog.getByRole("button", { name: "Тест на конструктора", exact: true }).click();
    await calculatorDialog.getByText("R2: 442,5625", { exact: true }).waitFor();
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
    await calculatorDialog.getByText("R2: 442,5625", { exact: true }).waitFor();
    assert.equal(await calculatorDialog.getByLabel("Таван", { exact: true }).inputValue(), "18,25");
    await calculatorDialog.getByRole("button", { name: "Чертеж", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#pdf-page").textContent === "4 / 4");
    const pdfDialog = page.locator("#pdf-dialog");
    await pdfDialog.getByRole("button", { name: "Връзки", exact: true }).click();
    await linksDialog.getByRole("button", { name: "Премахни връзката с Тест на конструктора", exact: true }).click();
    await linksDialog.getByText("Връзката е премахната.", { exact: true }).waitFor();
    await linksDialog.getByRole("button", { name: "Създай свързан калкулатор", exact: true }).click();
    await calculatorDialog.getByLabel("Име на калкулатора").fill("Към чертежа");
    await addNumber("15", "Дължина");
    await calculatorDialog.getByRole("button", { name: "= Изчисли формулата" }).click();
    await calculatorDialog.getByRole("button", { name: "Потвърди запис" }).click();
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
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
