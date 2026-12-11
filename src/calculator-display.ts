import { calculatorOutputs } from "./calculator-layout.js";
import { CalculatorSession } from "./calculator-session.js";
import { calculateOutcomes } from "./calculator.js";
import type { Calculator } from "./calculator.js";

const decimal = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:[eE][+-]?\d+)?$/u;

export function parseDecimal(source: string): number {
  const text = source.trim();
  if (!decimal.test(text)) return NaN;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : NaN;
}

export function displayCaption(label: string, abbreviation?: string): string {
  return abbreviation && abbreviation !== label ? `${abbreviation} — ${label}` : label;
}

export function resultDescription(label: string): string {
  return /^(R\d+|Резултат(?: \d+)?)$/u.test(label) ? "" : label;
}

function visibleResults(definition: Calculator, values: readonly number[]) {
  return definition.results.flatMap(({ id, hidden, label, abbreviation, decimals, unit }, index) => {
    if (hidden) return [];
    const number = Number.isFinite(values[index]) ? new Intl.NumberFormat("bg", decimals === undefined ? { maximumSignificantDigits: 12 } :
      { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(values[index]) : "—";
    const visibleLabel = resultDescription(label) || `Резултат ${index + 1}`;
    const visibleAbbreviation = abbreviation && !/^R\d+$/u.test(abbreviation) ? abbreviation : undefined;
    const caption = displayCaption(visibleLabel, visibleAbbreviation);
    const value = `${number}${unit ? ` ${unit}` : ""}`;
    return [{ id, caption, value, line: `${caption}: ${value}` }];
  });
}

export function visibleResultLines(definition: Calculator, values: readonly number[]): string[] {
  return visibleResults(definition, values).map(result => result.line);
}

export function calculatorResultState(calculator: Calculator, inputs?: ReadonlyMap<string, number>, session?: CalculatorSession) {
  const definition = { ...calculator, results: calculatorOutputs(calculator) };
  if (session && inputs) for (const [id, value] of inputs) session.setInput(id, value);
  const outcomes = session ? definition.results.map(({ ref }) => session.outcome(ref)) : calculateOutcomes(definition, inputs);
  const values = outcomes.map(outcome => "value" in outcome ? outcome.value : NaN);
  const unavailable = new Map(definition.results.flatMap(({ id, hidden }, index) => {
    const outcome = outcomes[index];
    return !hidden && "error" in outcome ? [[id, outcome.error] as const] : [];
  }));
  const display = visibleResults(definition, values);
  return {
    entries: new Map(display.map(({ id, line }) => [id, line])),
    display: new Map(display.map(row => [row.id, row])),
    unavailable,
  };
}

export function calculatorResultEntries(calculator: Calculator): Map<string, string> {
  return calculatorResultState(calculator).entries;
}

export function calculatorResultLines(calculator: Calculator): string[] {
  return [...calculatorResultEntries(calculator).values()];
}

export function resultClipboardText(name: string, lines: readonly string[]): string {
  return lines.length ? [name, ...lines].join("\n") : "";
}
