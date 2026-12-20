import { resultReferences } from "./calculator.js";
import { validDocumentStyle } from "./document-style.js";
import type { DocumentStyle } from "./document-style.js";
import { validateNote } from "./note-format.js";
import type { Note } from "./note-format.js";
import { imageIdPattern, isImageData, maxCalculatorPDFTotal, pdfDataSize } from "./calculator-images.js";
import type { Calculator, CalculatorResult } from "./calculator.js";
import { diagramLimits, diagramSources, validDiagram } from "./diagram-format.js";
import type { Diagram } from "./diagram-format.js";

export type ChoiceControl = "select" | "segmented";
type RowBlock =
  | { kind: "input"; ref: string; control?: ChoiceControl }
  | { kind: "result" | "formula"; ref: string }
  | { kind: "section" | "subtitle" | "text" | "resultHeading"; text: string; style?: DocumentStyle };
type LayoutBlock =
  | RowBlock
  | ({ kind: "richText" } & ({ html: string; content?: never } | { content: Note; html?: never }))
  | { kind: "table"; headers?: string[]; rows: (string | number)[][]; caption?: string }
  | ({ kind: "link" } & ({ text: string; label?: never } | { label: string; text?: never }) &
    ({ href: string; url?: never } | { url: string; href?: never }))
  | { kind: "divider" }
  | Diagram
  | ({ kind: "image"; alt: string } & ({ data: string; assetId?: never } | { assetId: string; data?: never }))
  | ({ kind: "pdf"; name: string } & ({ data: string; assetId?: never } | { assetId: string; data?: never }));
export type LayoutCondition = { ref: string; equals: number };
type LayoutLeaf = LayoutBlock & { when?: LayoutCondition };
export type LayoutCell = {
  item: RowBlock & { when?: LayoutCondition };
  width?: number; weight?: number; minWidth?: number;
  label?: "above" | "side"; control?: ChoiceControl;
};
export type LayoutRow = { kind: "row"; items: LayoutCell[]; gap?: number; when?: LayoutCondition };
export type LayoutItem = LayoutLeaf | LayoutRow;
const rowKinds = new Set(["input", "result", "formula", "section", "subtitle", "text", "resultHeading"]);
const layoutLimit = 512 * 1024;

export function layoutLeaves(items: readonly LayoutItem[]): LayoutLeaf[] {
  return items.flatMap(item => item.kind === "row" ? item.items.map(cell => cell.item) : [item]);
}

