import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate, decodeCalculators, encodeCalculators, validateCalculator } from "../dist/calculator.js";
import { addFormulaRow, applyFormulaRows, assertUnused, compileFormula, dependsOn, formulaRows, formulaTokens } from "../dist/formula-builder.js";
import { listCalculators, openLibrary, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const number = expression => ({ expression });
const ref = id => number({ ref: id });
const base = {
  name: "Пластина",
  parameters: [
    { id: "ceiling", label: "Дебелина на тавана", abbreviation: "T", unit: "мм", default: 18 },
    { id: "plate", label: "Монтажна пластина", unit: "мм", default: 0, choices: [0, 3, 6] },
  ],
  constants: [{ id: "gap", value: 3 }],
  tables: [],
  formulas: [{ id: "R1", expression: compileFormula([ref("ceiling"), "+", ref("plate"), "−", ref("gap")]) }],
  results: [{ id: "position", label: "Позиция", ref: "R1" }],
};
const value = tokens => calculate({ ...base, formulas: [{ id: "R1", expression: compileFormula(tokens) }] }, new Map())[0];

test("visual expression uses standard precedence, parentheses and left associativity", () => {
  assert.equal(value([number(2), "+", number(3), "×", number(4)]), 14);
  assert.equal(value(["(", number(2), "+", number(3), ")", "×", number(4)]), 20);
  assert.equal(value([number(24), "÷", number(4), "÷", number(2)]), 3);
  assert.equal(value([number(24), "÷", "(", number(4), "÷", number(2), ")"]), 12);
  for (const invalid of [[], [number(1), "+"], ["(", number(1)], [number(1), number(2)], [number(1), ")"]]) {
    assert.throws(() => compileFormula(invalid));
  }
});

test("imported arithmetic keeps grouping and advanced JSON expressions", () => {
  const opaque = { if: [{ op: "gt", args: [{ ref: "ceiling" }, 0] }, { table: "lookup", key: 1 }, 0] };
  const expression = { op: "sub", args: [opaque, { op: "sub", args: [5, 2] }] };
  assert.deepEqual(compileFormula(formulaTokens(expression)), expression);
  const old = { ...base, parameters: base.parameters.map(row => ({ id: row.id, label: row.label, default: row.default })) };
  assert.deepEqual(decodeCalculators(encodeCalculators([old, base])), [old, base]);
  assert.throws(() => validateCalculator({ ...base, parameters: [{ ...base.parameters[1], default: 2 }] }), /списъка/u);
});

test("latest valid numbers survive reopening, preserve formulas, and update dependent results", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const definition = {
    ...base,
    formulas: [...base.formulas, { id: "R2", expression: compileFormula([ref("R1"), "×", number(2)]) }],
    results: [...base.results, { id: "secondary", label: "Производен", ref: "R2" }],
  };
  await saveCalculators(db, [definition]);
  const [{ id }] = await listCalculators(db);
  await updateCalculatorValues(db, id, new Map([["plate", 6]]));
  await updateCalculatorValues(db, id, new Map([["gap", 4]]));
  await assert.rejects(updateCalculatorValues(db, id, new Map([["plate", 8]])), /списъка/u);
  db.close();
  db = await openLibrary();
  const [record] = await listCalculators(db);
  assert.equal(record.id, id);
  assert.deepEqual(record.definition.formulas, definition.formulas);
  assert.deepEqual(calculate(record.definition, new Map()), [20, 40]);
  assert.deepEqual(decodeCalculators(encodeCalculators([record.definition])), [record.definition]);
});

test("sequential visual rows share fields, preserve references on rename and keep hidden results usable", () => {
  const draft = structuredClone(base);
  const rows = formulaRows(draft);
  // A legacy result can have a label different from its referenced formula ID.
  const second = addFormulaRow(rows, draft);
  assert.equal(second.result.abbreviation, "R2");
  second.tokens.push(ref("R1"), "×", number(2), "+", ref("ceiling"));
  rows.push(second);
  rows[0].result.hidden = true;
  rows[0].result.abbreviation = "Вътр";
  second.result.label = "Размер";
  second.result.unit = "мм";
  draft.parameters[0].label = "Преименувано поле";
  draft.parameters[0].abbreviation = "П";
  const updated = applyFormulaRows(draft, rows, false);
  assert.deepEqual(calculate(updated, new Map()), [15, 48]);
  assert.deepEqual(calculate(updated, new Map([["ceiling", 20]])), [17, 54]);
  assert.deepEqual(updated.results.filter(row => !row.hidden).map(row => row.label), ["Размер"]);
  assert.deepEqual(decodeCalculators(encodeCalculators([updated])), [updated]);
  assert.deepEqual(calculate(applyFormulaRows(draft, [...rows].reverse(), true), new Map()), [48, 15]);
  assert.throws(() => assertUnused(rows, "ceiling"), /използва/u);
  assert.throws(() => assertUnused(rows, "R1"), /използва/u);
  assert.doesNotThrow(() => assertUnused(rows, second.id));

  const graph = new Map(rows.map(row => [row.id, row.tokens]));
  assert.equal(dependsOn(graph, second.id, "R1"), true);
  assert.equal(dependsOn(graph, "R1", second.id), false);
  rows[0].tokens = [ref(second.id)];
  assert.throws(() => applyFormulaRows(draft, rows, false), /циклична зависимост/u);
});

