import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator, withCalculatorValues } from "../dist/calculator.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { openLibrary, readCalculator, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const source = await readFile(new URL("../dist/formats/movento-linked-inputs-example.json", import.meta.url), "utf8");
const model = () => decodeCalculators(source)[0];
const values = calculator => calculator.parameters.map(field => field.default);

test("MOVENTO edits converge in either direction and preserve exact common decimal increments", () => {
  let calculator = model();
  for (const [id, input, expected] of [
    ["front", 150, [150, 164, 186]],
    ["side", 200, [186, 200, 222]],
    ["total", 250, [214, 228, 250]],
    ["total", 250.15, [214.15, 228.15, 250.15]],
    ["side", 200.01, [186.01, 200.01, 222.01]],
  ]) {
    calculator = withCalculatorValues(calculator, new Map([[id, input]]));
    assert.deepEqual(values(calculator), expected);
    assert.deepEqual(calculate(calculator, new Map()), expected.slice(0, 2));
  }
  assert.deepEqual(decodeCalculators(encodeCalculators([calculator]))[0], calculator);
});

test("the formula graph reads all derived values without linked dependency edges", () => {
  const definition = model();
  definition.formulas.push({ id: "sum", expression: { op: "add", args: [{ ref: "front" }, { ref: "side" }] } });
  definition.results.push({ id: "combined", label: "Сбор", ref: "sum" });
  const changed = withCalculatorValues(definition, new Map([["total", 250]]));
  assert.deepEqual(calculate(changed, new Map()), [214, 228, 442]);
});

test("rejects bounds violations, bad topology, inconsistent defaults and conflicting edits", () => {
  const definition = model();
  definition.parameters[2].max = 240;
  assert.throws(() => withCalculatorValues(definition, new Map([["front", 205]])), /граници/);
  assert.throws(() => withCalculatorValues(definition, new Map([["total", 30]])), /граници/);
  assert.throws(() => withCalculatorValues(definition, new Map([["front", 150], ["side", 166]])), /противоречиви/);
  assert.throws(() => withCalculatorValues(definition, new Map([["front", NaN]])));
  for (const mutate of [
    c => { c.linkedInputs[0].offsets.front = 0; },
    c => { c.linkedInputs[0].offsets.unknown = 0; },
    c => { c.parameters[1].default = 113; },
    c => { c.parameters[1].locked = true; },
    c => { c.parameters[1].choices = [114]; },
  ]) {
    const copy = model();
    mutate(copy);
    assert.throws(() => validateCalculator(copy), /linkedInputs/);
  }
  const decimal = model();
  decimal.linkedInputs[0].offsets = { side: 0.1, total: 0.2 };
  decimal.parameters[1].default = 100.1;
  decimal.parameters[2].default = 100.2;
  assert.deepEqual(values(withCalculatorValues(decimal, new Map([["side", 0.3]]))), [0.2, 0.3, 0.4]);
});

test("IndexedDB persists the group atomically, enforces locks and restores the ZIP", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const [id] = await saveCalculators(db, [model()]);
  await updateCalculatorValues(db, id, new Map([["total", 250.5]]));
  await updateCalculatorValues(db, id, new Map(), new Map([["side", true]]));
  await updateCalculatorValues(db, id, new Map([["front", 300]]));
  db.close();
  db = await openLibrary();
  let definition = (await readCalculator(db, id)).definition;
  assert.deepEqual(values(definition), [214.5, 228.5, 250.5]);
  assert.ok(definition.parameters.every(field => field.locked));
  const snapshot = await readLibrarySnapshot(db);
  const zip = await exportBackup(snapshot, "2026-12-11T12:00:00.000Z");
  const inspected = await inspectBackup(zip);
  assert.equal(inspected.manifest.version, 3);
  await replaceLibrary(db, await unpackBackup(zip, inspected), snapshot.revision);
  assert.deepEqual((await readCalculator(db, id)).definition, definition);
  await updateCalculatorValues(db, id, new Map(), new Map([["total", false]]));
  definition = await updateCalculatorValues(db, id, new Map([["side", 300]]));
  assert.deepEqual(values(definition), [286, 300, 322]);
  assert.ok(definition.parameters.every(field => !field.locked));
});
