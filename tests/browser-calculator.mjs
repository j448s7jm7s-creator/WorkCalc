import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const playwright = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const engine = process.env.WORKCALC_BROWSER || "chromium";
// Stock Linux WPE in this sandbox rejects IndexedDB Blob preparation.
// Enable the binary fixture explicitly on a WebKit host with binary storage.
const binaryFixture = engine === "chromium" || process.env.WORKCALC_WEBKIT_BLOBS === "1";
const drawing = { kind: "image", alt: "Техническа схема", data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=" };
const ref = name => ({ ref: name });
const op = (name, ...args) => ({ op: name, args });
const model = {
  name: "Проверка на размерите",
  parameters: [
    ["w", "Ширина", 1764], ["n", "Брой", 2], ["z", "Число", 99],
    ["h", "Височина", 1764], ["d", "Число", 50], ["k", "Число", 50],
  ].map(([id, label, value]) => ({ id, label, default: value, ...(id === "d" ? { locked: true } : {}) })),
  constants: [], tables: [],
  formulas: [
    { id: "width", expression: op("sub", op("div", ref("w"), ref("n")), ref("d")) },
    { id: "height", expression: op("sub", ref("h"), ref("k")) },
    { id: "dependent", expression: op("add", ref("width"), ref("n")) },
  ],
  results: [["r1", "width", "Един брой"], ["r2", "height", "Точен размер"], ["r3", "dependent", "Зависим"]]
    .map(([id, ref, label]) => ({ id, ref, label })),
  layout: [
    { kind: "section", text: "Разкрой" },
    ...["w", "n", "z", "r1", "h", "d", "r2", "k", "r3"]
      .map(ref => ({ kind: ref.startsWith("r") ? "result" : "input", ref })),
    { kind: "divider" },
    ...(binaryFixture ? [drawing] : []),
  ],
};

test(`въвеждане и надеждност на калкулатора в ${engine}`, { timeout: 90000 }, async t => {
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
    assert.equal(await page.locator("#app-version").textContent(), "2.7.0");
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
    const unusedRow = field(2).locator("xpath=ancestor::div[contains(@class,'calculator-number-row')]");
    assert.equal(await unusedRow.getByRole("button").count(), 0);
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
    const dependencyRow = field(4).locator("xpath=ancestor::div[contains(@class,'calculator-number-row')]");
    const trigger = dependencyRow.getByRole("button", { name: "Зависимости · Число" });
    const popup = dependencyRow.locator(".calculator-dependency-popup");
    assert.ok(await field(4).isEditable());
    assert.equal(await dialog.locator(".calculator-lock, .calculator-input-dependency").count(), 0);
    assert.equal(await popup.isVisible(), false);
    await page.setViewportSize({ width: 320, height: 740 });
    assert.equal(await field(4).evaluate(input => input.getBoundingClientRect().right),
      await field(2).evaluate(input => input.getBoundingClientRect().right));
    const dimensions = await field(4).evaluate(input => ({
      width: input.offsetWidth, height: input.offsetHeight, alignment: getComputedStyle(input).textAlign,
      font: getComputedStyle(input).fontSize, label: getComputedStyle(input.previousElementSibling).fontSize,
      viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth,
    }));
    assert.ok(dimensions.width >= 70 && dimensions.width <= 100, JSON.stringify(dimensions));
    assert.ok(dimensions.height >= 48);
    assert.equal(dimensions.alignment, "right");
    assert.equal(dimensions.font, dimensions.label);
    assert.ok(dimensions.document <= dimensions.viewport);
    const lightColor = await trigger.evaluate(button => getComputedStyle(button).color);
    await page.emulateMedia({ colorScheme: "dark" });
    assert.notEqual(await trigger.evaluate(button => getComputedStyle(button).color), lightColor);
    const rowHeight = await dependencyRow.evaluate(element => element.offsetHeight);
    await trigger.click();
    assert.ok(await popup.isVisible());
    assert.deepEqual(await popup.getByRole("listitem").allTextContents(), ["Един брой", "Зависим"]);
    assert.equal(await dependencyRow.evaluate(element => element.offsetHeight), rowHeight);
    await page.keyboard.press("Escape");
    assert.equal(await popup.isVisible(), false);
    await trigger.click();
    await dialog.getByText("Разкрой", { exact: true }).click();
    assert.equal(await popup.isVisible(), false);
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
      const response = await page.reload();
      assert.equal(response.status(), 200);
    } else {
      await context.setOffline(true);
      await page.reload();
    }
    await dialog.getByText("Един брой: 826", { exact: true }).waitFor();
    await check("826", "1850", "828");
    await dialog.getByRole("heading", { name: "Разкрой", exact: true }).waitFor();
    if (binaryFixture) assert.equal(await dialog.getByRole("img", { name: drawing.alt }).evaluate(img => img.naturalWidth), 1);
    await field(1).fill("");
    await check("—", "1850", "—");
    await dialog.locator("summary[aria-label='Още действия']").click();
    assert.equal(await dialog.getByRole("button", { name: "Копирай резултатите", exact: true }).count(), 0);
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    const sheet = number => dialog.getByRole("region", { name: `Формула ${number}`, exact: true });
    const first = sheet(1);
    const deduction = first.getByLabel("Число 5", { exact: true });
    await deduction.fill("");
    assert.equal(await first.getByLabel("Резултат 1", { exact: true }).textContent(), "—");
    await deduction.press("4");
    assert.equal(await first.getByLabel("Резултат 1", { exact: true }).textContent(), "878");
    await deduction.press("3");
    assert.equal(await first.getByLabel("Резултат 1", { exact: true }).textContent(), "839");
    assert.equal(await deduction.evaluate(field => field === document.activeElement), true);
    assert.match(await first.locator(".formula-expression").textContent(), /÷ 2 − 43/u);
    await dialog.getByText("Други числови полета", { exact: true }).click();
    await dialog.getByRole("button", { name: "Премахни поле · Число", exact: true }).click();
    await dialog.getByRole("button", { name: "Добави формула", exact: true }).click();
    const fourth = sheet(4);
    await fourth.getByLabel("Число 1", { exact: true }).fill("34");
    await fourth.getByRole("button", { name: "−", exact: true }).click();
    await fourth.getByLabel("Число 3", { exact: true }).fill("4");
    await fourth.getByLabel("Пояснение на резултат 4", { exact: true }).fill("Нов резултат");
    assert.equal(await fourth.getByLabel("Резултат 4", { exact: true }).textContent(), "30");
    await fourth.getByRole("button", { name: "Смени знак −" }).click();
    await fourth.getByRole("button", { name: "+", exact: true }).click();
    assert.equal(await fourth.getByLabel("Резултат 4", { exact: true }).textContent(), "38");
    await fourth.getByLabel("Още действия за формулата").click();
    await fourth.getByRole("button", { name: "Премести нагоре" }).click();
    assert.equal(await sheet(3).getByLabel("Резултат 3", { exact: true }).textContent(), "38");
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await dialog.getByText("Един брой: 839", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("Нов резултат: 38", { exact: true }).count(), 0);
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата", exact: true }).click();
    await dialog.getByRole("button", { name: "Подредба", exact: true }).click();
    await dialog.getByText("Добави елемент", { exact: true }).click();
    await dialog.getByRole("button", { name: "Добави резултат · Нов резултат", exact: true }).click();
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await dialog.getByText("Нов резултат: 38", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("Един брой: 839", { exact: true }).count(), 1);
    const roundtrip = await page.evaluate(async () => {
      const storage = await import("./storage.js");
      const interchange = await import("./calculator.js");
      const backup = await import("./backup-format.js");
      const images = await import("./calculator-images.js");
      const persistence = await import("./backup-storage.js");
      const db = await storage.openLibrary();
      const snapshot = await persistence.readLibrarySnapshot(db);
      const original = snapshot.calculators[0];
      const portable = await images.inlineCalculatorImages(original.definition, await storage.readCalculatorImages(db, original));
      const exported = interchange.encodeCalculators([portable]);
      const [copy] = interchange.decodeCalculators(exported);
      const archive = await backup.exportBackup(snapshot, new Date().toISOString());
      const inspection = await backup.inspectBackup(archive);
      const recovered = await backup.unpackBackup(archive, inspection);
      await persistence.replaceLibrary(db, recovered, snapshot.revision);
      const [restored] = await storage.listCalculators(db);
      db.close();
      return { equal: JSON.stringify(restored.definition) === JSON.stringify(original.definition), id: restored.id,
        image: copy.layout.find(item => item.kind === "image")?.data,
        results: interchange.calculate(copy, new Map()), usedIds: copy.parameters.map(field => field.id) };
    });
    assert.equal(roundtrip.equal, true);
    if (binaryFixture) assert.equal(roundtrip.image, drawing.data);
    assert.deepEqual(roundtrip.results, [839, 1850, 38, 841]);
    assert.ok(!roundtrip.usedIds.includes("z"));
    await dialog.getByRole("button", { name: "Назад", exact: true }).click();
    await dialog.getByRole("button", { name: "Затвори", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const importDocument = {
      format: "shopdraw-calculators", version: 1,
      calculators: [{
        ...model, name: "Интерактивен технически документ",
        layout: [
          { kind: "section", text: "Размери на детайлите" },
          { kind: "subtitle", text: "Данни за разкрой" },
          { kind: "text", text: "Размерите са в милиметри." },
          { kind: "richText", html: '<p><strong>Важна бележка</strong> <a href="javascript:void(0)">опасна връзка</a></p><img src="https://invalid.test/image" onerror="document.body.dataset.executed = true"><script>document.body.dataset.executed = true</script>' },
          { kind: "table", headers: ["Панел", "Дебелина"], rows: [["Страница", 18]], caption: "Материали" },
          { kind: "link", label: "Технически каталог", url: "https://example.test/catalog" },
          { kind: "divider" }, ...(binaryFixture ? [drawing] : []),
          { kind: "input", ref: "n" },
          { kind: "formula", ref: "width" },
          { kind: "resultHeading", text: "Резултати за разкрой" },
          { kind: "result", ref: "r1" },
        ],
        parameters: model.parameters.map(parameter => parameter.id === "n"
          ? { ...parameter, choices: [1, 2], choiceLabels: ["Един детайл", "Два детайла"] } : parameter),
      }],
    };
    const source = JSON.stringify(importDocument);
    const add = page.getByText("Добави", { exact: true });
    for (const folder of ["Проекти", "Чертежи"]) {
      await add.click();
      await page.getByRole("button", { name: "Нова папка" }).click();
      await page.locator("#entry-dialog").getByRole("textbox").fill(folder);
      await page.locator("#confirm").click();
      await page.getByRole("button", { name: folder, exact: true }).click();
    }
    await add.click();
    await page.getByRole("button", { name: "Постави JSON" }).click();
    await dialog.getByRole("textbox", { name: "JSON" }).fill(source);
    await dialog.getByRole("button", { name: "Преглед и тест" }).click();
    const choices = dialog.getByRole("radiogroup", { name: "Брой" }).getByRole("radio");
    assert.deepEqual(await choices.allTextContents(), ["Един детайл", "Два детайла"]);
    await dialog.getByRole("heading", { name: "Размери на детайлите" }).waitFor();
    await dialog.getByRole("heading", { name: "Данни за разкрой" }).waitFor();
    await dialog.getByText("Размерите са в милиметри.").waitFor();
    await dialog.locator(".calculator-layout-richText strong").getByText("Важна бележка").waitFor();
    assert.equal(await dialog.locator(".calculator-layout-richText a").getAttribute("href"), null);
    assert.equal(await dialog.locator(".calculator-layout-richText img, .calculator-layout-richText script").count(), 0);
    assert.equal(await page.locator("body").getAttribute("data-executed"), null);
    await dialog.getByRole("table", { name: "Материали" }).getByRole("cell", { name: "18" }).waitFor();
    assert.equal(await dialog.getByRole("link", { name: "Технически каталог" }).getAttribute("href"), "https://example.test/catalog");
    await dialog.locator("hr.calculator-layout-divider").waitFor();
    if (binaryFixture) await dialog.getByRole("img", { name: drawing.alt }).waitFor();
    await dialog.getByRole("heading", { name: "Резултати за разкрой" }).waitFor();
    await choices.filter({ hasText: "Един детайл" }).click();
    assert.equal(await dialog.locator(".calculator-layout-formula output").textContent(), "1714");
    await dialog.getByText("Един брой: 1714", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Потвърди запис" }).click();
    await page.getByRole("button", { name: importDocument.calculators[0].name, exact: true }).waitFor();

    await add.click();
    const fileChosen = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Импортирай JSON" }).click();
    await (await fileChosen).setFiles({
      name: "technical-document.json", mimeType: "application/json", buffer: Buffer.from(source),
    });
    await dialog.getByRole("button", { name: "Потвърди запис" }).click();
    await dialog.waitFor({ state: "hidden" });
    const entries = await page.evaluate(async () => {
      const storage = await import("./storage.js");
      const db = await storage.openLibrary();
      try { return await storage.listEntries(db); }
      finally { db.close(); }
    });
    const folder = entries.find(entry => entry.name === "Чертежи");
    const imports = entries.filter(entry => entry.kind === "calculator" && entry.parentId === folder.id);
    assert.equal(imports.length, 2);
    assert.equal(await page.locator("#folder-title").textContent(), folder.name);

    const imported = page.getByRole("button", { name: importDocument.calculators[0].name, exact: true });
    await imported.click();
    await dialog.getByLabel("Още действия", { exact: true }).click();
    await dialog.getByRole("button", { name: "Редактирай структурата" }).click();
    await dialog.getByRole("button", { name: "Подредба", exact: true }).click();
    const row = kind => dialog.locator(`[data-kind="${kind}"]`).first();
    await row("section").getByRole("textbox").fill("Редактирани размери");
    await row("subtitle").getByRole("textbox").fill("Редактиран разкрой");
    await row("text").getByRole("textbox").fill("Редактирано пояснение.");
    await row("richText").getByRole("textbox").fill("<p><em>Редактирана бележка</em></p>");
    await row("table").getByRole("textbox").fill(JSON.stringify({ headers: ["Панел", "Дебелина"], rows: [["Страница", 16]], caption: "Материали" }));
    await row("link").getByRole("textbox", { name: "Текст на връзката" }).fill("Нов каталог");
    await row("link").getByRole("textbox", { name: "Адрес на връзката" }).fill("https://example.test/new");
    if (binaryFixture) await row("image").getByRole("textbox").fill("Редактирана схема");
    await row("resultHeading").getByRole("textbox").fill("Редактирани резултати");
    for (const kind of ["divider", "input", "formula", "result"]) {
      await row(kind).getByRole("button", { name: "Нагоре", exact: true }).click();
    }
    const editedLayout = await dialog.locator(".calculator-layout-editor li").evaluateAll(rows => rows.map(row => row.dataset.kind));
    await dialog.getByRole("button", { name: "Запази калкулатора", exact: true }).click();
    await dialog.getByRole("heading", { name: "Редактирани размери" }).waitFor();
    await dialog.getByLabel("Още действия", { exact: true }).click();
    const jsonFile = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Експортирай JSON", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await jsonFile).path(), "utf8")).calculators[0];
    assert.deepEqual(exported.layout.map(item => item.kind), editedLayout);
    assert.deepEqual(exported.layout.find(item => item.kind === "link"),
      { kind: "link", label: "Нов каталог", url: "https://example.test/new" });
    if (binaryFixture) assert.deepEqual(exported.layout.find(item => item.kind === "image"), { ...drawing, alt: "Редактирана схема" });

    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    if (engine === "webkit" && !process.env.WORKCALC_LIVE_URL) {
      assert.equal((await page.reload()).status(), 200);
    } else {
      await context.setOffline(true);
      assert.equal((await page.reload()).fromServiceWorker(), true);
    }
    await dialog.getByRole("heading", { name: "Редактирани размери" }).waitFor();
    await dialog.getByRole("heading", { name: "Редактиран разкрой" }).waitFor();
    await dialog.getByText("Редактирано пояснение.").waitFor();
    await dialog.locator(".calculator-layout-richText em").getByText("Редактирана бележка").waitFor();
    await dialog.getByRole("table", { name: "Материали" }).getByRole("cell", { name: "16" }).waitFor();
    await dialog.getByRole("link", { name: "Нов каталог" }).waitFor();
    await dialog.locator("hr.calculator-layout-divider").waitFor();
    if (binaryFixture) {
      const image = dialog.getByRole("img", { name: "Редактирана схема" });
      await image.waitFor();
      assert.equal(await image.evaluate(image => image.decode().then(() => image.naturalWidth)), 1);
    }
    await dialog.getByRole("heading", { name: "Редактирани резултати" }).waitFor();
    await dialog.getByRole("radio", { name: "Един детайл" }).click();
    assert.equal(await dialog.locator(".calculator-layout-formula output").textContent(), "1714");
    await dialog.getByText("Един брой: 1714", { exact: true }).waitFor();
    assert.deepEqual(errors, []);

  } finally { await browser.close(); }
});
