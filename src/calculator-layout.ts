import { imageIdPattern, isImageData } from "./calculator-images.js";
import type { Calculator, CalculatorResult } from "./calculator.js";

export type LayoutItem =
  | { kind: "input" | "result"; ref: string }
  | { kind: "section" | "subtitle" | "text"; text: string }
  | { kind: "divider" }
  | ({ kind: "image"; alt: string } & ({ data: string; assetId?: never } | { assetId: string; data?: never }));
const layoutLimit = 512 * 1024;

export function calculatorOutputs(calculator: Calculator): CalculatorResult[] {
  const declared = new Set(calculator.results.map(result => result.ref));
  return [
    ...calculator.results,
    ...calculator.formulas.filter(formula => !declared.has(formula.id)).map(formula => ({
      id: `formula:${formula.id}`, ref: formula.id, label: "Резултат",
    })),
  ];
}

function defaultItems(calculator: Calculator): LayoutItem[] {
  return [
    ...[...calculator.parameters, ...calculator.constants].map(({ id }) => ({ kind: "input" as const, ref: id })),
    ...calculatorOutputs(calculator).filter(result => !result.hidden).map(({ id }) => ({ kind: "result" as const, ref: id })),
  ];
}

export function arrangeCalculator(calculator: Calculator, previous = calculator.layout ?? []): LayoutItem[] {
  const defaults = defaultItems(calculator);
  const remaining = new Set(defaults.map(itemKey));
  const resultForFormula = new Map<string, string>();
  for (const result of calculator.results) {
    if (!result.hidden && !resultForFormula.has(result.ref)) resultForFormula.set(result.ref, result.id);
  }
  const items = previous.flatMap(item => {
    if (item.kind !== "input" && item.kind !== "result") return [item];
    // Editing a legacy result can give it a declared ID for the first time.
    const replacement = item.kind === "result" && item.ref.startsWith("formula:") && !remaining.has(itemKey(item))
      ? resultForFormula.get(item.ref.slice("formula:".length)) : undefined;
    const placement = replacement ? { ...item, ref: replacement } : item;
    return remaining.delete(itemKey(placement)) ? [placement] : [];
  });
  return [...items, ...defaults.filter(item => remaining.has(itemKey(item)))];
}

function itemKey(item: LayoutItem): string {
  return "ref" in item ? `${item.kind}:${item.ref}` : "";
}

export function validateLayout(value: unknown, calculator: Calculator, fail: (message: string) => never): void {
  if (!Array.isArray(value)) fail("очаква се списък");
  const references = new Set([
    ...[...calculator.parameters, ...calculator.constants].map(({ id }) => `input:${id}`),
    ...calculatorOutputs(calculator).map(({ id }) => `result:${id}`),
  ]);
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail("невалиден елемент");
    switch (item.kind) {
      case "input":
      case "result":
        if (Object.keys(item).length !== 2 || typeof item.ref !== "string" ||
          !references.delete(`${item.kind}:${item.ref}`)) fail("повторена или непозната препратка");
        break;
      case "section":
      case "subtitle":
      case "text":
        if (Object.keys(item).length !== 2 || typeof item.text !== "string" || !item.text.trim() ||
          item.text.length > (item.kind === "text" ? 4000 : 120)) fail("невалиден текст");
        break;
      case "divider":
        if (Object.keys(item).length !== 1) fail("невалиден разделител");
        break;
      case "image":
        if (Object.keys(item).length !== 3 || typeof item.alt !== "string" || item.alt.length > 200 ||
          !((typeof item.data === "string" && isImageData(item.data)) ||
            (typeof item.assetId === "string" && imageIdPattern.test(item.assetId)))) fail("невалидно изображение");
        break;
      default:
        fail("непознат вид елемент");
    }
    bytes += encoder.encode(JSON.stringify(item.kind === "image" && item.data
      ? { kind: item.kind, alt: item.alt } : item)).length + 1;
    if (bytes > layoutLimit) fail("подредбата надхвърля 512 KiB");
  }
}
