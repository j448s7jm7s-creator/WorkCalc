import { checkedInput, invalid } from "./calculator-input.js";
import { CalculatorGraph, expressionReferences } from "./calculator-engine.js";
import { shiftDecimal } from "./calculator-math.js";
import type { Calculator, Parameter } from "./calculator.js";

export type LinkedOffset = number | { ref: string };
export type LinkedInputs = { base: string; offsets: Record<string, LinkedOffset> };

export function linkedFields(group: LinkedInputs): string[] {
  return [group.base, ...Object.keys(group.offsets)];
}

export function linkedGroup(model: Calculator, id: string): LinkedInputs | undefined {
  return model.linkedInputs?.find(group => group.base === id || Object.hasOwn(group.offsets, id));
}

export function dynamicGroup(group: LinkedInputs): boolean {
  return Object.values(group.offsets).some(offset => typeof offset === "object");
}

export function linkedValues(
  model: Calculator, group: LinkedInputs, id: string, value: number,
  inputs: ReadonlyMap<string, number> = new Map(),
): Map<string, number> {
  const offsets = new Map<string, number>([[group.base, 0]]);
  const graph = dynamicGroup(group) ? new CalculatorGraph(model) : undefined;
  if (graph) for (const [key, next] of inputs) graph.setInput(key, next);
  for (const [key, offset] of Object.entries(group.offsets)) {
    offsets.set(key, typeof offset === "number" ? offset : graph!.value(offset.ref));
  }
  const base = shiftDecimal(value, -offsets.get(id)!);
  const fields = new Map(model.parameters.map(field => [field.id, field]));
  const values = new Map<string, number>();
  for (const [key, offset] of offsets) {
    values.set(key, checkedInput(fields.get(key)!, shiftDecimal(base, offset)));
  }
  if (values.get(id) !== value) invalid("linkedInputs", "стойността не може да се преобразува с достатъчна точност");
  return values;
}

function validOffset(offset: unknown): offset is LinkedOffset {
  return typeof offset === "number" ? Number.isFinite(offset) :
    !!offset && typeof offset === "object" && Object.keys(offset).length === 1 &&
    "ref" in offset && typeof offset.ref === "string";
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
      !Object.values(group.offsets).every(validOffset)) {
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
  }
  const formulas = new Map(model.formulas.map(row => [row.id, row.expression]));
  const allowed = new Set([...available.keys(), ...model.constants.map(row => row.id)]);
  function checkSources(id: string, seen: Set<string>): void {
    if (allowed.has(id) || seen.has(id)) return;
    if (!formulas.has(id)) invalid("linkedInputs", "формулата за отместване трябва да използва независими входни полета");
    seen.add(id);
    for (const ref of expressionReferences(formulas.get(id)!)) checkSources(ref, seen);
  }
  for (const group of model.linkedInputs) {
    for (const offset of Object.values(group.offsets)) if (typeof offset === "object") {
      if (!formulas.has(offset.ref)) invalid("linkedInputs", "непозната формула за отместване");
      checkSources(offset.ref, new Set());
    }
    const base = model.parameters.find(field => field.id === group.base)!;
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
    if (!edited.length && !dynamicGroup(group)) continue;
    const source = edited[0] ?? group.base;
    const value = changes.get(source) ?? model.parameters.find(field => field.id === group.base)!.default;
    const values = linkedValues(model, group, source, value, changes);
    if (edited.some(id => changes.get(id) !== values.get(id))) invalid("linkedInputs", "противоречиви промени в група");
    for (const [id, value] of values) expanded.set(id, value);
  }
  return expanded;
}
