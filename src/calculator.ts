import { expandChoiceValues, validateChoiceRules } from "./dependent-choices.js";
import type { ChoiceRules } from "./dependent-choices.js";
import { validateInputActivation } from "./input-activation.js";
import type { ActiveWhen } from "./input-activation.js";
import { expandLinkedValues, validateLinkedInputs } from "./linked-inputs.js";
import type { LinkedInputs } from "./linked-inputs.js";
import { validDocumentStyle } from "./document-style.js";
import type { DocumentStyle } from "./document-style.js";
import { validTag, tagKey } from "./library-tags.js";
import type { Tag } from "./library-tags.js";
import { CalculatorGraph } from "./calculator-engine.js";
import type { CalculationOutcome } from "./calculator-engine.js";
import { CalculatorError, checkedNumber as number, invalid } from "./calculator-input.js";
import { arithmetic as math, comparisons } from "./calculator-math.js";
export { CalculatorError, checkedInput } from "./calculator-input.js";
import { assetReferences } from "./calculator-images.js";
import { validateLayout } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";

export type Expression = number | { ref: string } | { op: string; args: Expression[] } |
  { table: string; key: Expression } | { if: [Condition, Expression, Expression] };
type Condition = { op: string; args: [Expression, Expression] };
type Label = { id: string; label: string; unit?: string };
export type Parameter = Label & { choiceRules?: ChoiceRules; activeWhen?: ActiveWhen; style?: DocumentStyle; default: number; min?: number; max?: number; step?: number; abbreviation?: string; choices?: number[]; choiceLabels?: string[] | Record<string, string>; locked?: boolean };
export type CombinedResult = {
  parts: string[];
  separator: string;
  quantity?: number | { ref: string };
  note?: { text: string; when?: { ref: string; equals: number } };
};
export type CalculatorResult = Label & { combined?: CombinedResult; labelStyle?: DocumentStyle; valueStyle?: DocumentStyle; ref: string; decimals?: number; abbreviation?: string; hidden?: boolean };
export function resultReferences({ ref, combined }: CalculatorResult): string[] {
  return [ref, ...(combined?.parts ?? []),
    ...(typeof combined?.quantity === "object" ? [combined.quantity.ref] : []),
    ...(combined?.note?.when ? [combined.note.when.ref] : [])];
}

export type Calculator = {
  name: string;
  tags?: Tag[];
  linkedInputs?: LinkedInputs[];
  description?: string;
  parameters: Parameter[];
  constants: { id: string; value: number; locked?: boolean }[];
  tables: { id: string; rows: [number, number][] }[];
  formulas: { id: string; expression: Expression }[];
  results: CalculatorResult[];
  layout?: LayoutItem[];
};

const identifier = /^[A-Za-z][A-Za-z0-9_]{0,47}$/u;
const MAX_BATCH = 32;
export const MAX_FORMULAS = 256;
export const MAX_PARAMETERS = 40;
export const MAX_RESULTS = 40;
const MAX_EXPRESSION_NODES = MAX_FORMULAS * 32;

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
function label(record: Record<string, unknown>, path: string): void {
  id(record.id, path);
  text(record.label, path);
  if (Object.hasOwn(record, "unit")) text(record.unit, path, 24);
}

