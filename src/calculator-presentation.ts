import { resultReferences } from "./calculator.js";
import { arrangeCalculator, layoutLeaves } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";
import type { Calculator } from "./calculator.js";
import { formulaReferences } from "./formula-builder.js";

export function automaticCalculatorLayout(calculator: Calculator): LayoutItem[] {
  const available = new Set([...calculator.parameters, ...calculator.constants].map(field => field.id));
  const dependencies = new Map(calculator.formulas.map(({ id, expression }) => [id, formulaReferences([{ expression }])]));
  const outputs = calculator.results.filter(result => !result.hidden);
  const items: LayoutItem[] = [];
  const visited = new Set<string>();

  function placeInputs(ref: string): void {
    if (visited.has(ref)) return;
    visited.add(ref);
    if (available.delete(ref)) items.push({ kind: "input", ref });
    dependencies.get(ref)?.forEach(placeInputs);
  }

  for (const ref of new Set([...dependencies.keys(), ...outputs.map(result => result.ref)])) {
    const group = outputs.filter(result => result.ref === ref);
    if (!group.length) continue;
    if (items.length) items.push({ kind: "divider" });
    group.flatMap(resultReferences).forEach(placeInputs);
    for (const result of group) items.push({ kind: "result", ref: result.id });
  }
  // Imported definitions may have inputs that do not feed a visible result.
  // Keep those editable as well.
  for (const ref of available) items.push({ kind: "input", ref });
  return items;
}

export function presentedCalculatorLayout(calculator: Calculator): LayoutItem[] {
  if (calculator.layout === undefined) return automaticCalculatorLayout(calculator);
  const items = arrangeCalculator(calculator, calculator.layout, false);
  const placed = new Set(layoutLeaves(items).flatMap(item => item.kind === "input" ? [item.ref] : []));
  // Older layouts could omit an input and still expect it to remain editable.
  const unplaced = [...calculator.parameters, ...calculator.constants]
    .filter(field => !placed.has(field.id))
    .map(({ id }) => ({ kind: "input" as const, ref: id }));
  return [...items, ...unplaced];
}
