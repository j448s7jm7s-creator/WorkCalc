import assert from "node:assert/strict";
import { test } from "node:test";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { inlineCalculatorAssets } from "../dist/calculator-images.js";
import { presentedCalculatorLayout } from "../dist/calculator-presentation.js";
import { decodeCalculators, encodeCalculators, validateCalculator } from "../dist/calculator.js";
import { createFolder, listEntries, moveEntries, openLibrary, readCalculator, readCalculatorAssets, saveCalculators } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";

const bytes = makePDF(2, 550_000);
const pdf = { kind: "pdf", name: "Blum – монтаж.pdf", data: `data:application/pdf;base64,${bytes.toString("base64")}` };
const when = { ref: "system", equals: 1 };
const definition = {
  name: "Справка",
  parameters: [{ id: "system", label: "Система", default: 1, choices: [1, 2] }],
  constants: [], tables: [],
  formulas: [{ id: "intermediate", expression: 15 }, { id: "main", expression: { ref: "intermediate" } }],
  results: [{ id: "mainResult", ref: "main", label: "Монтаж", valueStyle: { color: "green" } }],
  layout: [{ kind: "input", ref: "system" }, { kind: "result", ref: "mainResult", when }, { ...pdf, when }],
};

test("PDF calculator assets persist byte-for-byte through export, import, move and backup restore", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  const database = await openLibrary();
  assert.deepEqual(decodeCalculators(encodeCalculators([definition])), [definition]);
  const [calculator] = await saveCalculators(database, [definition]);
  await createFolder(database, null, "Чертежи");
  const folder = (await listEntries(database)).find(row => row.kind === "folder");
  await moveEntries(database, [calculator], folder.id);
  const stored = await readCalculator(database, calculator);
  const assets = await readCalculatorAssets(database, stored);
  assert.equal(assets.size, 1);
  assert.ok(stored.definition.layout[2].assetId);
  assert.equal(stored.definition.layout[2].data, undefined);
  const snapshot = await readLibrarySnapshot(database);
  const backup = await exportBackup(snapshot, "2026-12-19T12:00:00.000Z");
  const inspected = await inspectBackup(backup);
  assert.equal(inspected.manifest.version, 4);
  assert.equal(inspected.manifest.attachments.length, 1);
  assert.deepEqual(await inlineCalculatorAssets(stored.definition, assets), definition);
  const restored = await unpackBackup(backup, inspected);
  await replaceLibrary(database, restored, snapshot.revision);
  const fresh = await readCalculator(database, calculator);
  const [file] = (await readCalculatorAssets(database, fresh)).values();
  assert.equal(file.type, "application/pdf");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  assert.deepEqual(await inlineCalculatorAssets(fresh.definition, await readCalculatorAssets(database, fresh)), definition);
  assert.equal((await listEntries(database)).find(row => row.id === calculator).parentId, folder.id);
});

test("validation rejects remote attachments, non-PDF bytes, dangling assets and invalid visibility conditions", () => {
  for (const item of [
    { ...pdf, name: "../a.pdf" },
    { ...pdf, data: "https://example.test/a.pdf" },
    { ...pdf, data: "data:application/pdf;base64,eHh4eHh4" },
    { ...pdf, data: pdf.data + "!" },
    { ...pdf, when: { ref: "missing", equals: 1 } },
    { ...pdf, when: { ref: "system", equals: 9 } },
  ]) assert.throws(() => validateCalculator({ ...definition, layout: [item] }), /layout/);
  const pack = { format: "shopdraw-calculators", version: 1, calculators: [{
    ...definition, layout: [{ kind: "pdf", name: pdf.name, assetId: crypto.randomUUID() }],
  }] };
  assert.throws(() => decodeCalculators(JSON.stringify(pack)), /вградени файлове/);
  assert.deepEqual(presentedCalculatorLayout(definition), definition.layout);
  assert.ok(!presentedCalculatorLayout({ ...definition, layout: undefined }).some(item => item.ref === "formula:intermediate"));
});
