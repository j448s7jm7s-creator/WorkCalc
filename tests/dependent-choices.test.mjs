import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator, withCalculatorValues } from "../dist/calculator.js";
import { orderedChoiceFields, resolveChoiceRules } from "../dist/dependent-choices.js";
import { openLibrary, readCalculator, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const source = await readFile(new URL("../dist/formats/tandem-example.json", import.meta.url), "utf8");
const fixture = () => decodeCalculators(source)[0];
const value = (model, id) => model.parameters.find(field => field.id === id).default;
const change = (model, id, n) => withCalculatorValues(model, new Map([[id, n]]));

test("preserves a valid choice and uses the first listed fallback for three controllers", () => {
  let model = fixture();
  model = change(model,"series",2);
  assert.equal(value(model,"nl"),500);
  model = change(model,"mechanism",2);
  assert.equal(value(model,"nl"),350);
  model = change(model,"nl",450);
  assert.equal(value(model,"nl"),450);
  model = change(model,"extension",2);
  assert.equal(value(model,"nl"),300);
  assert.equal(calculate(model, new Map())[2],257);
  assert.deepEqual(decodeCalculators(encodeCalculators([model]))[0],model);
});

test("resolves chained menus in dependency order and rejects cycles and ambiguous rules", () => {
  const model = fixture();
  model.parameters.unshift({
    id:"detail", label:"Детайл", default:1, choices:[1,2], choiceRules:{
      dependsOn:["nl"], rows:[
        {when:[500],choices:[1]},
        {when:[300],choices:[2]},
      ],
    },
  });
  assert.deepEqual(orderedChoiceFields(model).map(field=>field.id),["nl","detail"]);
  assert.equal(value(change(model,"extension",2),"detail"),2);
  assert.throws(() => change(model,"nl",550), /няма допустими/);
  const cyclic = fixture();
  cyclic.parameters.find(field => field.id==="extension").choiceRules = {
    dependsOn:["nl"], rows:[{when:[500],choices:[1]}],
  };
  assert.throws(() => validateCalculator(cyclic), /циклична/);
  const ambiguous = fixture();
  const rules = ambiguous.parameters.find(field => field.id==="nl").choiceRules;
  rules.rows.push(structuredClone(rules.rows[0]));
  assert.throws(() => validateCalculator(ambiguous), /повторена комбинация/);
  assert.deepEqual(resolveChoiceRules([],new Map()),new Map());
});

test("IndexedDB stores a controller and its fallback together; unsupported transitions leave it unchanged", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const model = fixture();
  model.parameters.find(field => field.id==="nl").choiceRules.rows.pop();
  const [id] = await saveCalculators(db,[model]);
  await updateCalculatorValues(db,id,new Map([["extension",2]]));
  await updateCalculatorValues(db,id,new Map([["series",2]]));
  await assert.rejects(updateCalculatorValues(db,id,new Map([["mechanism",2]])),/няма допустими/);
  db.close();
  db = await openLibrary();
  const persisted = (await readCalculator(db,id)).definition;
  assert.equal(value(persisted,"extension"),2);
  assert.equal(value(persisted,"series"),2);
  assert.equal(value(persisted,"mechanism"),1);
  assert.equal(value(persisted,"nl"),300);
});