export function calculatorOutputs(calculator: Calculator): CalculatorResult[] {
  const declared = new Set(calculator.results.flatMap(resultReferences));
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

export function arrangeCalculator(calculator: Calculator, previous = calculator.layout ?? [], appendMissing = true): LayoutItem[] {
  const defaults = defaultItems(calculator);
  const remaining = new Set(defaults.map(itemKey));
  const resultForFormula = new Map<string, string>();
  for (const result of calculator.results) {
    if (!result.hidden && !resultForFormula.has(result.ref)) resultForFormula.set(result.ref, result.id);
  }
  const formulas = new Set(calculator.formulas.map(({ id }) => id));
  function place<T extends LayoutLeaf>(item: T): T | undefined {
    if (item.kind === "formula") return formulas.has(item.ref) ? item : undefined;
    if (item.kind !== "input" && item.kind !== "result") return item;
    // Editing a legacy result can give it a declared ID for the first time.
    const replacement = item.kind === "result" && item.ref.startsWith("formula:") && !remaining.has(itemKey(item))
      ? resultForFormula.get(item.ref.slice("formula:".length)) : undefined;
    const placement = replacement ? { ...item, ref: replacement } : item;
    return remaining.delete(itemKey(placement)) ? placement : undefined;
  }
  const items = previous.flatMap((item): LayoutItem[] => {
    if (item.kind !== "row") {
      const placed = place(item);
      return placed ? [placed] : [];
    }
    const cells = item.items.flatMap(cell => {
      const child = place(cell.item);
      return child ? [{ ...cell, item: child }] : [];
    });
    return cells.length ? [{ ...item, items: cells }] : [];
  });
  // An explicit formula already displays the otherwise implicit result.
  for (const item of layoutLeaves(items)) if (item.kind === "formula") remaining.delete(`result:formula:${item.ref}`);
  return appendMissing ? [...items, ...defaults.filter(item => remaining.has(itemKey(item)))] : items;
}

function itemKey(item: LayoutItem): string {
  return "ref" in item ? `${item.kind}:${item.ref}` : "";
}

export function safeLayoutLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || !/^https?:\/\//iu.test(value) ||
    /[\s\u0000-\u001f\u007f\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch { return false; }
}

function layoutText(value: unknown, limit: number, allowEmpty = false): value is string {
  return typeof value === "string" && (allowEmpty || !!value.trim()) && [...value].length <= limit;
}

export function validateLayout(value: unknown, calculator: Calculator, fail: (message: string) => never): LayoutItem[] {
  if (!Array.isArray(value)) fail("очаква се списък");
  const references = new Set([
    ...[...calculator.parameters, ...calculator.constants].map(({ id }) => `input:${id}`),
    ...calculatorOutputs(calculator).map(({ id }) => `result:${id}`),
    ...calculator.formulas.map(({ id }) => `formula:${id}`),
  ]);
  const conditionInputs = new Map(calculator.parameters.map(parameter => [parameter.id, parameter]));
  const assetKinds = new Map<string, string>();
  const graphicsSources = diagramSources(calculator);
  let diagrams = 0;
  let layout: (LayoutItem | undefined)[] | undefined;
  const diagramNotices = new Map<number, LayoutItem>();
  let pdfBytes = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  function plainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }
  function number(value: unknown, min: number, max: number): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
  }
  function validControl(value: unknown, item: Record<string, unknown>): boolean {
    return (value === "select" || value === "segmented") && item.kind === "input" &&
      typeof item.ref === "string" && !!conditionInputs.get(item.ref)?.choices;
  }
  function validateItem(raw: Record<string, unknown>, position: string): void {
    const { when, ...item } = raw;
    if (Object.hasOwn(raw, "when")) {
      if (!plainObject(when) || typeof when.ref !== "string" || typeof when.equals !== "number") {
        fail("невалидно условие за показване");
      }
      const field = conditionInputs.get(when.ref);
      if (!field || Object.keys(when).length !== 2 || !Number.isFinite(when.equals) ||
        (field.choices && !field.choices.includes(when.equals))) fail("невалидно условие за показване");
    }
    if ((item.kind === "pdf" || item.kind === "image") && typeof item.assetId === "string") {
      const previous = assetKinds.get(item.assetId);
      if (previous && previous !== item.kind) fail("файлът е използван с несъвместими видове");
      assetKinds.set(item.assetId, item.kind);
    }
    switch (item.kind) {
      case "row": {
        if (Object.keys(item).some(key => !["kind", "items", "gap"].includes(key)) ||
          (Object.hasOwn(item, "gap") && !number(item.gap, 0, 48)) ||
          !Array.isArray(item.items) || !item.items.length || item.items.length > 40) {
          fail(`невалиден хоризонтален ред на позиция ${position}`);
        }
        for (const [index, cell] of item.items.entries()) {
          if (!plainObject(cell) || Object.keys(cell).some(key => !["item", "width", "weight", "minWidth", "label", "control"].includes(key)) ||
            !plainObject(cell.item) || typeof cell.item.kind !== "string" || !rowKinds.has(cell.item.kind) ||
            (Object.hasOwn(cell, "width") && (!number(cell.width, 44, 768) || Object.hasOwn(cell, "weight") || Object.hasOwn(cell, "minWidth"))) ||
            (Object.hasOwn(cell, "weight") && !number(cell.weight, .25, 12)) ||
            (Object.hasOwn(cell, "minWidth") && !number(cell.minWidth, 44, 768)) ||
            (Object.hasOwn(cell, "label") && (cell.item.kind !== "input" || (cell.label !== "above" && cell.label !== "side"))) ||
            (Object.hasOwn(cell, "control") && !validControl(cell.control, cell.item))) {
            fail(`невалидна клетка ${position}.${index + 1}`);
          }
          validateItem(cell.item, `${position}.${index + 1}`);
        }
        break;
      }
      case "input":
        if (Object.hasOwn(item, "control") && !validControl(item.control, item)) {
          fail(`невалиден вид селектор на позиция ${position}`);
        }
        if (Object.keys(item).some(key => !["kind", "ref", "control"].includes(key)) ||
          typeof item.ref !== "string" || !references.delete(`input:${item.ref}`)) {
          fail("повторена или непозната препратка");
        }
        break;
      case "result":
      case "formula":
        if (Object.keys(item).length !== 2 || typeof item.ref !== "string" ||
          !references.delete(`${item.kind}:${item.ref}`)) fail("повторена или непозната препратка");
        break;
      case "section":
      case "subtitle":
      case "text":
      case "resultHeading":
        if (Object.keys(item).some(key => !["kind", "text", "style"].includes(key)) ||
          !layoutText(item.text, item.kind === "text" ? 4000 : 120) ||
          (Object.hasOwn(item, "style") && !validDocumentStyle(item.style))) fail("невалиден текст или стил");
        break;
      case "richText":
        if (Object.keys(item).length !== 2) fail("невалиден форматиран текст");
        if (Object.hasOwn(item, "content")) {
          try { validateNote(item.content); }
          catch { fail("невалидна структурирана бележка"); }
        } else if (!layoutText(item.html, 32000)) fail("невалиден форматиран текст");
        break;
      case "link":
        if (Object.keys(item).length !== 3 || !layoutText(item.text ?? item.label, 120) ||
          !safeLayoutLink(item.href ?? item.url)) fail("невалидна връзка");
        break;
      case "table": {
        const { headers, rows, caption } = item;
        if (Object.keys(item).some(key => !["kind", "headers", "rows", "caption"].includes(key)) ||
          (caption !== undefined && !layoutText(caption, 120)) ||
          (headers !== undefined && (!Array.isArray(headers) || !headers.length || headers.length > 32 ||
            headers.some(value => !layoutText(value, 120, true)))) ||
          !Array.isArray(rows) || !rows.length || rows.length > 200) fail("невалидна таблица");
        const columns = headers?.length ?? (Array.isArray(rows[0]) ? rows[0].length : 0);
        if (!columns || columns > 32 || rows.some(row => !Array.isArray(row) || row.length !== columns ||
          row.some(cell => !layoutText(cell, 4000, true) && !Number.isFinite(cell)))) fail("невалидни клетки в таблицата");
        break;
      }
      case "divider":
        if (Object.keys(item).length !== 1) fail("невалиден разделител");
        break;
      case "image":
        if (Object.keys(item).length !== 3 || typeof item.alt !== "string" || item.alt.length > 200 ||
          !((typeof item.data === "string" && isImageData(item.data)) ||
            (typeof item.assetId === "string" && imageIdPattern.test(item.assetId)))) fail("невалидно изображение");
        break;
      case "pdf": {
        const size = typeof item.data === "string" ? pdfDataSize(item.data) : 0;
        if (Object.keys(item).length !== 3 || !layoutText(item.name, 200) ||
          /[\u0000-\u001f\u007f/\\]/u.test(item.name) || !/\.pdf$/iu.test(item.name) ||
          !(size || (typeof item.assetId === "string" && imageIdPattern.test(item.assetId)))) fail("невалиден PDF файл");
        pdfBytes += size;
        if (pdfBytes > maxCalculatorPDFTotal) fail("вградените PDF файлове надхвърлят общо 128 MiB");
        break;
      }
      default:
        fail(`непознат вид елемент на позиция ${position}: ${String(item.kind).slice(0, 60)}`);
    }
  }
  for (const [index, raw] of value.entries()) {
    if (!plainObject(raw)) fail("невалиден елемент");
    if (raw.kind === "diagram") {
      if (++diagrams > diagramLimits.diagrams || !validDiagram(raw, graphicsSources)) {
        const cleaned = layout ??= value.slice();
        cleaned[index] = undefined;
        if (diagrams <= diagramLimits.diagrams + 1) diagramNotices.set(index, {
          kind: "text", text: `Чертежът на позиция ${index + 1} е пропуснат поради невалидни данни или надхвърлен лимит.`,
        });
      }
      continue;
    }
    validateItem(raw, String(index + 1));
    const sizeMetadata = { ...raw };
    if (raw.kind === "image" || raw.kind === "pdf") delete sizeMetadata.data;
    bytes += encoder.encode(JSON.stringify(sizeMetadata)).length + 1;
    if (bytes > layoutLimit) fail("подредбата надхвърля 512 KiB");
  }
  if (!layout) return value;
  for (const [index, notice] of diagramNotices) {
    const size = encoder.encode(JSON.stringify(notice)).length + 1;
    if (bytes + size <= layoutLimit) {
      layout[index] = notice;
      bytes += size;
    }
  }
  return layout.filter(item => item !== undefined);
}
