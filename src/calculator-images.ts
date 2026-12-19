import type { Calculator } from "./calculator.js";

export const imageIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const calculatorImageStore = "calculatorImages";
export function calculatorImageKey(calculatorId: string, assetId: string): string {
  return `${calculatorId}:${assetId}`;
}

export function rasterType(header: string): string | undefined {
  if (header.startsWith("\xFF\xD8\xFF")) return "image/jpeg";
  if (header.startsWith("\x89PNG\r\n\x1A\n")) return "image/png";
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
}

export async function rasterBlob(blob: Blob): Promise<Blob | undefined> {
  if (blob.size < 12) return undefined;
  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const type = rasterType(String.fromCharCode(...header));
  return type ? blob.slice(0, blob.size, type) : undefined;
}

const dataPrefix = /^data:(image\/(?:png|jpeg|webp));base64,/u;
export function isImageData(data: string): boolean {
  const match = dataPrefix.exec(data);
  if (!match) return false;
  const payload = data.slice(match[0].length);
  return payload.length >= 16 && payload.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/u.test(payload) && rasterType(atob(payload.slice(0, 16))) === match[1];
}

const pdfPrefix = "data:application/pdf;base64,";
export const maxCalculatorPDFBytes = 48 * 1024 * 1024;
export const maxCalculatorPDFTotal = 128 * 1024 * 1024;

export function pdfDataSize(data: string): number {
  if (!data.startsWith(pdfPrefix)) return 0;
  const length = data.length - pdfPrefix.length;
  if (length < 8 || length % 4) return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const size = length / 4 * 3 - padding;
  if (size > maxCalculatorPDFBytes) return 0;
  const payload = data.slice(pdfPrefix.length);
  if (/[^A-Za-z0-9+/]/u.test(payload.slice(0, length - padding))) return 0;
  return atob(payload.slice(0, 8)).startsWith("%PDF-") ? size : 0;
}

export type CalculatorAssetKind = "image" | "pdf";

export async function calculatorAssetBlob(kind: CalculatorAssetKind, blob: Blob): Promise<Blob | undefined> {
  if (kind === "image") return rasterBlob(blob);
  if (blob.size > maxCalculatorPDFBytes || await blob.slice(0, 5).text() !== "%PDF-") return undefined;
  return blob.slice(0, blob.size, "application/pdf");
}

// Keep PDF attachments as byte buffers in IndexedDB. Older image records are Blobs.
export function storedCalculatorAsset(blob: Blob): Blob | Promise<ArrayBuffer> {
  return blob.type === "application/pdf" ? blob.arrayBuffer() : blob;
}

export function readStoredCalculatorAsset(value: unknown): Blob | undefined {
  if (value instanceof Blob) return value;
  if (value instanceof ArrayBuffer) return new Blob([value], { type: "application/pdf" });
}

export function decodeCalculatorAsset(data: string): Blob {
  const match = dataPrefix.exec(data);
  const type = match?.[1] ?? "application/pdf";
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = match?.[0].length ?? pdfPrefix.length; offset < data.length; offset += 64 * 1024) {
    parts.push(Uint8Array.from(atob(data.slice(offset, offset + 64 * 1024)), byte => byte.charCodeAt(0)));
  }
  return new Blob(parts, { type });
}

export function assetReferences(definition: Calculator): Map<string, CalculatorAssetKind> {
  return new Map(definition.layout?.flatMap(item =>
    (item.kind === "image" || item.kind === "pdf") && item.assetId ? [[item.assetId, item.kind] as const] : []));
}

export function detachCalculatorAssets(definition: Calculator, put: (id: string, asset: Blob) => void): Calculator {
  if (!definition.layout?.some(item => (item.kind === "image" || item.kind === "pdf") && item.data)) return definition;
  return { ...definition, layout: definition.layout.map(item => {
    if ((item.kind !== "image" && item.kind !== "pdf") || !item.data) return item;
    const assetId = crypto.randomUUID();
    put(assetId, decodeCalculatorAsset(item.data));
    const { data: _data, ...metadata } = item;
    return { ...metadata, assetId };
  }) };
}

export async function inlineCalculatorAssets(
  definition: Calculator, assets: ReadonlyMap<string, Blob>,
): Promise<Calculator> {
  if (!definition.layout) return definition;
  const layout: NonNullable<Calculator["layout"]> = [];
  for (const item of definition.layout) {
    if ((item.kind !== "image" && item.kind !== "pdf") || !item.assetId) {
      layout.push(item);
      continue;
    }
    const blob = assets.get(item.assetId);
    if (!blob) throw new Error("Липсва файл на калкулатора.");
    const { assetId: _assetId, ...metadata } = item;
    layout.push({ ...metadata, data: await blobDataURL(blob) });
  }
  return { ...definition, layout };
}

// Earlier integrations import this name directly.
export const inlineCalculatorImages = inlineCalculatorAssets;

async function blobDataURL(blob: Blob): Promise<string> {
  const chunks = [`data:${blob.type};base64,`];
  // Each chunk except the last ends on a base64 group boundary.
  const size = 48 * 1024;
  for (let offset = 0; offset < blob.size; offset += size) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + size).arrayBuffer());
    chunks.push(btoa(String.fromCharCode(...bytes)));
  }
  return chunks.join("");
}
