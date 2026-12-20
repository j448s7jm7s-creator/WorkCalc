import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator } from "../dist/calculator.js";
import { arrangeCalculator, layoutLeaves } from "../dist/calculator-layout.js";
import { presentedCalculatorLayout } from "../dist/calculator-presentation.js";
import { openLibrary, readCalculator, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const formats = new URL("../dist/formats/", import.meta.url);
const cabloxx = decodeCalculators(await readFile(new URL("cabloxx-rows.example.json", formats), "utf8"))[0];
const mixed = decodeCalculators(await readFile(new URL("mixed-layout-rows.example.json", formats), "utf8"))[0];
const legacy = decodeCalculators(await readFile(new URL("cabloxx-diagram.example.json", formats), "utf8"))[0];
const segmented = decodeCalculators(await readFile(new URL("cabloxx-segmented.example.json", formats), "utf8"))[0];

test("selector overrides validate on a placement and a row cell without migrating existing calculators", () => {
  const placement = { kind: "input", ref: "section", control: "segmented" };
  const rest = { kind: "row", items: [{ item: { kind: "input", ref: "finish" }, control: "segmented" }] };
  const model = validateCalculator({ ...mixed, layout: [placement, rest] });
  assert.deepEqual(decodeCalculators(encodeCalculators([model])), [model]);
  assert.deepEqual(calculate(segmented, new Map()), calculate(cabloxx, new Map()));
  assert.deepEqual(segmented.formulas, cabloxx.formulas);
  assert.deepEqual(segmented.layout.filter(item => item.control === "segmented").map(item => item.ref),
    ["drawer1", "drawer2", "drawer3", "drawer4", "drawer5"]);
  for (const item of [
    { ...placement, control: "radio" }, { ...placement, ref: "length" },
    { kind: "result", ref: "ready", control: "segmented" },
    { kind: "row", items: [{ item: { kind: "input", ref: "length" }, control: "segmented" }] },
  ]) assert.throws(() => validateCalculator({ ...mixed, layout: [item] }), /layout:/);
});

test("an explicit row retains order and never duplicates grouped inputs or changes legacy layouts", () => {
  assert.deepEqual(presentedCalculatorLayout(cabloxx), cabloxx.layout);
  assert.deepEqual(presentedCalculatorLayout(legacy), legacy.layout);
  assert.deepEqual(decodeCalculators(encodeCalculators([legacy, cabloxx, mixed])), [legacy, cabloxx, mixed]);
  const allInputs = layoutLeaves(presentedCalculatorLayout(cabloxx)).filter(item => item.kind === "input");
  assert.deepEqual(new Set(allInputs.map(item => item.ref)), new Set(cabloxx.parameters.map(field => field.id)));
  assert.equal(allInputs.length, cabloxx.parameters.length);

  const items = arrangeCalculator({ ...mixed, parameters: mixed.parameters.filter(field => field.id !== "finish") }, mixed.layout, false);
  assert.equal(items[1].items.length, mixed.layout[1].items.length - 1);
  assert.equal(items[1].when.ref, "mode");
  assert.equal(items[1].items[0].width, 180);
  const larger = { ...mixed, layout: [{ kind: "row",
    items: Array.from({ length: 10 }, (_, index) => ({ item: { kind: "text", text: `Позиция ${index + 1}` } })) }] };
  assert.equal(validateCalculator(larger).layout[0].items.length, 10);
});

test("rows reject duplicate references, unsafe geometry and unsupported placement options", () => {
  const valid = mixed.layout[1];
  for (const row of [
    { ...valid, gap: "1rem" },
    { ...valid, items: [] },
    { ...valid, items: Array(41).fill({ item: { kind: "text", text: "Ред" } }) },
    { ...valid, items: [...valid.items, valid.items[0]] },
    { ...valid, items: [{ item: { kind: "input", ref: "unknown" } }] },
    { ...valid, items: [{ item: { kind: "input", ref: "mode" } }] },
    { ...valid, items: [{ ...valid.items[0], control: "select" }] },
    { ...valid, items: [{ ...valid.items[0], weight: 1 }] },
    { ...valid, items: [{ ...valid.items[0], width: -1 }] },
    { ...valid, items: [{ ...valid.items[0], label: "left" }] },
    { ...valid, items: [{ item: { kind: "text", text: "Текст" }, label: "above" }] },
    { ...valid, items: [{ item: { kind: "row", items: valid.items } }] },
    { ...valid, when: { ref: "mode", equals: 3 } },
  ]) assert.throws(() => validateCalculator({ ...mixed, layout: [mixed.layout[0], row] }), /layout:/);
});

test("row visibility and widths survive JSON, autosave and ZIP restore beside a live diagram", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  const database = await openLibrary();
  try {
    assert.deepEqual(calculate(cabloxx, new Map()), [557, 163, 0]);
    assert.deepEqual(calculate(cabloxx, new Map([["drawer1", 4], ["drawer2", 0], ["cabinet", 620], ["FAo", 27]])), [517, 103, 0]);
    const [id, other] = await saveCalculators(database, [cabloxx, mixed]);
    await updateCalculatorValues(database, id, new Map([["drawer2", 0], ["FAo", 24]]));
    const snapshot = await readLibrarySnapshot(database);
    const archive = await exportBackup(snapshot, "2026-12-20T13:00:00.000Z");
    const inspected = await inspectBackup(archive);
    assert.equal(inspected.manifest.version, 4);
    await replaceLibrary(database, await unpackBackup(archive, inspected), snapshot.revision);
    const { definition: restored } = await readCalculator(database, id);
    assert.equal(restored.parameters.find(field => field.id === "drawer2").default, 0);
    assert.equal(restored.parameters.find(field => field.id === "FAo").default, 24);
    assert.deepEqual(restored.layout, cabloxx.layout);
    assert.deepEqual((await readCalculator(database, other)).definition.layout, mixed.layout);
  } finally { database.close(); }
});
