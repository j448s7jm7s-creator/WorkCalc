import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator, withCalculatorValues } from "../dist/calculator.js";
import { CalculatorSession } from "../dist/calculator-session.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { openLibrary, readCalculator, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const source = await readFile(new URL("../dist/formats/tandem-example.json", import.meta.url), "utf8");
const fixture = () => decodeCalculators(source)[0];
const value = (model, id) => model.parameters.find(field => field.id === id).default;
const heights = model => ["front", "side"].map(id => value(model, id));
const change = (model, id, n) => withCalculatorValues(model, new Map([[id, n]]));

test("TANDEM preserves its base on mode and thickness changes; both heights can drive the group", () => {
  let model = fixture();
  assert.deepEqual(heights(model), [100,113]);
  assert.deepEqual(calculate(model, new Map()), [522,522,457,13]);
  model = change(model,"bottomType",1);
  assert.deepEqual(heights(model), [100,116]);
  assert.deepEqual(calculate(model, new Map()), [522,542,488,16]);
  model = change(model,"groove",4.5);
  assert.deepEqual(heights(model), [100,117.5]);
  model = change(model,"side",150);
  assert.deepEqual(heights(model), [132.5,150]);
  model = change(model,"front",120);
  assert.deepEqual(heights(model), [120,137.5]);
  model = change(model,"bottomType",0);
  assert.deepEqual(heights(model), [120,133]);
  assert.equal(value(model,"groove"),4.5);
  assert.deepEqual(heights(change(model,"bottomType",1)), [120,137.5]);
  assert.deepEqual(decodeCalculators(encodeCalculators([model]))[0],model);
});

test("conditional input invalidates cached dependents and bypasses the minimum only when inactive", () => {
  const model = fixture();
  model.parameters.find(field => field.id === "groove").min = 2;
  const graph = new CalculatorSession(model);
  assert.deepEqual(graph.outcome("groove"), {value:0});
  assert.deepEqual(graph.outcome("sideOffset"), {value:13});
  graph.setInput("bottomType", 1);
  assert.deepEqual(graph.outcome("sideOffset"), {value:16});
  graph.setInput("groove", 1);
  assert.ok("error" in graph.outcome("sideOffset"));
  graph.setInput("bottomType", 0);
  assert.deepEqual(graph.outcome("sideOffset"), {value:13});
});

test("rejects invalid activation, unknown offsets and transitive linked dependencies", () => {
  for (const edit of [
    model => { delete model.linkedInputs[0].offsets.side.ref; },
    model => { model.linkedInputs[0].offsets.side.ref = "missing"; },
    model => { model.formulas.find(f => f.id === "sideOffset").expression = {ref:"front"}; },
    model => { model.parameters.find(f => f.id === "groove").activeWhen.ref = "side"; },
    model => { model.parameters.find(f => f.id === "groove").activeWhen.ref = "groove"; },
  ]) {
    const model = fixture();
    edit(model);
    assert.throws(() => validateCalculator(model));
  }
});

test("legacy lock flags allow group edits; the last active thickness survives IndexedDB and ZIP", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const legacy = fixture();
  legacy.parameters.find(field => field.id === "side").locked = true;
  const [id] = await saveCalculators(db, [legacy]);
  await updateCalculatorValues(db,id,new Map([["bottomType",1],["groove",4.5]]));
  await updateCalculatorValues(db,id,new Map([["bottomType",0],["side",200],["groove",8]]));
  db.close();
  db = await openLibrary();
  const stored = (await readCalculator(db,id)).definition;
  assert.deepEqual(heights(stored),[187,200]);
  assert.equal(value(stored,"groove"),4.5);
  const snapshot = await readLibrarySnapshot(db);
  const zip = await exportBackup(snapshot, "2026-12-12T12:00:00.000Z");
  const restored = await unpackBackup(zip, await inspectBackup(zip));
  await replaceLibrary(db,restored,snapshot.revision);
  assert.deepEqual((await readCalculator(db,id)).definition, stored);
  const active = await updateCalculatorValues(db,id,new Map([["bottomType",1]]));
  assert.deepEqual(heights(active),[187,204.5]);
  assert.ok(active.parameters.find(field => field.id === "side").locked);
});
