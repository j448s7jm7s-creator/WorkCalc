import { inputActive } from "./input-activation.js";
import { arithmetic, comparisons } from "./calculator-math.js";
import { CalculatorError, checkedInput, checkedNumber, invalid } from "./calculator-input.js";
import type { Calculator, Expression } from "./calculator.js";

export type CalculationOutcome = { value: number } | { error: string };
type Evaluation = (path: string) => number;
class PendingReference {
  readonly id: string;
  constructor(id: string) { this.id = id; }
}

export function expressionReferences(expression: Expression, references = new Set<string>()): Set<string> {
  if (typeof expression === "number") return references;
  if ("ref" in expression) references.add(expression.ref);
  else if ("op" in expression) expression.args.forEach(operand => expressionReferences(operand, references));
  else if ("table" in expression) expressionReferences(expression.key, references);
  else {
    const [condition, yes, no] = expression.if;
    for (const operand of [...condition.args, yes, no]) expressionReferences(operand, references);
  }
  return references;
}

export class CalculatorGraph {
  readonly #inputs = new Map<string, number>();
  readonly #cache = new Map<string, CalculationOutcome>();
  readonly #sources = new Map<string, Evaluation>();
  readonly #dependents = new Map<string, Set<string>>();

  constructor(definition: Calculator, operations?: ReadonlyMap<string, (...values: number[]) => number>) {
    const tables = new Map(definition.tables.map(table => [table.id, new Map(table.rows)]));
    for (const field of definition.parameters) {
      this.#sources.set(field.id, () => inputActive(field, ref => this.#referenceValue(ref))
        ? checkedInput(field, this.#inputs.get(field.id) ?? field.default) : 0);
      if (field.activeWhen) this.#depend(field.activeWhen.ref, field.id);
    }
    for (const field of definition.constants) {
      this.#sources.set(field.id, () => checkedNumber(this.#inputs.get(field.id) ?? field.value, field.id));
    }
    const compile = (expression: Expression): Evaluation => {
      if (typeof expression === "number") return path => checkedNumber(expression, path);
      if ("ref" in expression) return () => this.#referenceValue(expression.ref);
      if ("table" in expression) {
        const key = compile(expression.key);
        const table = tables.get(expression.table);
        return path => {
          const index = key(path);
          return table?.get(index) ?? invalid(path, `в „${expression.table}“ няма стойност за ${index}`);
        };
      }
      if ("if" in expression) {
        const [{ op, args: [a, b] }, yes, no] = expression.if;
        const [left, right, then, otherwise] = [a, b, yes, no].map(compile);
        const compare = comparisons.get(op)!;
        return path => (compare(left(path), right(path)) ? then : otherwise)(path);
      }
      const operation = operations?.get(expression.op) ?? arithmetic.get(expression.op)?.[1];
      const args = expression.args.map(compile);
      return path => {
        if (!operation) invalid(path, "непозната математическа операция");
        const result = operation(...args.map(arg => arg(path)));
        if (!Number.isFinite(result)) invalid(path, "недопустим математически резултат");
        return result;
      };
    };
    for (const { id, expression } of definition.formulas) {
      this.#sources.set(id, compile(expression));
      for (const source of expressionReferences(expression)) {
        this.#depend(source, id);
      }
    }
  }

  #depend(source: string, target: string): void {
    const targets = this.#dependents.get(source) ?? new Set<string>();
    targets.add(target);
    this.#dependents.set(source, targets);
  }

  setInput(id: string, value: number): void {
    if (this.#inputs.has(id) && Object.is(this.#inputs.get(id), value)) return;
    this.#inputs.set(id, value);
    const pending = [id];
    const seen = new Set<string>();
    while (pending.length) {
      const current = pending.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      this.#cache.delete(current);
      pending.push(...this.#dependents.get(current) ?? []);
    }
  }

  #referenceValue(id: string): number {
    const cached = this.#cache.get(id);
    if (!cached) throw new PendingReference(id);
    if ("error" in cached) throw new CalculatorError(cached.error);
    return cached.value;
  }

  outcome(id: string): CalculationOutcome {
    const cached = this.#cache.get(id);
    if (cached) return cached;
    // Follow only the references reached by the current expression, including
    // only the selected branch of an if. The stack can span all formulas
    // without nesting their expression evaluators on the JavaScript stack.
    const pending = [id];
    const active = new Set(pending);
    while (pending.length) {
      const current = pending.at(-1)!;
      let result: CalculationOutcome;
      try {
        const source = this.#sources.get(current) ?? invalid(current, "липсва стойност");
        result = { value: source(current) };
      } catch (error) {
        if (error instanceof PendingReference) {
          if (!active.has(error.id)) {
            pending.push(error.id);
            active.add(error.id);
            continue;
          }
          result = { error: `${error.id}: циклична зависимост` };
        } else {
          if (!(error instanceof CalculatorError)) throw error;
          result = { error: error.message };
        }
      }
      this.#cache.set(current, result);
      pending.pop();
      active.delete(current);
    }
    return this.#cache.get(id)!;
  }

  value(id: string): number {
    const result = this.outcome(id);
    if ("error" in result) throw new CalculatorError(result.error);
    return result.value;
  }
}
