import { imageReferences } from "./calculator-images.js";
import { validateLayout } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";

export type Expression = number | { ref: string } | { op: string; args: Expression[] } |
  { table: string; key: Expression } | { if: [Condition, Expression, Expression] };
type Condition = { op: string; args: [Expression, Expression] };
type Label = { id: string; label: string; unit?: string };
export type Parameter = Label & { default: number; min?: number; max?: number; step?: number; abbreviation?: string; choices?: number[]; locked?: boolean };
export type CalculatorResult = Label & { ref: string; decimals?: number; abbreviation?: string; hidden?: boolean };
export type Calculator = {
  name: string;
  description?: string;
  parameters: Parameter[];
  constants: { id: string; value: number; locked?: boolean }[];
  tables: { id: string; rows: [number, number][] }[];
  formulas: { id: string; expression: Expression }[];
  results: CalculatorResult[];
  layout?: LayoutItem[];
};

const math = new Map<string, [number, (...values: number[]) => number]>([
  ["add", [2, (a, b) => a + b]], ["sub", [2, (a, b) => a - b]],
  ["mul", [2, (a, b) => a * b]], ["div", [2, (a, b) => a / b]],
  ["mod", [2, (a, b) => a % b]], ["pow", [2, Math.pow]],
  ["min", [2, Math.min]], ["max", [2, Math.max]], ["abs", [1, Math.abs]],
  ["sqrt", [1, Math.sqrt]], ["round", [1, Math.round]], ["ceil", [1, Math.ceil]], ["floor", [1, Math.floor]],
]);
const comparisons = new Map<string, (a: number, b: number) => boolean>([
  ["eq", (a, b) => a === b], ["ne", (a, b) => a !== b], ["lt", (a, b) => a < b],
  ["lte", (a, b) => a <= b], ["gt", (a, b) => a > b], ["gte", (a, b) => a >= b],
]);
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,47}$/u;
const MAX_BATCH = 32;

export class CalculatorError extends Error {}

function invalid(path: string, message: string): never {
  throw new CalculatorError(`${path}: ${message}`);
}
function object(value: unknown, path: string, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(path, "очаква се обект");
  const record = value as Record<string, unknown>;
  for (const key of required) if (!Object.hasOwn(record, key)) invalid(path, `липсва „${key}“`);
  for (const key of Object.keys(record)) if (![...required, ...optional].includes(key)) invalid(path, `непознато поле „${key}“`);
  return record;
}
function array(value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(path, `очаква се списък с ${min}–${max} елемента`);
  return value;
}
function text(value: unknown, path: string, max = 120): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) invalid(path, `очаква се текст с до ${max} знака`);
  return value;
}
function id(value: unknown, path: string): string {
  if (typeof value !== "string" || !identifier.test(value)) invalid(path, "невалиден идентификатор");
  return value;
}
function number(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(path, "очаква се крайно число");
  return value;
}
function label(record: Record<string, unknown>, path: string): void {
  id(record.id, path);
  text(record.label, path);
  if (Object.hasOwn(record, "unit")) text(record.unit, path, 24);
}

