import { commitZip } from "./storage.js";
import { extractZipFile, inspectZip } from "./zip.js";
import type { ZipPlan } from "./zip.js";

export type ZipSummary = { folders: number; documents: number; size: number; skipped: number };
export type ZipMessage =
  | { type: "preview"; summary: ZipSummary }
  | { type: "progress"; done: number; total: number; bytes: number; size: number }
  | { type: "complete"; imported: number; skipped: number; foldersCreated: number }
  | { type: "error"; message: string }
  | { type: "cancelled" };

export const inspectPDFZip = (archive: Blob) => inspectZip(archive, path => /\.pdf$/iu.test(path[path.length - 1]));

export async function importZip(
  database: IDBDatabase,
  archive: Blob,
  plan: ZipPlan,
  target: string | null,
  signal: AbortSignal,
  onProgress: (done: number, total: number, bytes: number, size: number) => void,
): Promise<{ imported: number; skipped: number; foldersCreated: number }> {
  const documents: { path: string[]; blob: Blob }[] = [];
  let skipped = plan.skipped;
  let processedBytes = 0;
  let nextUpdate = 0;
  const total = plan.files.length;
  onProgress(0, total, 0, plan.size);
  for (const [index, file] of plan.files.entries()) {
    const blob = await extractZipFile(archive, file, signal, bytes => {
      if (performance.now() < nextUpdate) return;
      nextUpdate = performance.now() + 100;
      onProgress(index, total, processedBytes + bytes, plan.size);
    });
    if (await blob.slice(0, 5).text() === "%PDF-") {
      documents.push({ path: file.path, blob: blob.slice(0, blob.size, "application/pdf") });
    } else {
      skipped++;
    }
    processedBytes += file.size;
    if (index + 1 === total) onProgress(total, total, processedBytes, plan.size);
  }
  signal.throwIfAborted();
  const result = await commitZip(database, target, plan.folders, documents, signal);
  return { ...result, skipped: skipped + result.skipped };
}
