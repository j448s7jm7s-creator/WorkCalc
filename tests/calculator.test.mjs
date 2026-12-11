import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, readCalculatorFiles } from "../dist/calculator.js";
import { listCalculators, openLibrary, saveCalculators } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const guide = await readFile(new URL("../CALCULATOR_FORMAT.md", import.meta.url), "utf8");
const example = guide.split("## Пример за два калкулатора")[1].match(/```json\n([\s\S]+?)\n```/u)[1];
const file = (source, name = "Калкулатори.json") => new File([source], name, { type: "application/json" });
const empty = () => new Map();

test("documented calculators import singly and as one or more files, then round-trip", async () => {
  const definitions = decodeCalculators(example);
  assert.equal(definitions.length, 2);
  const a = file(encodeCalculators([definitions[0]]));
  const b = file(encodeCalculators([definitions[1]]));
  assert.deepEqual(await readCalculatorFiles([a]), [definitions[0]]);
  assert.deepEqual(await readCalculatorFiles([a, b]), definitions);
  assert.deepEqual(await readCalculatorFiles([file(example)]), definitions);
  const restored = decodeCalculators(encodeCalculators(definitions));
  assert.deepEqual(restored, definitions);
  assert.deepEqual(restored.map(definition => calculate(definition, empty())), [[564], [592]]);
  assert.deepEqual(calculate(restored[1], new Map([["width", 500], ["panel", 16]])), [497]);
  assert.throws(() => calculate(restored[1], new Map([["panel", 17]])), /няма стойност/u);
});

test("numeric choices retain their labels through files and exports", async () => {
  const definition = decodeCalculators(example)[1];
  const panel = definition.parameters[1];
  panel.choices = [16, 18];
  for (const labels of [["Тънък", "Дебел"], { 16: "Тънък" }]) {
    panel.choiceLabels = labels;
    const [restored] = await readCalculatorFiles([file(encodeCalculators([definition]))]);
    assert.deepEqual(restored, definition);
    assert.deepEqual(calculate(restored, new Map([["panel", 16]])), [594]);
  }
  for (const labels of [["Тънък"], { 20: "Дебел" }, [" ", "Дебел"]]) {
    panel.choiceLabels = labels;
    assert.throws(() => encodeCalculators([definition]), /choiceLabels/u);
  }
  delete panel.choices;
  assert.throws(() => encodeCalculators([definition]), /choiceLabels/u);
});

test("rejects malformed, incompatible and mathematically invalid definitions", async () => {
  const valid = decodeCalculators(example)[0];
  const envelope = definition => JSON.stringify({ format: "shopdraw-calculators", version: 1, calculators: [definition] });
  const changing = expression => ({ ...valid, formulas: [{ id: "clear", expression }] });
  for (const [source, error] of [
    ["{", /невалиден JSON/u],
    [example.replace('"version": 1', '"version": 2'), /версия/u],
    [envelope({ ...valid, extra: true }), /непознато поле/u],
    [envelope(changing({ ref: "unknown" })), /непозната стойност/u],
    [envelope(changing({ ref: "clear" })), /циклична зависимост/u],
    [envelope(changing({ if: [{ op: "eq", args: [0, 0] }, 1, { ref: "clear" }] })), /циклична зависимост/u],
    [envelope(changing({ op: "div", args: [1, 0] })), /недопустим математически резултат/u],
    [envelope(changing({ op: "constructor", args: [] })), /непозната математическа/u],
    [envelope(changing({ op: "add", args: [1] })), /списък/u],
    [envelope({ ...valid, constants: [{ id: "width", value: 1 }] }), /повторен идентификатор/u],
    [envelope({ ...valid, tables: [{ id: "table", rows: [[1, 2], [1, 3]] }] }), /повторен ключ/u],
  ]) assert.throws(() => decodeCalculators(source), error);
  await assert.rejects(readCalculatorFiles([file(example), file("invalid", "invalid.json")]), /invalid\.json/u);
  await assert.rejects(readCalculatorFiles([file(new Uint8Array([0xff]))]), /UTF-8/u);
  await assert.rejects(readCalculatorFiles([file(" ".repeat(1_048_577))]), /невалиден JSON/u);
});

test("confirmed batch persists locally, editing keeps ID and quota failure rolls back", async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  const definitions = decodeCalculators(example);
  let database = await openLibrary();
  assert.deepEqual(await listCalculators(database), []);
  await saveCalculators(database, definitions);
  database.close();
  database = await openLibrary();
  const records = await listCalculators(database);
  const [record] = records;
  const edited = { ...record.definition, name: "Променено", constants: [{ id: "side", value: 16 }] };
  await saveCalculators(database, [edited], record.id);
  const after = await listCalculators(database);
  assert.equal(after.length, 2);
  assert.equal(after[0].id, record.id);
  assert.deepEqual(calculate(after[0].definition, empty()), [568]);
  fixture.failWrite = { store: "calculators", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(saveCalculators(database, definitions), { name: "QuotaExceededError" });
  assert.deepEqual(await listCalculators(database), after);
});

test("versioned public schema is present in the static build", async () => {
  const schema = JSON.parse(await readFile(new URL("../dist/formats/calculator-v1.schema.json", import.meta.url)));
  assert.equal(schema.properties.version.const, 1);
  assert.equal(schema.properties.format.const, "shopdraw-calculators");
  assert.deepEqual(Object.keys(schema.$defs.calculator.properties),
    ["name", "parameters", "constants", "tables", "formulas", "results", "description", "layout", "tags", "linkedInputs"]);
});
