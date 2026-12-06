import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, readCalculatorFiles } from "../dist/calculator.js";
import { parseDecimal, resultClipboardText, visibleResultLines } from "../dist/calculator-display.js";
import { addFormulaRow, applyFormulaRows, formulaRows } from "../dist/formula-builder.js";
import { importPDFs, listCalculators, listEntries, openLibrary, readPDF, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";

test("decimal entry handles both separators without accepting partial or non-numeric text", () => {
  for (const [source, expected] of [["18,25", 18.25], ["18.25", 18.25], ["-,5", -0.5], [" .5 ", 0.5], ["1e-7", 1e-7], ["0", 0]]) {
    assert.equal(parseDecimal(source), expected);
  }
  for (const source of ["", " ", "-", "3,", "3.", "3,2.1", "3 000", "1e", "0x20", "Infinity", "1e999"]) {
    assert.ok(Number.isNaN(parseDecimal(source)), source);
  }
});

test("calculator creation, autosave, reopening, formula editing and JSON roundtrip alongside a PDF", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const pdf = makePDF(1);
  await importPDFs(db, null, [new File([pdf], "Чертеж.pdf")]);
  const [document] = await listEntries(db);

  const draft = {
    name: "Монтаж на рафт",
    parameters: [{ id: "width", label: "Ширина", abbreviation: "W", unit: "мм", default: 600, min: 100 }],
    constants: [], tables: [], formulas: [], results: [],
  };
  const rows = [];
  const first = addFormulaRow(rows, draft);
  const number = expression => ({ expression });
  const ref = id => number({ ref: id });
  first.tokens.push(ref("width"), "−", number(48));
  first.result.hidden = true;
  rows.push(first);
  const second = addFormulaRow(rows, draft);
  second.tokens.push(ref(first.id), "÷", number(2), "+", ref("width"));
  second.result.label = "Размер за разкрой";
  second.result.unit = "мм";
  second.result.decimals = 2;
  rows.push(second);

  await saveCalculators(db, [applyFormulaRows(draft, rows, false)]);
  const [{ id, definition }] = await listCalculators(db);
  assert.deepEqual(calculate(definition, new Map()), [552, 876]);
  await updateCalculatorValues(db, id, new Map([["width", parseDecimal("600,5")]]));
  await assert.rejects(updateCalculatorValues(db, id, new Map([["width", parseDecimal("6,")]])));
  db.close();
  db = await openLibrary();
  const [reopened] = await listCalculators(db);
  assert.equal(reopened.definition.parameters[0].default, 600.5);
  assert.deepEqual(calculate(reopened.definition, new Map()), [552.5, 876.75]);
  const lines = visibleResultLines(reopened.definition, calculate(reopened.definition, new Map()));
  assert.equal(resultClipboardText(reopened.definition.name, lines), "Монтаж на рафт\nR2 — Размер за разкрой: 876,75 мм");
  assert.equal(resultClipboardText("Име", []), "");

  const edited = formulaRows(reopened.definition);
  edited[1].tokens[2] = number(4);
  const changed = applyFormulaRows(reopened.definition, edited, false);
  await saveCalculators(db, [changed], id);
  const exported = encodeCalculators([changed]);
  assert.deepEqual(decodeCalculators(exported), [changed]);
  const imported = await readCalculatorFiles([new File([exported], "Калкулатор.json")]);
  await saveCalculators(db, imported);
  const stored = await listCalculators(db);
  assert.deepEqual(stored.map(record => calculate(record.definition, new Map())), [[552.5, 738.625], [552.5, 738.625]]);
  assert.notEqual(stored[0].id, stored[1].id);
  assert.deepEqual(Buffer.from(await (await readPDF(db, document.id)).arrayBuffer()), pdf);
});
