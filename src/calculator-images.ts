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

function decodeImage(data: string): Blob {
  const prefix = dataPrefix.exec(data)!;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = prefix[0].length; offset < data.length; offset += 64 * 1024) {
    parts.push(Uint8Array.from(atob(data.slice(offset, offset + 64 * 1024)), byte => byte.charCodeAt(0)));
  }
  return new Blob(parts, { type: prefix[1] });
}

export function imageReferences(definition: Calculator): Set<string> {
  return new Set(definition.layout?.flatMap(item =>
    item.kind === "image" && item.assetId ? [item.assetId] : []));
}

export function detachCalculatorImages(definition: Calculator, put: (id: string, image: Blob) => void): Calculator {
  if (!definition.layout?.some(item => item.kind === "image" && item.data)) return definition;
  return { ...definition, layout: definition.layout.map(item => {
    if (item.kind !== "image" || !item.data) return item;
    const assetId = crypto.randomUUID();
    put(assetId, decodeImage(item.data));
    return { kind: "image", assetId, alt: item.alt };
  }) };
}

export async function inlineCalculatorImages(
  definition: Calculator, images: ReadonlyMap<string, Blob>,
): Promise<Calculator> {
  if (!definition.layout) return definition;
  const layout: NonNullable<Calculator["layout"]> = [];
  for (const item of definition.layout) {
    if (item.kind !== "image" || !item.assetId) {
      layout.push(item);
      continue;
    }
    const blob = images.get(item.assetId);
    if (!blob) throw new Error("Липсва изображение на калкулатора.");
    const data = await blobDataURL(blob);
    layout.push({ kind: "image", data, alt: item.alt });
  }
  return { ...definition, layout };
}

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