export function validateCalculator(value: unknown): Calculator {
  const shape = object(value, "Калкулатор", ["name", "parameters", "constants", "tables", "formulas", "results"], ["description", "layout"]);
  const title = text(shape.name, "name");
  if (Object.hasOwn(shape, "description")) text(shape.description, "description", 1000);
  const namespace = new Set<string>();
  const references = new Set<string>();
  const tables = new Set<string>();
  const dependencies = new Map<string, Set<string>>();
  const resultIds = new Set<string>();
  function declare(value: unknown, path: string, destination: Set<string>): string {
    const key = id(value, path);
    if (namespace.has(key)) invalid(path, `повторен идентификатор „${key}“`);
    namespace.add(key);
    destination.add(key);
    return key;
  }

  for (const item of array(shape.parameters, "parameters", 0, 40)) {
    const row = object(item, "parameters", ["id", "label", "default"], ["unit", "min", "max", "step", "abbreviation", "choices", "locked"]);
    const key = declare(row.id, "parameters", references);
    label(row, key);
    const initial = number(row.default, key);
    const min = Object.hasOwn(row, "min") ? number(row.min, key) : -Infinity;
    const max = Object.hasOwn(row, "max") ? number(row.max, key) : Infinity;
    if (min > initial || max < initial) invalid(key, "началната стойност е извън границите");
    if (Object.hasOwn(row, "step") && number(row.step, key) <= 0) invalid(key, "стъпката трябва да е положителна");
    if (Object.hasOwn(row, "abbreviation")) text(row.abbreviation, key, 16);
    if (Object.hasOwn(row, "locked") && typeof row.locked !== "boolean") invalid(key, "locked трябва да е true или false");
    if (Object.hasOwn(row, "choices")) {
      const choices = array(row.choices, key, 1, 32).map(choice => number(choice, key));
      if (new Set(choices).size !== choices.length || choices.some(choice => choice < min || choice > max)) {
        invalid(key, "изборът съдържа повторения или стойности извън границите");
      }
      if (!choices.includes(initial)) invalid(key, "стойността трябва да присъства в списъка за избор");
    }
  }
  for (const item of array(shape.constants, "constants", 0, 64)) {
    const row = object(item, "constants", ["id", "value"], ["locked"]);
    const key = declare(row.id, "constants", references);
    number(row.value, key);
    if (Object.hasOwn(row, "locked") && typeof row.locked !== "boolean") invalid(key, "locked трябва да е true или false");
  }
  for (const item of array(shape.tables, "tables", 0, 32)) {
    const row = object(item, "tables", ["id", "rows"]);
    const key = declare(row.id, "tables", tables);
    const keys = new Set<number>();
    for (const pair of array(row.rows, key, 1, 200)) {
      const [input, output] = array(pair, key, 2, 2);
      const numericKey = number(input, key);
      if (keys.has(numericKey)) invalid(key, "повторен ключ в таблицата");
      keys.add(numericKey);
      number(output, key);
    }
  }
  const formulas = array(shape.formulas, "formulas", 0, 64).map(item => {
    const row = object(item, "formulas", ["id", "expression"]);
    return { key: declare(row.id, "formulas", references), expression: row.expression };
  });
  let nodes = 0;
  function checkExpression(raw: unknown, path: string, refs: Set<string>, depth = 1): void {
    if (++nodes > 2048 || depth > 24) invalid(path, "формулите са твърде сложни");
    if (typeof raw === "number") {
      number(raw, path);
      return;
    }
    const expression = object(raw, path, [], ["ref", "op", "args", "table", "key", "if"]);
    const child = (item: unknown) => checkExpression(item, path, refs, depth + 1);
    if (Object.hasOwn(expression, "ref")) {
      object(raw, path, ["ref"]);
      const key = id(expression.ref, path);
      if (!references.has(key)) invalid(path, `непозната стойност „${key}“`);
      refs.add(key);
    } else if (Object.hasOwn(expression, "table")) {
      object(raw, path, ["table", "key"]);
      if (!tables.has(id(expression.table, path))) invalid(path, "непозната справочна таблица");
      child(expression.key);
    } else if (Object.hasOwn(expression, "if")) {
      object(raw, path, ["if"]);
      const [test, yes, no] = array(expression.if, path, 3, 3);
      const condition = object(test, path, ["op", "args"]);
      if (!comparisons.has(text(condition.op, path))) invalid(path, "непознато сравнение");
      array(condition.args, path, 2, 2).forEach(child);
      child(yes);
      child(no);
    } else {
      object(raw, path, ["op", "args"]);
      const operation = math.get(text(expression.op, path));
      if (!operation) invalid(path, "непозната математическа операция");
      array(expression.args, path, operation[0], operation[0]).forEach(child);
    }
  }
  for (const { key, expression } of formulas) {
    const refs = new Set<string>();
    checkExpression(expression, key, refs);
    dependencies.set(key, refs);
  }
  const visiting = new Set<string>();
  const checked = new Set<string>();
  function visit(key: string): void {
    if (visiting.has(key)) invalid(key, "циклична зависимост");
    const refs = dependencies.get(key);
    if (!refs || checked.has(key)) return;
    visiting.add(key);
    refs.forEach(visit);
    visiting.delete(key);
    checked.add(key);
  }
  formulas.forEach(({ key }) => visit(key));

  for (const item of array(shape.results, "results", 1, 40)) {
    const row = object(item, "results", ["id", "label", "ref"], ["unit", "decimals", "abbreviation", "hidden"]);
    const key = id(row.id, "results");
    if (resultIds.has(key)) invalid(key, "повторен идентификатор на резултат");
    resultIds.add(key);
    label(row, key);
    if (!references.has(id(row.ref, key))) invalid(key, "непозната стойност на резултата");
    if (Object.hasOwn(row, "abbreviation")) text(row.abbreviation, key, 16);
    if (Object.hasOwn(row, "hidden") && typeof row.hidden !== "boolean") invalid(key, "hidden трябва да е true или false");
    if (Object.hasOwn(row, "decimals")) {
      const digits = number(row.decimals, key);
      if (!Number.isInteger(digits) || digits < 0 || digits > 8) invalid(key, "decimals трябва да е цяло число от 0 до 8");
    }
  }
  const calculator = value as Calculator;
  if (Object.hasOwn(shape, "layout")) validateLayout(shape.layout, calculator, message => invalid("layout", message));
  // A numeric value can be stored even when a formula is outside its domain.
  // Reject calculation errors that cannot depend on an editable value.
  const inputs = new Set([...calculator.parameters, ...calculator.constants].map(({ id }) => id));
  const checkedInputs = new Map<string, boolean>();
  function dependsOnInput(key: string): boolean {
    if (inputs.has(key)) return true;
    const known = checkedInputs.get(key);
    if (known !== undefined) return known;
    const found = [...dependencies.get(key) ?? []].some(dependsOnInput);
    checkedInputs.set(key, found);
    return found;
  }
  calculateOutcomes(calculator).forEach((outcome, index) => {
    if ("error" in outcome && !dependsOnInput(calculator.results[index].ref)) {
      invalid(title, `формулата не може да се изчисли. ${outcome.error}`);
    }
  });
  return calculator;
}

