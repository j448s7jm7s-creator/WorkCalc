import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { makePDF } from "./pdf-fixture.mjs";

const require = createRequire(import.meta.url);
const canvasKit = process.env.SHOPDRAW_TEST_CANVAS ? require(process.env.SHOPDRAW_TEST_CANVAS) : null;
for (const name of ["DOMMatrix", "ImageData", "Path2D"]) globalThis[name] = canvasKit?.[name] ?? class {};
const { loadPDF } = await import("../dist/pdf.js");

for (const [count, padding] of [[1, 0], [4, 0], [420, 8_000_000]]) {
  test(`PDF.js reads ${count} pages with locally supplied byte ranges`, async () => {
    const source = makePDF(count, padding);
    let bytesRead = 0;
    class TrackingBlob extends Blob {
      slice(begin, end) {
        const part = super.slice(begin, end);
        bytesRead += part.size;
        return part;
      }
    }
    const original = new TrackingBlob([source]);
    const task = loadPDF(original);
    try {
      const pdf = await task.promise;
      assert.equal(pdf.numPages, count);
      assert.equal(pdf.loadingParams.disableAutoFetch, true);
      const page = await pdf.getPage(count);
      const viewport = page.getViewport({ scale: 1 });
      assert.equal(viewport.width, 200);
      assert.equal(viewport.height, count % 2 === 0 ? 300 : 280);
      if (canvasKit) {
        const canvas = canvasKit.createCanvas(viewport.width, viewport.height);
        const context = canvas.getContext("2d");
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        assert.ok(context.getImageData(100, viewport.height - 140, 1, 1).data[0] < 128);
      }
      if (padding) assert.ok(bytesRead < original.size / 2, `read ${bytesRead} of ${original.size} bytes`);
      assert.deepEqual(Buffer.from(await original.arrayBuffer()), source);
    } finally {
      await task.destroy();
    }
  });
}

test("a truncated PDF reports an error", async () => {
  const task = loadPDF(new Blob(["%PDF-1.7\ntruncated"]));
  try {
    await assert.rejects(task.promise, { name: "InvalidPDFException" });
  } finally {
    await task.destroy();
  }
});
