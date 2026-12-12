import { invalid } from "./calculator-input.js";
import type { Calculator, Parameter } from "./calculator.js";

export type ActiveWhen = { ref: string; equals: number };

export function inputActive(field: Parameter, read: (id: string) => number): boolean {
  return !field.activeWhen || read(field.activeWhen.ref) === field.activeWhen.equals;
}

export function validateInputActivation(model: Calculator): void {
  const inputs = new Map(model.parameters.map(field => [field.id, field]));
  const members = new Set((Array.isArray(model.linkedInputs) ? model.linkedInputs : []).flatMap(group => group?.offsets ? [group.base, ...Object.keys(group.offsets)] : []));
  for (const field of model.parameters) if (field.activeWhen !== undefined) {
    const rule = field.activeWhen;
    const source = inputs.get(rule.ref);
    if (!source || source === field || source.activeWhen || members.has(source.id) || members.has(field.id)) {
      invalid(field.id, "условието трябва да сочи към независимо, винаги активно поле");
    }
  }
}
