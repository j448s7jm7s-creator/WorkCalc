import Decimal from "decimal.js";

const OffsetDecimal = Decimal.clone({ precision: 40 });
import { abs, add, divide, multiply, pow, sqrt, subtract } from "mathjs/number";

// WorkCalc v1 uses JavaScript remainder, negative half ties towards +∞,
// exact comparisons, and exact min/max and integer boundaries. Keep those contract edges while using Math.js
// for the other arithmetic operations.
export const arithmetic = new Map<string, [number, (...values: number[]) => number]>([
  ["add", [2, add]], ["sub", [2, subtract]], ["mul", [2, multiply]], ["div", [2, divide]],
  ["mod", [2, (a, b) => a % b]], ["pow", [2, pow]],
  ["min", [2, Math.min]], ["max", [2, Math.max]],
  ["abs", [1, abs]], ["sqrt", [1, sqrt]], ["round", [1, Math.round]],
  ["ceil", [1, Math.ceil]], ["floor", [1, Math.floor]],
]);

export const comparisons = new Map<string, (a: number, b: number) => boolean>([
  ["eq", (a, b) => a === b], ["ne", (a, b) => a !== b], ["lt", (a, b) => a < b],
  ["lte", (a, b) => a <= b], ["gt", (a, b) => a > b], ["gte", (a, b) => a >= b],
]);

// Add decimal offsets before rounding once to the number used by the graph.
export function shiftDecimal(value: number, offset: number): number {
  return new OffsetDecimal(value).plus(offset).toNumber();
}
