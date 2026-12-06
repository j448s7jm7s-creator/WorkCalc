import type { Calculator, CalculatorResult } from "./calculator.js";

export type LayoutItem =
  | { kind: "input" | "result"; ref: string }
  | { kind: "section" | "subtitle" | "text"; text: string }
  | { kind: "divider" }
  | { kind: "image"; data: string; alt: string };

export const layoutImageLimit = 256 * 1024;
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

export function isLayoutImage(data: string): boolean {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(data);
  if (!match) return false;
  const [, type, payload] = match;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  if (payload.length < 16 || payload.length % 4 !== 0 || payload.length / 4 * 3 - padding > layoutImageLimit) return false;
  const signature = atob(payload.slice(0, 16));
  if (type === "jpeg") return signature.startsWith("\xFF\xD8\xFF");
  if (type === "png") return signature.startsWith("\x89PNG\r\n\x1A\n");
  return signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP";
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
          typeof item.data !== "string" || !isLayoutImage(item.data)) fail("невалидно изображение или размер над 256 KiB");
        break;
      default:
        fail("непознат вид елемент");
    }
    bytes += encoder.encode(JSON.stringify(item)).length + 1;
    if (bytes > layoutLimit) fail("подредбата надхвърля 512 KiB");
  }
}
