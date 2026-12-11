import { checkedInput, invalid } from "./calculator-input.js";
import { shiftDecimal } from "./calculator-math.js";
import type { Calculator, Parameter } from "./calculator.js";

export type LinkedInputs = { base: string; offsets: Record<string, number> };

export function linkedFields(group: LinkedInputs): string[] {
  return [group.base, ...Object.keys(group.offsets)];
}

export function linkedGroup(model: Calculator, id: string): LinkedInputs | undefined {
  return model.linkedInputs?.find(group => group.base === id || Object.hasOwn(group.offsets, id));
}

export function linkedValues(model: Calculator, group: LinkedInputs, id: string, value: number): Map<string, number> {
  const offset = (key: string) => key === group.base ? 0 : group.offsets[key];
  const base = shiftDecimal(value, -offset(id));
  const fields = new Map(model.parameters.map(field => [field.id, field]));
  const values = new Map<string, number>();
  for (const key of linkedFields(group)) {
    const next = shiftDecimal(base, offset(key));
    values.set(key, checkedInput(fields.get(key)!, next));
  }
  if (values.get(id) !== value) invalid("linkedInputs", "стойността не може да се преобразува с достатъчна точност");
  return values;
}

export function validateLinkedInputs(model: Calculator): void {
  if (model.linkedInputs === undefined) return;
  if (!Array.isArray(model.linkedInputs) || model.linkedInputs.length > model.parameters.length / 2) {
    invalid("linkedInputs", "невалиден списък с групи");
  }
  const available = new Map<string, Parameter>(model.parameters.map(field => [field.id, field]));
  for (const group of model.linkedInputs) {
    if (!group || typeof group !== "object" || Object.keys(group).length !== 2 ||
      typeof group.base !== "string" || !group.offsets || typeof group.offsets !== "object" ||
      Array.isArray(group.offsets) || !Object.keys(group.offsets).length ||
      Object.values(group.offsets).some(value => typeof value !== "number" || !Number.isFinite(value))) {
      invalid("linkedInputs", "невалидна основа или отмествания");
    }
    const base = available.get(group.base);
    if (!base) invalid("linkedInputs", "непозната основа");
    for (const id of linkedFields(group)) {
      const field = available.get(id);
      if (!field || field.choices || (field.locked === true) !== (base.locked === true)) {
        invalid("linkedInputs", "полето е непознато, повторено, с меню или с различен катинар");
      }
      available.delete(id);
    }
    const values = linkedValues(model, group, group.base, base.default);
    for (const field of model.parameters) if (values.has(field.id) && values.get(field.id) !== field.default) {
      invalid("linkedInputs", "началните стойности трябва да съответстват на основата и отместванията");
    }
  }
}

export function expandLinkedValues(model: Calculator, changes: ReadonlyMap<string, number>): Map<string, number> {
  const expanded = new Map(changes);
  for (const group of model.linkedInputs ?? []) {
    const edited = linkedFields(group).filter(id => changes.has(id));
    if (!edited.length) continue;
    const values = linkedValues(model, group, edited[0], changes.get(edited[0])!);
    if (edited.some(id => changes.get(id) !== values.get(id))) invalid("linkedInputs", "противоречиви промени в група");
    for (const [id, value] of values) expanded.set(id, value);
  }
  return expanded;
}
