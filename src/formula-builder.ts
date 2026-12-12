import { expandLinkedValues } from "./linked-inputs.js";
import { expressionReferences } from "./calculator-engine.js";
import { CalculatorError, validateCalculator } from "./calculator.js";
import type { Calculator, CalculatorResult, Expression } from "./calculator.js";

const operators = { "+": "add", "−": "sub", "×": "mul", "÷": "div" } as const;
type Operator = keyof typeof operators;
export type Token = Operator | "(" | ")" | { expression: Expression };
export const signs = ["+", "−", "×", "÷", "(", ")"] as const;
function isOperator(token: Token | undefined): token is Operator {
  return typeof token === "string" && Object.hasOwn(operators, token);
}
function priority(token: Operator): number {
  return token === "+" || token === "−" ? 1 : 2;
}

export function compileFormula(tokens: Token[]): Expression {
  let index = 0;
  function expression(min = 1, depth = 0): Expression {
    if (depth > 24) throw new CalculatorError("Твърде много вложени скоби.");
    const first = tokens[index++];
    let left: Expression;
    if (first === "(") {
      left = expression(1, depth + 1);
      if (tokens[index++] !== ")") throw new CalculatorError("Липсва дясна скоба.");
    } else if (typeof first === "object") {
      left = first.expression;
    } else {
      throw new CalculatorError("Добавете число или лява скоба.");
    }
    let next = tokens[index];
    while (isOperator(next) && priority(next) >= min) {
      index++;
      left = { op: operators[next], args: [left, expression(priority(next) + 1, depth + 1)] };
      next = tokens[index];
    }
    return left;
  }
  const result = expression();
  if (index !== tokens.length) throw new CalculatorError("Проверете знаците и скобите между числата.");
  return result;
}

export function formulaTokens(expression: Expression, minimum = 0): Token[] {
  if (typeof expression === "object" && "op" in expression) {
    const sign = signs.find((item): item is Operator => isOperator(item) && operators[item] === expression.op);
    if (sign) {
      const order = priority(sign);
      const tokens: Token[] = [...formulaTokens(expression.args[0], order), sign, ...formulaTokens(expression.args[1], order + 1)];
      return order < minimum ? ["(", ...tokens, ")"] : tokens;
    }
  }
  return [{ expression }];
}

export function formulaReferences(tokens: Token[]): Set<string> {
  const references = new Set<string>();
  for (const token of tokens) if (typeof token === "object") expressionReferences(token.expression, references);
  return references;
}

export function dependsOn(rows: ReadonlyMap<string, Token[]>, from: string, target: string): boolean {
  const pending = [from];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === target) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const ref of formulaReferences(rows.get(id) ?? [])) pending.push(ref);
  }
  return false;
}

export type FormulaRow = {
  id: string;
  tokens: Token[];
  result?: CalculatorResult;
  direct?: string;
};

export function formulaRows(calculator: Calculator): FormulaRow[] {
  const claimed = new Set<string>();
  const rows: FormulaRow[] = calculator.formulas.map(({ id, expression }) => {
    const result = calculator.results.find(output => !output.combined && output.ref === id);
    if (result) claimed.add(result.id);
    return { id, tokens: formulaTokens(expression), result };
  });
  for (const result of calculator.results) {
    if (!result.combined && !claimed.has(result.id)) {
      rows.push({ id: freshFormulaId("formula"), tokens: [{ expression: { ref: result.ref } }], direct: result.ref, result });
    }
  }
  return rows;
}

export function freshFormulaId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function addFormulaRow(rows: FormulaRow[], calculator: Calculator): FormulaRow {
  const used = new Set([...calculator.parameters, ...calculator.constants, ...calculator.tables].map(row => row.id));
  for (const row of rows) {
    used.add(row.id.split("_")[0]);
    if (row.result) used.add(row.result.abbreviation ?? row.result.label);
  }
  let index = 1;
  while (used.has(`R${index}`)) index++;
  const abbreviation = `R${index}`;
  const id = freshFormulaId(abbreviation);
  return { id, tokens: [], result: { id: freshFormulaId("result"), ref: id, label: abbreviation, abbreviation } };
}

export function ensureFormulaResult(row: FormulaRow): CalculatorResult {
  return row.result ??= { id: freshFormulaId("result"), ref: row.id, label: "Резултат" };
}

export function isDirectResult(row: FormulaRow): boolean {
  const expression = row.tokens.length === 1 && typeof row.tokens[0] === "object" ? row.tokens[0].expression : null;
  return !!expression && typeof expression === "object" && "ref" in expression && expression.ref === row.direct;
}

export function applyFormulaRows(calculator: Calculator, rows: FormulaRow[], reorderResults: boolean): Calculator {
  const formulas: Calculator["formulas"] = [];
  const outputs: CalculatorResult[] = calculator.results.filter(result => result.combined);
  const referenced = new Set(rows.flatMap(row => [...formulaReferences(row.tokens)]));
  for (const row of rows) {
    const expression = compileFormula(row.tokens);
    const direct = isDirectResult(row) && !referenced.has(row.id);
    if (!direct) formulas.push({ id: row.id, expression });
    if (row.result) outputs.push({ ...row.result, ref: direct ? row.direct! : row.id });
  }
  if (!reorderResults) {
    const indexes = new Map(calculator.results.map((row, index) => [row.id, index]));
    outputs.sort((a, b) => (indexes.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (indexes.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  const candidate = { ...calculator, formulas, results: outputs };
  const computed = expandLinkedValues(candidate, new Map());
  return validateCalculator({ ...candidate, parameters: candidate.parameters.map(field =>
    computed.has(field.id) ? { ...field, default: computed.get(field.id)! } : field) });
}

export function assertUnused(rows: FormulaRow[], id: string): void {
  if (rows.some(row => row.id !== id && formulaReferences(row.tokens).has(id))) {
    throw new CalculatorError("Стойността се използва в друга формула или резултат. Първо премахнете препратките.");
  }
}
