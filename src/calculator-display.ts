import { calculatorOutputs } from "./calculator-layout.js";
import { CalculatorSession } from "./calculator-session.js";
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
  const active = session ?? new CalculatorSession(definition);
  if (inputs) for (const [id, value] of inputs) active.setInput(id, value);
  const outcomes = definition.results.map(({ ref }) => active.outcome(ref));
  const values = outcomes.map(outcome => "value" in outcome ? outcome.value : NaN);
  const unavailable = new Map(definition.results.flatMap(({ id, hidden }, index) => {
    const outcome = outcomes[index];
    return !hidden && "error" in outcome ? [[id, outcome.error] as const] : [];
  }));
  const byId = new Map(definition.results.map(row => [row.id, row]));
  const display = visibleResults(definition, values).map(row => {
    const { ref, combined, unit, decimals } = byId.get(row.id)!;
    if (!combined) return { ...row, note: "" };
    const numberFormat = new Intl.NumberFormat("bg", decimals === undefined ? { maximumSignificantDigits: 12 } :
      { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    function read(key: string): number | undefined {
      const outcome = active.outcome(key);
      if ("value" in outcome) return outcome.value;
      unavailable.set(row.id, outcome.error);
      return undefined;
    }
    const numbers = [ref, ...combined.parts].map(read);
    const quantity = typeof combined.quantity === "object" ? read(combined.quantity.ref) : combined.quantity;
    if (quantity !== undefined && (!Number.isSafeInteger(quantity) || quantity < 0)) {
      unavailable.set(row.id, "Количеството трябва да е цяло неотрицателно число.");
    }
    const condition = combined.note?.when;
    const note = combined.note && (!condition || read(condition.ref) === condition.equals) ? combined.note.text : "";
    const value = unavailable.has(row.id) ? "—" :
      numbers.map(value => numberFormat.format(value!)).join(combined.separator) + (unit ? ` ${unit}` : "") +
      (quantity === undefined ? "" : ` — ${quantity} бр.`);
    return { ...row, value, note: unavailable.has(row.id) ? "" : note,
      line: `${row.caption}: ${value}${!unavailable.has(row.id) && note ? ` · ${note}` : ""}` };
  });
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
