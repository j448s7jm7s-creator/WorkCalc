import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator } from "../dist/calculator.js";
import { CalculatorSession } from "../dist/calculator-session.js";
import { formulaRows, applyFormulaRows } from "../dist/formula-builder.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readBackupState, readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { openLibrary, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const example = async name => decodeCalculators(await readFile(
  new URL(`../dist/formats/${name}.example.json`, import.meta.url), "utf8"))[0];
const values = (calculator, entries = {}) => calculate(calculator, new Map(Object.entries(entries)));
const distribution = await example("drawer-distribution");
const boundary = await example("formula-limit");
const ref = id => ({ ref: id });
const add = (a,b) => ({ op:"add", args:[a,b] });

test("256 consecutive formulas compile, update, round-trip and open in the formula builder", async () => {
  const schema = JSON.parse(await readFile(new URL("../dist/formats/calculator-v1.schema.json", import.meta.url)));
  assert.equal(schema.$defs.calculator.properties.formulas.maxItems, 256);
  assert.equal(boundary.formulas.length, 256);
  assert.deepEqual(values(boundary), [266]);
  const session = new CalculatorSession(boundary);
  assert.deepEqual(session.outcome("f256"), { value:266 });
  session.setInput("base",0);
  assert.deepEqual(session.outcome("f256"), { value:256 });
  assert.deepEqual(decodeCalculators(encodeCalculators([boundary])), [boundary]);
  assert.deepEqual(applyFormulaRows(boundary, formulaRows(boundary), false), boundary);
  const limit = structuredClone(boundary);
  limit.formulas.push({ id:"overflow", expression:1 });
  assert.throws(() => validateCalculator(limit), /256/);

  const heavy = count => {
    const formulas = Array.from({length:256},(_,i) => {
      let expression = ref(i ? `step${i}` : "base");
      for (let j=0; j<count; j++) expression = add(expression,1);
      return {id:`step${i+1}`, expression};
    });
    return { ...boundary, formulas, results:[{id:"total", label:"Result", ref:"step256"}] };
  };
  assert.deepEqual(values(validateCalculator(heavy(15))),[3850]);
  assert.throws(() => validateCalculator(heavy(16)), /твърде сложни/);
  const cycle = structuredClone(boundary);
  cycle.formulas.at(-1).expression = ref("f256");
  assert.throws(() => validateCalculator(cycle), /циклична/);
});

test("four modes, gaps, minimum violations and dynamic positions use the same formulas", () => {
  assert.deepEqual(values(distribution), [554,96,0,0,53]);
  assert.deepEqual(values(distribution,{mode:1}), [650,0,0,1,53]);
  assert.deepEqual(values(distribution,{mode:2}), [650,0,0,0,53]);
  assert.deepEqual(values(distribution,{mode:3}), [606,44,0,0,53]);
  assert.deepEqual(values(distribution,{mode:3,manual1:400}), [726,0,76,0,53]);
  assert.deepEqual(values(distribution,{opening:500}), [554,0,54,0,53]);
  assert.deepEqual(values(distribution,{type4:1,type5:2}), [790,0,140,0,53]);
  assert.deepEqual(values(distribution,{type1:0,type2:0,type3:0}), [0,650,0,0,53]);

  function measure(inputs, ids) {
    const s = new CalculatorSession(distribution);
    for (const [id,value] of Object.entries(inputs)) s.setInput(id,value);
    return ids.map(id=>s.outcome(id).value);
  }
  assert.deepEqual(measure({opening:606,mode:1},["height1","height2","height3","y1","y2","y3","end3"]), [200,200,200,0,203,406,606]);
  assert.deepEqual(measure({mode:3,manual1:400},["zone1","y2","y3","end3"]), [53,403,581,726]);
  assert.deepEqual(measure({type1:0,fao:20},["zone1","zone2","height2","y2","y3","end3"]), [0,57,221,0,224,328]);
  const [a,b,c] = measure({mode:2,opening:1102},["height1","height2","height3"]);
  assert.deepEqual([a,b,c], [560,328,208]);
});

test("a ZIP backup preserves 256 formulas, the diagram and last manual settings", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  const db = await openLibrary();
  try {
    const ids = await saveCalculators(db,[boundary,distribution]);
    await updateCalculatorValues(db,ids[0],new Map([["base",20]]));
    await updateCalculatorValues(db,ids[1],new Map([["mode",3],["manual1",400]]));
    const original = await readLibrarySnapshot(db);
    const archive = await exportBackup(original,"2026-12-20T12:00:00.000Z");
    const inspected = await inspectBackup(archive);
    assert.equal(inspected.summary.calculators,2);
    await replaceLibrary(db,await unpackBackup(archive,inspected),(await readBackupState(db)).revision);
    const restored = await readLibrarySnapshot(db);
    assert.deepEqual(restored.calculators,original.calculators);
  } finally { db.close(); }
});