export function checkedInput(field: Parameter, value: number): number {
  number(value, field.label);
  if (value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) {
    invalid(field.label, "стойността е извън допустимите граници");
  }
  if (field.choices && !field.choices.includes(value)) {
    invalid(field.label, "изберете стойност от списъка");
  }
  return value;
}

function calculatorResolver(calculator: Calculator, inputs: ReadonlyMap<string, number>) {
  const values = new Map<string, number>();
  const parameters = new Map(calculator.parameters.map(field => [field.id, field]));
  const constants = new Map(calculator.constants.map(field => [field.id, field.value]));
  const formulas = new Map(calculator.formulas.map(row => [row.id, row.expression]));
  const tables = new Map(calculator.tables.map(row => [row.id, new Map(row.rows)]));
  function resolve(key: string): number {
    if (values.has(key)) return values.get(key)!;
    const parameter = parameters.get(key);
    const expression = formulas.get(key);
    let value: number;
    if (parameter) value = checkedInput(parameter, inputs.get(key) ?? parameter.default);
    else if (constants.has(key)) value = number(inputs.get(key) ?? constants.get(key), key);
    else if (expression !== undefined) value = evaluate(expression, key);
    else invalid(key, "липсва стойност");
    values.set(key, value);
    return value;
  }
  function evaluate(expression: Expression, path: string): number {
    if (typeof expression === "number") return expression;
    if ("ref" in expression) return resolve(expression.ref);
    if ("table" in expression) {
      const key = evaluate(expression.key, path);
      const result = tables.get(expression.table)!.get(key);
      if (result === undefined) invalid(path, `в „${expression.table}“ няма стойност за ${key}`);
      return result;
    }
    if ("if" in expression) {
      const [{ op, args: [a, b] }, yes, no] = expression.if;
      return evaluate(comparisons.get(op)!(evaluate(a, path), evaluate(b, path)) ? yes : no, path);
    }
    const result = math.get(expression.op)![1](...expression.args.map(arg => evaluate(arg, path)));
    if (!Number.isFinite(result)) invalid(path, "недопустим математически резултат");
    return result;
  }
  return resolve;
}

export function calculate(calculator: Calculator, inputs: ReadonlyMap<string, number>): number[] {
  const resolve = calculatorResolver(calculator, inputs);
  return calculator.results.map(row => resolve(row.ref));
}

export type CalculationOutcome = { value: number } | { error: string };
export function calculateOutcomes(
  calculator: Calculator, inputs: ReadonlyMap<string, number> = new Map(),
): CalculationOutcome[] {
  const resolve = calculatorResolver(calculator, inputs);
  return calculator.results.map(({ ref }) => {
    try { return { value: resolve(ref) }; }
    catch (error) {
      if (!(error instanceof CalculatorError)) throw error;
      return { error: error.message };
    }
  });
}

export function decodeCalculators(source: string): Calculator[] {
  let value: unknown;
  try { value = JSON.parse(source.replace(/^\uFEFF/u, "")); }
  catch { invalid("JSON", "невалиден JSON файл"); }
  const envelope = object(value, "JSON", ["format", "version", "calculators"]);
  if (envelope.format !== "shopdraw-calculators" || envelope.version !== 1) invalid("JSON", "неподдържан формат или версия");
  return array(envelope.calculators, "calculators", 1, MAX_BATCH).map(value => {
    const calculator = validateCalculator(value);
    if (imageReferences(calculator).size) invalid("JSON", "липсват вградени изображения");
    return calculator;
  });
}

export async function readCalculatorFiles(files: File[]): Promise<Calculator[]> {
  if (!files.length || files.length > MAX_BATCH) {
    invalid("JSON", "изберете до 32 файла");
  }
  const calculators: Calculator[] = [];
  for (const file of files) {
    try {
      const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      calculators.push(...decodeCalculators(source));
    } catch (error) {
      invalid(file.name, error instanceof CalculatorError ? error.message : "файлът не може да бъде прочетен като UTF-8");
    }
    if (calculators.length > MAX_BATCH) invalid("JSON", "импортът допуска до 32 калкулатора");
  }
  return calculators;
}

export function encodeCalculators(calculators: Calculator[]): string {
  array(calculators, "calculators", 1, MAX_BATCH);
  const envelope = { format: "shopdraw-calculators", version: 1, calculators };
  for (const calculator of calculators) {
    validateCalculator(calculator);
    if (imageReferences(calculator).size) invalid("JSON", "липсват вградени изображения");
  }
  return JSON.stringify(envelope, null, 2) + "\n";
}

export function withCalculatorValues(calculator: Calculator, values: ReadonlyMap<string, number>): Calculator {
  const definition: Calculator = {
    ...calculator,
    parameters: calculator.parameters.map(row => ({ ...row, default: values.get(row.id) ?? row.default })),
    constants: calculator.constants.map(row => ({ ...row, value: values.get(row.id) ?? row.value })),
  };
  return validateCalculator(definition);
}
