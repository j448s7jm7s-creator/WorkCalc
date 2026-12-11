import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodeCalculators, encodeCalculators, withCalculatorValues } from "../dist/calculator.js";
import { calculatorResultState } from "../dist/calculator-display.js";
import { applyFormulaRows, formulaRows } from "../dist/formula-builder.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";

const source = await readFile(new URL("../dist/formats/movento-example.json", import.meta.url), "utf8");
const fixture = () => decodeCalculators(source)[0];
const entries = c => [...calculatorResultState(c).entries.values()];

test("MOVENTO produces all three cut lines and a conditional note only at 18 mm", () => {
  const definition = fixture();
  assert.deepEqual(entries(definition), [
    "Предна царга: 522 / 100 мм — 1 бр.",
    "Странична царга: 490 / 114 мм — 2 бр.",
    "Фазерно дъно: 542 / 488 мм — 1 бр.",
  ]);
  const thicker = withCalculatorValues(definition, new Map([["material", 18]]));
  assert.deepEqual(entries(thicker), [
    "Предна царга: 518 / 100 мм — 1 бр.",
    "Странична царга: 490 / 114 мм — 2 бр. · С фалц",
    "Фазерно дъно: 542 / 488 мм — 1 бр.",
  ]);
  for (const [source, value, front, side] of [["front",150,150,164],["side",200,186,200],["total",250,214,228]]) {
    const changed = withCalculatorValues(thicker, new Map([[source, value]]));
    assert.deepEqual(entries(changed).slice(0, 2), [
      `Предна царга: 518 / ${front} мм — 1 бр.`,
      `Странична царга: 490 / ${side} мм — 2 бр. · С фалц`,
    ]);
    assert.deepEqual(decodeCalculators(encodeCalculators([changed]))[0], changed);
  }
  assert.deepEqual(applyFormulaRows(definition, formulaRows(definition), false), definition);
});

test("supports a third dimension, referenced quantities and constant notes; invalid dependencies block partial results", () => {
  const c = fixture();
  c.constants.push({ id: "count", value: 3 });
  const result = c.results[0];
  Object.assign(result.combined, { parts: ["front","side"], separator: " × ", quantity: { ref: "count" }, note: { text: "Кант" } });
  assert.equal(entries(decodeCalculators(encodeCalculators([c]))[0])[0], "Предна царга: 522 × 100 × 114 мм — 3 бр. · Кант");
  const unavailable = calculatorResultState(c, new Map([["side", NaN]]));
  assert.ok(unavailable.unavailable.has(result.id));
  assert.equal(unavailable.display.get(result.id).value, "—");
  result.combined.parts = ["bad"];
  assert.throws(() => encodeCalculators([c]), /непозната стойност/);
});

test("combined results survive a complete backup archive round trip", async () => {
  const definition = fixture();
  const id = "e35b587b-84ec-4521-ae47-c8b29a4a95c8";
  const backup = await exportBackup({
    entries: [{id, kind:"calculator", name:definition.name, parentId:null}],
    calculators: [{id,definition}], pdfs:new Map(), notes:new Map(), links:[],
  }, "2026-12-11T12:00:00.000Z");
  const read = await inspectBackup(backup);
  const restored = await unpackBackup(backup, read);
  assert.deepEqual(restored.calculators[0].definition, definition);
});
