import { CalculatorGraph } from "./calculator-engine.js";
import { calculatorOutputs } from "./calculator-layout.js";
import type { Calculator } from "./calculator.js";

const legacy = new Map<string, (...values: number[]) => number>([
  ["add", (a, b) => a + b], ["sub", (a, b) => a - b], ["mul", (a, b) => a * b], ["div", (a, b) => a / b],
  ["mod", (a, b) => a % b], ["pow", Math.pow], ["min", Math.min], ["max", Math.max],
  ["abs", Math.abs], ["sqrt", Math.sqrt], ["round", Math.round], ["ceil", Math.ceil], ["floor", Math.floor],
]);

// Compare at the saved values on read. Both sides use the same validated tree;
// only the implementation of the arithmetic operation varies.
export function incompatibleOutputs(definition: Calculator): string[] {
  const prior = new CalculatorGraph(definition, legacy);
  const next = new CalculatorGraph(definition);
  return calculatorOutputs(definition).filter(({ ref }) => {
    const expected = prior.outcome(ref);
    const actual = next.outcome(ref);
    if ("error" in expected) return !("error" in actual) || actual.error !== expected.error;
    return !("value" in actual) || !Object.is(actual.value, expected.value);
  }).map(result => result.label);
}