export function validateCalculator(value: unknown): Calculator {
  const shape = object(value, "Калкулатор", ["name", "parameters", "constants", "tables", "formulas", "results"], ["description", "layout", "tags", "linkedInputs"]);
  const title = text(shape.name, "name");
  if (Object.hasOwn(shape, "tags")) {
    const tags = array(shape.tags, "tags", 0, 100);
    if (!tags.every(validTag) || new Set(tags.map(tag => tagKey((tag as Tag).name))).size !== tags.length) {
      invalid("tags", "невалиден или повтарящ се таг");
    }
  }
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

  for (const item of array(shape.parameters, "parameters", 0, MAX_PARAMETERS)) {
    const row = object(item, "parameters", ["id", "label", "default"], ["unit", "min", "max", "step", "abbreviation", "choices", "choiceLabels", "locked", "style", "activeWhen", "choiceRules"]);
    const key = declare(row.id, "parameters", references);
    label(row, key);
    if (Object.hasOwn(row, "style") && !validDocumentStyle(row.style)) invalid(key, "невалиден стил");
    if (Object.hasOwn(row, "activeWhen")) {
      const rule = object(row.activeWhen, key, ["ref", "equals"]);
      id(rule.ref, key);
      number(rule.equals, key);
    }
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
      if (Object.hasOwn(row, "choiceLabels")) {
        const path = `${key}.choiceLabels`;
        if (Array.isArray(row.choiceLabels)) {
          array(row.choiceLabels, path, choices.length, choices.length).forEach(value => text(value, path));
        } else {
          const labels = object(row.choiceLabels, path, [], choices.map(String));
          for (const value of Object.values(labels)) text(value, path);
        }
      }
    } else if (Object.hasOwn(row, "choiceLabels")) {
      invalid(key, "choiceLabels изисква choices");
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
  const formulas = array(shape.formulas, "formulas", 0, MAX_FORMULAS).map(item => {
    const row = object(item, "formulas", ["id", "expression"]);
    return { key: declare(row.id, "formulas", references), expression: row.expression };
  });
  let nodes = 0;
  function checkExpression(raw: unknown, path: string, refs: Set<string>, depth = 1): void {
    if (++nodes > MAX_EXPRESSION_NODES || depth > 24) invalid(path, "формулите са твърде сложни");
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

  for (const item of array(shape.results, "results", 0, MAX_RESULTS)) {
    const row = object(item, "results", ["id", "label", "ref"], ["unit", "decimals", "abbreviation", "hidden", "labelStyle", "valueStyle", "combined"]);
    const key = id(row.id, "results");
    for (const style of ["labelStyle", "valueStyle"]) if (Object.hasOwn(row, style) && !validDocumentStyle(row[style])) invalid(key, "невалиден стил");
    if (resultIds.has(key)) invalid(key, "повторен идентификатор на резултат");
    resultIds.add(key);
    label(row, key);
    if (!references.has(id(row.ref, key))) invalid(key, "непозната стойност на резултата");
    if (Object.hasOwn(row, "combined")) {
      const combined = object(row.combined, key, ["parts", "separator"], ["quantity", "note"]);
      const checkRef = (ref: unknown) => {
        if (!references.has(id(ref, key))) invalid(key, "непозната стойност на комбинирания резултат");
      };
      array(combined.parts, key, 1, 15).forEach(checkRef);
      if (typeof combined.separator !== "string" || combined.separator.length > 24 ||
        /[\u0000-\u001f\u007f]/u.test(combined.separator)) invalid(key, "невалиден разделител");
      if (Object.hasOwn(combined, "quantity")) {
        if (typeof combined.quantity === "number") {
          if (!Number.isSafeInteger(combined.quantity) || combined.quantity < 0) invalid(key, "невалидно количество");
        } else checkRef(object(combined.quantity, key, ["ref"]).ref);
      }
      if (Object.hasOwn(combined, "note")) {
        const note = object(combined.note, key, ["text"], ["when"]);
        text(note.text, key, 200);
        if (Object.hasOwn(note, "when")) {
          const when = object(note.when, key, ["ref", "equals"]);
          checkRef(when.ref);
          number(when.equals, key);
        }
      }
    }
    if (Object.hasOwn(row, "abbreviation")) text(row.abbreviation, key, 16);
    if (Object.hasOwn(row, "hidden") && typeof row.hidden !== "boolean") invalid(key, "hidden трябва да е true или false");
    if (Object.hasOwn(row, "decimals")) {
      const digits = number(row.decimals, key);
      if (!Number.isInteger(digits) || digits < 0 || digits > 8) invalid(key, "decimals трябва да е цяло число от 0 до 8");
    }
  }
  let calculator = value as Calculator;
  validateChoiceRules(calculator);
  validateInputActivation(calculator);
  validateLinkedInputs(calculator);
  if (Object.hasOwn(shape, "layout")) {
    const layout = validateLayout(shape.layout, calculator, message => invalid("layout", message));
    if (layout !== calculator.layout) calculator = { ...calculator, layout };
  }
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
  const graph = new CalculatorGraph(calculator);
  for (const result of calculator.results) for (const ref of resultReferences(result)) {
    const outcome = graph.outcome(ref);
    if ("error" in outcome && !dependsOnInput(ref)) {
      invalid(title, `формулата не може да се изчисли. ${outcome.error}`);
    }
  }
  return calculator;
}

function resolver(calculator: Calculator, inputs: ReadonlyMap<string, number>): CalculatorGraph {
  const graph = new CalculatorGraph(calculator);
  for (const [id, value] of inputs) graph.setInput(id, value);
  return graph;
}

export function calculate(calculator: Calculator, inputs: ReadonlyMap<string, number>): number[] {
  const graph = resolver(calculator, inputs);
  return calculator.results.map(row => graph.value(row.ref));
}

export function calculateOutcomes(
  calculator: Calculator, inputs: ReadonlyMap<string, number> = new Map(),
): CalculationOutcome[] {
  const graph = resolver(calculator, inputs);
  return calculator.results.map(row => graph.outcome(row.ref));
}

export function decodeCalculators(source: string): Calculator[] {
  let value: unknown;
  try { value = JSON.parse(source.replace(/^\uFEFF/u, "")); }
  catch { invalid("JSON", "невалиден JSON файл"); }
  const envelope = object(value, "JSON", ["format", "version", "calculators"]);
  if (envelope.format !== "shopdraw-calculators" || envelope.version !== 1) invalid("JSON", "неподдържан формат или версия");
  return array(envelope.calculators, "calculators", 1, MAX_BATCH).map(value => {
    const calculator = validateCalculator(value);
    if (assetReferences(calculator).size) invalid("JSON", "липсват вградени файлове");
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
  const definitions = calculators.map(source => {
    const calculator = validateCalculator(source);
    if (assetReferences(calculator).size) invalid("JSON", "липсват вградени файлове");
    return calculator;
  });
  const envelope = { format: "shopdraw-calculators", version: 1, calculators: definitions };
  return JSON.stringify(envelope, null, 2) + "\n";
}

export function withCalculatorValues(calculator: Calculator, values: ReadonlyMap<string, number>): Calculator {
  values = expandLinkedValues(calculator, expandChoiceValues(calculator, values));
  const definition: Calculator = {
    ...calculator,
    parameters: calculator.parameters.map(row => ({ ...row, default: values.get(row.id) ?? row.default })),
    constants: calculator.constants.map(row => ({ ...row, value: values.get(row.id) ?? row.value })),
  };
  return validateCalculator(definition);
}
