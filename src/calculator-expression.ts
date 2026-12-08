import type { Expression } from "./calculator.js";

const signs: Record<string, string> = {
  add: "+", sub: "−", mul: "×", div: "÷", pow: "^", mod: "mod",
  eq: "=", ne: "≠", lt: "<", lte: "≤", gt: ">", gte: "≥",
};
const format = new Intl.NumberFormat("bg", { maximumSignificantDigits: 17, useGrouping: false });

export function expressionText(expression: Expression, caption: (id: string) => string): string {
  if (typeof expression === "number") return Number.isFinite(expression) ? format.format(expression) : "—";
  if ("ref" in expression) return caption(expression.ref);
  if ("table" in expression) return `${expression.table}[${expressionText(expression.key, caption)}]`;
  if ("if" in expression) {
    const [condition, yes, no] = expression.if;
    const [left, right] = condition.args.map(arg => expressionText(arg, caption));
    return `ако ${left} ${signs[condition.op]} ${right}: ${expressionText(yes, caption)}; иначе: ${expressionText(no, caption)}`;
  }
  const args = expression.args.map(arg => expressionText(arg, caption));
  return args.length === 2 && signs[expression.op]
    ? `(${args.join(` ${signs[expression.op]} `)})`
    : `${expression.op}(${args.join("; ")})`;
}
