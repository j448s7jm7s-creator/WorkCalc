export const htmlCalculatorStore = "htmlCalculators";
export const maxHTMLBytes = 2 * 1024 * 1024;
export type HTMLValues = Record<string, string | number | boolean | null>;
export type HTMLCalculator = { source: string; values: HTMLValues };
export class HTMLCalculatorError extends Error {}

export function validateHTMLSource(source: unknown): string {
  if (typeof source !== "string" || !source.trim() || source.includes("\0") ||
      source.length > maxHTMLBytes || new TextEncoder().encode(source).length > maxHTMLBytes) {
    throw new HTMLCalculatorError("Изберете непразен UTF-8 HTML файл до 2 MiB.");
  }
  return source;
}

export async function readHTMLSource(file: Blob): Promise<string> {
  if (!file.size || file.size > maxHTMLBytes) {
    throw new HTMLCalculatorError("Изберете непразен UTF-8 HTML файл до 2 MiB.");
  }
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
  catch { throw new HTMLCalculatorError("HTML файлът трябва да е валиден UTF-8."); }
  return validateHTMLSource(source);
}

export function validateHTMLValues(raw: unknown): HTMLValues {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new HTMLCalculatorError("Очаква се обект с входни стойности.");
  }
  const keys = Object.keys(raw);
  if (keys.length > 64) throw new HTMLCalculatorError("Разрешени са до 64 входни стойности.");
  const values = raw as HTMLValues;
  for (const key of keys) {
    const value = values[key];
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/u.test(key) || key === "constructor" || key === "prototype" ||
        !(value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ||
          (typeof value === "string" && value.length <= 256))) {
      throw new HTMLCalculatorError("Невалиден ключ или стойност.");
    }
  }
  if (new TextEncoder().encode(JSON.stringify(values)).length > 8192) {
    throw new HTMLCalculatorError("Стойностите надхвърлят 8 KiB.");
  }
  return values;
}

export function externalHTMLLink(raw: unknown): URL | undefined {
  if (typeof raw !== "string" || raw.length > 4096 || !/^https?:\/\//iu.test(raw.trim())) return;
  try {
    const url = new URL(raw);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url;
  } catch { /* An incomplete or malformed address is not actionable. */ }
}
