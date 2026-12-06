import { calculatorOutputs } from "./calculator-layout.js";
import { calculate } from "./calculator.js";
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
    return [{ id, line: `${displayCaption(visibleLabel, visibleAbbreviation)}: ${number}${unit ? ` ${unit}` : ""}` }];
  });
}

export function visibleResultLines(definition: Calculator, values: readonly number[]): string[] {
  return visibleResults(definition, values).map(result => result.line);
}

export function calculatorResultEntries(calculator: Calculator): Map<string, string> {
  const values = calculate(calculator, new Map());
  const results = calculatorOutputs(calculator);
  for (const result of results.slice(calculator.results.length)) {
    try {
      values.push(calculate({ ...calculator, results: [result] }, new Map())[0]);
    } catch { values.push(NaN); }
  }
  return new Map(visibleResults({ ...calculator, results }, values).map(({ id, line }) => [id, line]));
}

export function calculatorResultLines(calculator: Calculator): string[] {
  return [...calculatorResultEntries(calculator).values()];
}

export function resultClipboardText(name: string, lines: readonly string[]): string {
  return lines.length ? [name, ...lines].join("\n") : "";
}
