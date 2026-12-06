// The pinned PDF.js distribution is served directly with the static app.
// @ts-expect-error The vendored browser bundle has no adjacent TypeScript declaration.
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from "./pdfjs/pdf.min.mjs";

const resources = new URL("./pdfjs/", import.meta.url);
GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", resources).href;

export function loadPDF(blob: Blob) {
  let aborted = false;
  const range = new PDFDataRangeTransport(blob.size, null, true);
  range.abort = () => { aborted = true; };
  range.requestDataRange = (begin: number, end: number) => {
    void blob.slice(begin, end).arrayBuffer().then(buffer => {
      if (!aborted) range.onDataRange(begin, new Uint8Array(buffer));
    }).catch(() => { if (!aborted) void task.destroy(); });
  };
  const task = getDocument({
    range,
    disableStream: true,
    disableAutoFetch: true,
    isEvalSupported: false,
    cMapUrl: new URL("cmaps/", resources).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/", resources).href,
    wasmUrl: new URL("wasm/", resources).href,
    iccUrl: new URL("iccs/", resources).href,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
  });
  return task;
}

export async function makeThumbnail(blob: Blob): Promise<Blob | null> {
  const task = loadPDF(blob);
  const canvas = document.createElement("canvas");
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 128 / Math.max(size.width, size.height) });
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvas, viewport }).promise;
    return await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
    await task.destroy();
  }
}
