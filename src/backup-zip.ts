import { SHA256 } from "./sha256.js";
import { backupZipLimits, updateCRC } from "./zip.js";

export type ArchivePart = { path: string; blob: Blob; sha256: string; crc32: number };

export async function digestBlob(blob: Blob, signal?: AbortSignal): Promise<{ sha256: string; crc32: number }> {
  const hash = new SHA256();
  let crc = 0xffffffff;
  const chunkSize = 1024 * 1024;
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    signal?.throwIfAborted();
    const chunk = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
    hash.update(chunk);
    crc = updateCRC(crc, chunk);
  }
  signal?.throwIfAborted();
  return { sha256: hash.digest(), crc32: (crc ^ 0xffffffff) >>> 0 };
}

export async function archivePart(path: string, blob: Blob, signal?: AbortSignal): Promise<ArchivePart> {
  return { path, blob, ...await digestBlob(blob, signal) };
}

// Classic ZIP, Stored method. The Blob pieces reference the original PDF payloads.
export function makeStoredZIP(parts: ArchivePart[]): Blob {
  if (parts.length > backupZipLimits.records) throw new Error("Архивът съдържа твърде много файлове.");
  const output: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let centralSize = 0;
  for (const { path, blob, crc32 } of parts) {
    const name = new TextEncoder().encode(path);
    const local = new Uint8Array(30 + name.length);
    const middle = new Uint8Array(46 + name.length);
    const localView = new DataView(local.buffer);
    const middleView = new DataView(middle.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x800, true);
    localView.setUint16(12, 0x21, true);
    localView.setUint32(14, crc32, true);
    localView.setUint32(18, blob.size, true);
    localView.setUint32(22, blob.size, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    middleView.setUint32(0, 0x02014b50, true);
    middleView.setUint16(4, 20, true);
    middleView.setUint16(6, 20, true);
    middleView.setUint16(8, 0x800, true);
    middleView.setUint16(14, 0x21, true);
    middleView.setUint32(16, crc32, true);
    middleView.setUint32(20, blob.size, true);
    middleView.setUint32(24, blob.size, true);
    middleView.setUint16(28, name.length, true);
    middleView.setUint32(42, offset, true);
    middle.set(name, 46);
    output.push(local, blob);
    central.push(middle);
    offset += local.length + blob.size;
    centralSize += middle.length;
    if (offset + centralSize + 22 > backupZipLimits.archive) throw new Error("Резервният архив надхвърля 2 GiB.");
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, parts.length, true);
  endView.setUint16(10, parts.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  return new Blob([...output, ...central, end], { type: "application/zip" });
}
