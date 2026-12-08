import type { Parameter } from "./calculator.js";

export class CalculatorError extends Error {}

export function invalid(path: string, message: string): never {
  throw new CalculatorError(`${path}: ${message}`);
}

export function checkedNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(path, "очаква се крайно число");
  return value;
}

export function checkedInput(field: Parameter, value: number): number {
  checkedNumber(value, field.label);
  if (value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) {
    invalid(field.label, "стойността е извън допустимите граници");
  }
  if (field.choices && !field.choices.includes(value)) {
    invalid(field.label, "изберете стойност от списъка");
  }
  return value;
}
