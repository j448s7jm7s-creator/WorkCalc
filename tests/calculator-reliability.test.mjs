import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate, calculateOutcomes, decodeCalculators, encodeCalculators } from "../dist/calculator.js";
import { parseDecimal, calculatorResultState } from "../dist/calculator-display.js";
import { compileFormula } from "../dist/formula-builder.js";

const ref = name => ({ ref: name });
const op = (name, ...args) => ({ op: name, args });
const calculator = (expression, parameters = []) => ({
  name: "Проверка", parameters, constants: [], tables: [],
  formulas: [{ id: "formula", expression }],
  results: [{ id: "answer", ref: "formula", label: "Отговор" }],
});
const field = (id, value) => ({ id, label: "Число", default: value });

test("12,500 deterministic cases against exact BigInt rational arithmetic", () => {
  let state = 0x7d31905;
  function integer() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state % 20001) - 10000;
  }
  for (let index = 0; index < 12500; index++) {
    const [a, b, c, d] = [integer(), integer(), integer(), integer() || 1];
    const params = [field("a", a / 100), field("b", b / 100), field("c", c / 100), field("d", d / 100)];
    const inner = index % 2 ? op("add", ref("a"), ref("b")) : op("sub", ref("a"), ref("b"));
    const expression = op("div", op("mul", inner, ref("c")), ref("d"));
    const numerator = BigInt(index % 2 ? a + b : a - b) * BigInt(c);
    const denominator = 100n * BigInt(d);
    const expected = Number(numerator) / Number(denominator);
    const [actual] = calculate(calculator(expression, params), new Map());
    assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `case ${index}: ${actual} ≠ ${expected}`);
  }
});

test("hand-calculated examples cover precedence, nested parentheses, signs, zero and rounding", () => {
  const cases = [
    [["2", "+", "3", "×", "4"], 14],
    [["(", "2", "+", "3", ")", "×", "(", "(", "8", "−", "2", ")", "÷", "3", ")"], 10],
    [["-4.5", "+", "0", "−", "1.5"], -6],
    [["8", "÷", "2", "×", "3"], 12],
    [["8", "−", "2", "−", "3"], 3],
  ];
  for (const [parts, expected] of cases) {
    const tokens = parts.map(part => Number.isFinite(Number(part)) ? { expression: Number(part) } : part);
    assert.deepEqual(calculate(calculator(compileFormula(tokens)), new Map()), [expected]);
  }
  assert.equal(parseDecimal("−43"), NaN);
  assert.equal(parseDecimal("-43,25"), -43.25);
  assert.equal(parseDecimal("-43.25"), -43.25);
  assert.equal(parseDecimal("0"), 0);
  assert.equal(parseDecimal(""), NaN);
  assert.deepEqual(calculate(calculator(op("round", -2.5)), new Map()), [-2]);
  const fractions = calculator(op("div", 2, 3));
  fractions.results[0].decimals = 3;
  assert.equal(calculatorResultState(fractions).entries.get("answer"), "Отговор: 0,667");
  assert.match(calculateOutcomes(calculator(op("div", 3, 0)))[0].error, /недопустим/u);
});

test("reported dimensions: unused 99 → 43, real dependency, and isolated invalid inputs", () => {
  const model = {
    ...calculator(op("sub", op("div", ref("width"), ref("count")), ref("deduction")), [
      field("width", 1764), field("unused", 99), field("count", 2), field("deduction", 90),
      field("height", 1764), field("offset", 50),
    ]),
  };
  model.formulas.push({ id: "heightFormula", expression: op("sub", ref("height"), ref("offset")) },
    { id: "dependent", expression: op("add", ref("formula"), ref("count")) });
  model.results.push({ id: "heightAnswer", ref: "heightFormula", label: "A" },
    { id: "dependentAnswer", ref: "dependent", label: "B" });
  assert.deepEqual(calculate(model, new Map([["unused", 43]])), [792, 1714, 794]);
  assert.deepEqual(calculate(model, new Map([["deduction", 50], ["unused", 43]])), [832, 1714, 834]);
  assert.deepEqual(calculate(model, new Map([["deduction", 43], ["unused", NaN]])), [839, 1714, 841]);
  for (const count of [NaN, 0]) {
    const outcomes = calculateOutcomes(model, new Map([["count", count], ["height", 1800]]));
    assert.deepEqual(outcomes.map(outcome => outcome.value), [undefined, 1750, undefined]);
  }
  model.parameters.find(parameter => parameter.id === "count").default = 0;
  assert.deepEqual(decodeCalculators(encodeCalculators([model])), [model]);
});

test("session invalidates only dependent results, and v1 arithmetic keeps its signed edge cases", async () => {
  const { CalculatorSession } = await import("../dist/calculator-session.js");
  const { incompatibleOutputs } = await import("../dist/calculator-compatibility.js");
  const definition = calculator(op("mod", ref("a"), 3), [field("a", -5)]);
  definition.formulas.push({ id: "constant", expression: op("round", -2.5) });
  definition.results.push({ id: "other", label: "Друг", ref: "constant" });
  assert.deepEqual(incompatibleOutputs(definition), []);
  assert.deepEqual(calculate(calculator(op("min", 1 + Number.EPSILON, 1)), new Map()), [1]);
  assert.deepEqual(calculate(calculator(op("max", 1, 1 + Number.EPSILON)), new Map()), [1 + Number.EPSILON]);
  assert.ok(Object.is(calculate(calculator(op("min", 0, -0)), new Map())[0], -0));
  assert.ok(Object.is(calculate(calculator(op("max", -0, 0)), new Map())[0], 0));
  assert.deepEqual(calculate(calculator(op("ceil", 1 + Number.EPSILON)), new Map()), [2]);
  assert.deepEqual(calculate(calculator(op("floor", 1 - Number.EPSILON)), new Map()), [0]);
  const original = JSON.stringify(definition);
  const session = new CalculatorSession(definition);
  const stable = session.outcome("constant");
  assert.deepEqual(stable, { value: -2 });
  assert.deepEqual(session.outcome("formula"), { value: -2 });
  session.setInput("a", NaN);
  assert.ok("error" in session.outcome("formula"));
  assert.equal(session.outcome("constant"), stable);
  session.setInput("a", 9);
  assert.deepEqual(session.outcome("formula"), { value: 0 });
  assert.equal(JSON.stringify(definition), original);
});

test("rejected and slow writes keep later values in input order", async () => {
  const { CalculatorWrites } = await import("../dist/calculator-writes.js");
  const writes = new CalculatorWrites();
  const completed = [];
  let release;
  const first = writes.enqueue(async () => {
    await new Promise(resolve => { release = resolve; });
    completed.push(9);
  });
  const blocked = writes.enqueue(async () => { throw new Error("quota"); });
  const last = writes.enqueue(async () => { completed.push(43); });
  await Promise.resolve();
  assert.deepEqual(completed, []);
  release();
  await assert.rejects(blocked, /quota/u);
  await writes.settled();
  await Promise.all([first, last]);
  assert.deepEqual(completed, [9, 43]);
});