test("imported direct and multiple outputs stay compatible during visual editing", () => {
  const draft = { ...base, results: [
    { id: "input", label: "Вход", ref: "ceiling" },
    ...base.results,
    { id: "duplicate", label: "Втори етикет", ref: "R1" },
  ] };
  const rows = formulaRows(draft);
  assert.deepEqual(applyFormulaRows(draft, rows, false), draft);
  assert.throws(() => assertUnused(rows, "R1"), /използва/u);
  rows[1].tokens.push("+", number(1));
  assert.deepEqual(calculate(applyFormulaRows(draft, rows, false), new Map()), [19, 15, 15]);
});

test("untouched imported definitions round-trip through the inline builder projection", async () => {
  const { readFile } = await import("node:fs/promises");
  const docs = await readFile(new URL("../CALCULATOR_FORMAT.md", import.meta.url), "utf8");
  const definitions = [...docs.matchAll(/```json\n([\s\S]+?)\n```/gu)].flatMap(match => decodeCalculators(match[1]));
  for (const definition of definitions) {
    const rebuilt = applyFormulaRows(definition, formulaRows(definition), false);
    assert.deepEqual(rebuilt, definition);
    assert.deepEqual(calculate(rebuilt, new Map()), calculate(definition, new Map()));
  }
});

test("reusing a direct imported result keeps a link to the inline row when it is edited", () => {
  const old = { ...base, formulas: [], results: [{ id: "output", label: "Ширина", ref: "ceiling" }] };
  const rows = formulaRows(old);
  const dependent = addFormulaRow(rows, old);
  dependent.tokens = [ref(rows[0].id), "×", number(2)];
  rows.push(dependent);
  const saved = applyFormulaRows(old, rows, false);
  assert.deepEqual(calculate(saved, new Map()), [18, 36]);
  assert.equal(saved.results[0].id, "output");
  rows[0].tokens.push("+", number(3));
  assert.deepEqual(calculate(applyFormulaRows(old, rows, false), new Map()), [21, 42]);
});

test("legacy formulas without outputs show numbered results and existing hidden flags still apply", async () => {
  const { calculatorResultLines, resultClipboardText } = await import("../dist/calculator-display.js");
  const calculator = {
    name: "Два разкроя", parameters: [], constants: [], tables: [],
    formulas: [
      { id: "one", expression: { op: "sub", args: [564, 75] } },
      { id: "two", expression: { op: "sub", args: [500, 24] } },
    ],
    results: [{ id: "first", ref: "one", label: "R1" }],
  };
  assert.deepEqual(calculatorResultLines(calculator), ["Резултат 1: 489", "Резултат 2: 476"]);
  const rows = formulaRows(calculator);
  const { ensureFormulaResult } = await import("../dist/formula-builder.js");
  ensureFormulaResult(rows[1]).label = "Втори детайл";
  const saved = applyFormulaRows(calculator, rows, false);
  assert.deepEqual(calculatorResultLines(saved), ["Резултат 1: 489", "Втори детайл: 476"]);
  saved.results[1].hidden = true;
  assert.equal(resultClipboardText(saved.name, calculatorResultLines(saved)), "Два разкроя\nРезултат 1: 489");
});

test("number locks round-trip in exported calculators and backups and protect only their own field", async () => {
  const { readLibrarySnapshot } = await import("../dist/backup-storage.js");
  const { exportBackup, inspectBackup, unpackBackup } = await import("../dist/backup-format.js");
  globalThis.indexedDB = new IndexedDBFixture();
  const db = await openLibrary();
  const [id] = await saveCalculators(db, [base]);
  await updateCalculatorValues(db, id, new Map(), new Map([["ceiling", true], ["gap", true]]));
  const stored = await updateCalculatorValues(db, id, new Map([["ceiling", 30], ["gap", 1], ["plate", 3]]));
  assert.deepEqual(calculate(stored, new Map()), [18]);
  assert.equal(stored.parameters[0].locked, true);
  assert.equal(stored.constants[0].locked, true);
  assert.deepEqual(decodeCalculators(encodeCalculators([stored])), [stored]);
  const backup = await exportBackup(await readLibrarySnapshot(db), new Date().toISOString());
  const restored = await unpackBackup(backup, await inspectBackup(backup));
  assert.deepEqual(restored.calculators[0].definition, stored);
  const unlocked = await updateCalculatorValues(db, id, new Map([["ceiling", 30]]), new Map([["ceiling", false]]));
  assert.equal(unlocked.parameters[0].locked, undefined);
  assert.deepEqual(calculate(unlocked, new Map()), [30]);
});
