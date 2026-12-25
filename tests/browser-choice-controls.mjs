import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const engine = process.env.WORKCALC_BROWSER || "chromium";
const { [engine]: browserType, devices } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const dist = new URL("../dist/", import.meta.url);

const shortChoices = [0, 1, 2];
const longChoices = [0, 1, 2, 3, 4, 5, 6, 7];
const options = { format: "shopdraw-calculators", version: 1, calculators: [{
  name: "Проверка на селектори",
  parameters: [
    { id: "mode", label: "Режим", default: 0, choices: [0, 1], choiceLabels: ["Разширен", "Кратък"] },
    { id: "long", label: "Зависим сегментиран", default: 0, choices: longChoices,
      choiceRules: { dependsOn: ["mode"], rows: [{ when: [0], choices: longChoices }, { when: [1], choices: [4] }] } },
    { id: "auto", label: "Автоматичен", default: 0, choices: longChoices.slice(0, 5) },
    { id: "select", label: "Изрично меню", default: 0, choices: shortChoices },
    { id: "cell", label: "Сегментиран в клетка", default: 0, choices: longChoices.slice(0, 5) },
  ],
  constants: [], tables: [], formulas: [], results: [],
  layout: [
    { kind: "input", ref: "mode" }, { kind: "input", ref: "long", control: "segmented" },
    { kind: "input", ref: "auto" }, { kind: "input", ref: "select", control: "select" },
    { kind: "row", items: [{ item: { kind: "input", ref: "cell", control: "select" }, control: "segmented" }] },
  ],
}] };

test(`explicit and automatic choice controls at iPhone width in ${engine}`, { timeout: 90000 }, async t => {
  let url = process.env.WORKCALC_TEST_URL;
  if (!url) {
    const mime = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json" };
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
    url = `http://127.0.0.1:${server.address().port}/`;
  }

  const browser = await browserType.launch(engine === "chromium" ? { executablePath: process.env.SHOPDRAW_CHROMIUM } : {});
  try {
    const page = await browser.newPage(devices["iPhone 13"]);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const reply = await page.goto(url);
    assert.equal(reply.status(), 200);
    assert.equal(await page.locator("#app-version").textContent(), "2.9.4");
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");
    const screen = page.locator("#calculators-dialog");
    const save = async name => {
      await screen.getByRole("button", { name: "Потвърди запис", exact: true }).click();
      await screen.waitFor({ state: "hidden" });
      await page.locator("#entries").getByRole("button", { name, exact: true }).click();
      await screen.getByRole("heading", { name, exact: true }).waitFor();
    };
    const close = async () => {
      await screen.getByRole("button", { name: "Назад", exact: true }).click();
      await screen.waitFor({ state: "hidden" });
    };
    const chooseFile = async path => {
      await page.locator("#library-add summary").click();
      const chosen = page.waitForEvent("filechooser");
      await page.locator("#import-calculator-json").click();
      await (await chosen).setFiles({ name: basename(path), mimeType: "application/json", buffer: await readFile(path) });
    };

    for (const path of [fileURLToPath(new URL("formats/cabloxx-segmented.example.json", dist)), process.env.WORKCALC_USER_EXAMPLE].filter(Boolean)) {
      const { calculators: [model] } = JSON.parse(await readFile(path, "utf8"));
      const drawerIds = new Set(model.layout.filter(item => item.control === "segmented").map(item => item.ref));
      const labels = model.parameters.filter(field => drawerIds.has(field.id)).map(field => field.label);
      await chooseFile(path);
      await save(model.name);
      await page.setViewportSize({ width: 320, height: 740 });
      const groups = labels.map(name => screen.getByRole("radiogroup", { name, exact: true }));
      assert.equal(groups.length, 5);
      for (const group of groups) {
        const buttons = group.getByRole("radio");
        await buttons.first().waitFor();
        assert.deepEqual(await buttons.allTextContents(), ["—", "N", "M", "K", "E"]);
        const geometry = await buttons.evaluateAll(elements => elements.map(el => {
          const { top, width, height, right } = el.getBoundingClientRect();
          return { top: Math.round(top), width, height, right };
        }));
        assert.equal(new Set(geometry.map(box => box.top)).size, 1);
        assert.ok(geometry.every(box => box.width >= 44 && box.height >= 44 && box.right <= 320), JSON.stringify(geometry));
      }
      assert.equal(await screen.getByRole("combobox").count(), 0);
      assert.ok(await screen.evaluate(el => el.scrollWidth <= el.clientWidth));
      for (const label of ["E", "K", "M", "N", "—"]) {
        const button = groups[0].getByRole("radio", { name: label, exact: true });
        await button.tap();
        assert.equal(await button.getAttribute("aria-checked"), "true");
      }
      await screen.getByText("Стойността е запазена.", { exact: true }).waitFor();
      await page.reload();
      const saved = groups[0].getByRole("radio", { name: "—", exact: true });
      await saved.waitFor();
      assert.equal(await saved.getAttribute("aria-checked"), "true");
      await close();
    }

    await page.locator("#library-add summary").click();
    await page.locator("#paste-calculator-json").click();
    await screen.getByLabel("JSON", { exact: true }).fill(JSON.stringify(options));
    await screen.getByRole("button", { name: "Преглед и тест" }).click();
    const [model] = options.calculators;
    await save(model.name);
    const long = screen.getByRole("radiogroup", { name: "Зависим сегментиран" });
    assert.equal(await long.getByRole("radio").count(), 8);
    await screen.getByRole("combobox", { name: "Автоматичен" }).waitFor();
    await screen.getByRole("combobox", { name: "Изрично меню" }).waitFor();
    assert.equal(await screen.getByRole("radiogroup", { name: "Сегментиран в клетка" }).getByRole("radio").count(), 5);
    await screen.getByRole("radio", { name: "Кратък" }).tap();
    assert.equal(await long.getByRole("radio").count(), 1);
    assert.equal(await long.getByRole("radio", { name: "4" }).getAttribute("aria-checked"), "true");
    assert.ok(await screen.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
