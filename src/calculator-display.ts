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

export function visibleResultLines(definition: Calculator, values: readonly number[]): string[] {
  return definition.results.flatMap(({ hidden, label, abbreviation, decimals, unit }, index) => {
    if (hidden) return [];
    const number = Number.isFinite(values[index]) ? new Intl.NumberFormat("bg", decimals === undefined ? { maximumSignificantDigits: 12 } :
      { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(values[index]) : "—";
    const visibleLabel = resultDescription(label) || `Резултат ${index + 1}`;
    const visibleAbbreviation = abbreviation && !/^R\d+$/u.test(abbreviation) ? abbreviation : undefined;
    return [`${displayCaption(visibleLabel, visibleAbbreviation)}: ${number}${unit ? ` ${unit}` : ""}`];
  });
}

export function calculatorResultLines(calculator: Calculator): string[] {
  const values = calculate(calculator, new Map());
  const declared = new Set(calculator.results.map(result => result.ref));
  const extra = [];
  for (const formula of calculator.formulas) {
    // Restore legacy formula outputs without mutating the stored definition.
    if (declared.has(formula.id)) continue;
    const result = { id: formula.id, ref: formula.id, label: "Резултат" };
    extra.push(result);
    try {
      values.push(calculate({ ...calculator, results: [result] }, new Map())[0]);
    } catch { values.push(NaN); }
  }
  return visibleResultLines({ ...calculator, results: [...calculator.results, ...extra] }, values);
}

export function resultClipboardText(name: string, lines: readonly string[]): string {
  return lines.length ? [name, ...lines].join("\n") : "";
}
