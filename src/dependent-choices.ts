import { invalid } from "./calculator-input.js";
import type { Calculator, Parameter } from "./calculator.js";

export type ChoiceRules = {
  dependsOn: string[];
  rows: { when: number[]; choices: number[] }[];
};

export function orderedChoiceFields(model: Calculator): Parameter[] {
  const parameters = new Map(model.parameters.map(field => [field.id, field]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: Parameter[] = [];
  function visit(field: Parameter): void {
    if (!field.choiceRules || visited.has(field.id)) return;
    if (visiting.has(field.id)) invalid(field.label, "циклична зависимост между менюта");
    visiting.add(field.id);
    for (const id of field.choiceRules.dependsOn) {
      const source = parameters.get(id);
      if (!source?.choices || source.activeWhen) invalid(field.label, "определящото поле трябва да е винаги активно меню");
      visit(source);
    }
    visiting.delete(field.id);
    visited.add(field.id);
    ordered.push(field);
  }
  for (const field of model.parameters) visit(field);
  return ordered;
}

export function resolveChoiceRules(
  fields: readonly Parameter[], inputs: ReadonlyMap<string, number>,
): Map<string, { choices: number[]; value: number }> {
  const resolved = new Map<string, { choices: number[]; value: number }>();
  const read = (id: string) => resolved.get(id)?.value ?? inputs.get(id);
  for (const field of fields) {
    const { dependsOn, rows } = field.choiceRules!;
    const matching = rows.find(row => row.when.every((value, index) => value === read(dependsOn[index])));
    if (!matching) invalid(field.label, "няма допустими стойности за тази комбинация");
    const current = read(field.id);
    resolved.set(field.id, {
      choices: matching.choices,
      value: current !== undefined && matching.choices.includes(current) ? current : matching.choices[0],
    });
  }
  return resolved;
}

export function validateChoiceRules(model: Calculator): void {
  const parameters = new Map(model.parameters.map(field => [field.id, field]));
  for (const field of model.parameters) {
    const rules = field.choiceRules;
    if (rules === undefined) continue;
    if (!field.choices || !rules || typeof rules !== "object" || Object.keys(rules).length !== 2 ||
      !Array.isArray(rules.dependsOn) || !rules.dependsOn.length || rules.dependsOn.length > 8 ||
      new Set(rules.dependsOn).size !== rules.dependsOn.length ||
      !Array.isArray(rules.rows) || !rules.rows.length || rules.rows.length > 256) {
      invalid(field.label, "невалидни правила за зависимо меню");
    }
    const seen = new Set<string>();
    for (const row of rules.rows) {
      if (!row || typeof row !== "object" || Object.keys(row).length !== 2 ||
        !Array.isArray(row.when) || row.when.length !== rules.dependsOn.length ||
        !row.when.every((value, index) => parameters.get(rules.dependsOn[index])?.choices?.includes(value)) ||
        !Array.isArray(row.choices) || !row.choices.length ||
        new Set(row.choices).size !== row.choices.length || !row.choices.every(value => field.choices!.includes(value))) {
        invalid(field.label, "невалидна комбинация или списък с допустими стойности");
      }
      const key = JSON.stringify(row.when);
      if (seen.has(key)) invalid(field.label, "повторена комбинация");
      seen.add(key);
    }
  }
  const defaults = new Map(model.parameters.map(field => [field.id, field.default]));
  for (const [id, row] of resolveChoiceRules(orderedChoiceFields(model), defaults)) {
    if (defaults.get(id) !== row.value) invalid(id, "началната стойност не е позволена от правилата на менюто");
  }
}

export function expandChoiceValues(model: Calculator, changes: ReadonlyMap<string, number>): Map<string, number> {
  const fields = orderedChoiceFields(model);
  const expanded = new Map(changes);
  if (!fields.length) return expanded;
  const inputs = new Map([...model.parameters.map(field => [field.id, field.default] as const), ...changes]);
  for (const [id, row] of resolveChoiceRules(fields, inputs)) expanded.set(id, row.value);
  return expanded;
}
