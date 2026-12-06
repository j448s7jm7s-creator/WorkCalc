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

export function visibleResultLines(definition: Calculator, values: readonly number[]): string[] {
  return definition.results.flatMap(({ hidden, label, abbreviation, decimals, unit }, index) => {
    if (hidden) return [];
    const number = new Intl.NumberFormat("bg", decimals === undefined ? { maximumSignificantDigits: 12 } :
      { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(values[index]);
    return [`${displayCaption(label, abbreviation)}: ${number}${unit ? ` ${unit}` : ""}`];
  });
}

export function resultClipboardText(name: string, lines: readonly string[]): string {
  return lines.length ? [name, ...lines].join("\n") : "";
}
