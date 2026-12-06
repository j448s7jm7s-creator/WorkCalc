export class ZipError extends Error {}

const MiB = 1024 * 1024;
const MAX_ARCHIVE = 512 * MiB;
const MAX_ENTRY = 48 * MiB;
const MAX_OUTPUT = 128 * MiB;
const MAX_RECORDS = 5000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const cp437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
export function updateCRC(crc: number, bytes: Uint8Array): number {
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return crc;
}

function damaged(): never {
  throw new ZipError("ZIP архивът е повреден или непълен.");
}

export type ZipFile = {
  path: string[];
  nameBytes: Uint8Array;
  flags: number;
  method: number;
  size: number;
  compressed: number;
  crc: number;
  offset: number;
  end: number;
};
export type ZipPlan = {
  folders: string[][];
  files: ZipFile[];
  skipped: number;
  size: number;
};

async function read(blob: Blob, start: number, end: number): Promise<DataView> {
  if (start < 0 || end > blob.size || end < start) damaged();
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

function decodeName(bytes: Uint8Array, extra: DataView, flags: number): string {
  let unicode: string | undefined;
  for (let offset = 0; offset < extra.byteLength;) {
    if (offset + 4 > extra.byteLength) damaged();
    const id = extra.getUint16(offset, true);
    const length = extra.getUint16(offset + 2, true);
    offset += 4;
    if (offset + length > extra.byteLength) damaged();
    if (id === 0x7075 && length >= 5 && extra.getUint8(offset) === 1 &&
      extra.getUint32(offset + 1, true) === ((updateCRC(0xffffffff, bytes) ^ 0xffffffff) >>> 0)) {
      unicode = utf8.decode(new Uint8Array(extra.buffer, extra.byteOffset + offset + 5, length - 5));
    }
    offset += length;
  }
  if (flags & 0x800) return utf8.decode(bytes);
  if (unicode !== undefined) return unicode;
  try {
    return utf8.decode(bytes);
  } catch {
    return Array.from(bytes, byte => byte < 128 ? String.fromCharCode(byte) : cp437[byte - 128]).join("");
  }
}

function safePath(name: string): string[] {
  const path = name.replace(/\/$/u, "").split("/");
  if (/^[A-Za-z]:|[\\\u0000-\u001f]/u.test(name) || path.length > 128 ||
    path.some(part => !part.trim() || part.trim() === "." || part.trim() === ".." || part.length > 255)) {
    throw new ZipError("ZIP архивът съдържа невалиден или небезопасен път.");
  }
  return path;
}

type ZipLimits = { archive: number; entry: number; total: number; records: number; storedOnly?: boolean };
export const backupZipLimits: ZipLimits = { archive: 2 * 1024 * MiB, entry: 2 * 1024 * MiB, total: 2 * 1024 * MiB, records: 30_000, storedOnly: true };
const importLimits: ZipLimits = { archive: MAX_ARCHIVE, entry: MAX_ENTRY, total: MAX_OUTPUT, records: MAX_RECORDS };
export async function inspectZip(
  blob: Blob, include: (path: readonly string[]) => boolean, limits: ZipLimits = importLimits,
): Promise<ZipPlan> {
  if (blob.size > limits.archive) throw new ZipError(`ZIP архивът е по-голям от ${limits.archive / MiB} MiB.`);
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await read(blob, tailStart, blob.size);
  let eocd = tail.byteLength - 22;
  for (; eocd >= 0; eocd--) {
    if (tail.getUint32(eocd, true) === 0x06054b50 &&
      eocd + 22 + tail.getUint16(eocd + 20, true) === tail.byteLength) break;
  }
  if (eocd < 0) damaged();
  const count = tail.getUint16(eocd + 10, true);
  const length = tail.getUint32(eocd + 12, true);
  const start = tail.getUint32(eocd + 16, true);
  if (tail.getUint32(eocd + 4, true) || tail.getUint16(eocd + 8, true) !== count ||
    count === 0xffff || length === 0xffffffff || start === 0xffffffff) {
    throw new ZipError("ZIP64 и архиви в няколко части не се поддържат.");
  }
  if (count > limits.records || length > 8 * MiB) throw new ZipError("ZIP архивът съдържа твърде много записи.");
  if (start + length !== tailStart + eocd) damaged();
  const directory = await read(blob, start, start + length);
  const records: { offset: number; file?: ZipFile }[] = [];
  const folders = new Map<string, string[]>();
  const files: ZipFile[] = [];
  let size = 0;
  let skipped = 0;
  let position = 0;
  for (let index = 0; index < count; index++) {
    if (position + 46 > length || directory.getUint32(position, true) !== 0x02014b50) damaged();
    const field = (offset: number) => directory.getUint16(position + offset, true);
    const large = (offset: number) => directory.getUint32(position + offset, true);
    const flags = field(8);
    if (flags & 0x2041) throw new ZipError("ZIP архивът е защитен с парола.");
    const method = field(10);
    const crc = large(16);
    const compressed = large(20);
    const unpacked = large(24);
    const nameLength = field(28);
    const extraLength = field(30);
    const offset = large(42);
    const next = position + 46 + nameLength + extraLength + field(32);
    if (next > length || !nameLength || offset >= start || field(34)) damaged();
    if ([compressed, unpacked, offset].includes(0xffffffff)) throw new ZipError("ZIP64 не се поддържа.");
    const nameBytes = new Uint8Array(directory.buffer, position + 46, nameLength);
    const extra = new DataView(directory.buffer, position + 46 + nameLength, extraLength);
    let name: string;
    try {
      name = decodeName(nameBytes, extra, flags);
    } catch (error) {
      if (error instanceof ZipError) throw error;
      throw new ZipError("ZIP архивът съдържа нечетливо име.");
    }
    const path = safePath(name);
    const attributes = large(38);
    const fileType = attributes >>> 28;
    const host = field(4) >>> 8;
    const isDirectory = name.endsWith("/") || (attributes & 16) !== 0 || ((host === 3 || host === 19) && fileType === 4);
    const isSpecial = (host === 3 || host === 19) && fileType !== 0 && fileType !== 4 && fileType !== 8;
    const system = path.some(part => /^(__MACOSX|\.DS_Store|\._.*)$/iu.test(part));
    const record: { offset: number; file?: ZipFile } = { offset };
    records.push(record);
    position = next;
    if (system || isSpecial) {
      if (!isDirectory) skipped++;
      continue;
    }
    for (let depth = 1; depth <= path.length - Number(!isDirectory); depth++) {
      const parent = path.slice(0, depth);
      folders.set(parent.join("/"), parent);
      if (folders.size > limits.records) throw new ZipError("ZIP архивът съдържа твърде много папки.");
    }
    if (isDirectory) continue;
    if (!include(path)) {
      skipped++;
      continue;
    }
    if (method !== 0 && (limits.storedOnly || method !== 8)) throw new ZipError("ZIP архивът използва неподдържан метод на компресия.");
    size += unpacked;
    if (unpacked > limits.entry || size > limits.total || unpacked > Math.max(MiB, compressed * 200)) {
      throw new ZipError("Разархивираният обем надхвърля безопасния лимит.");
    }
    const file = { path, nameBytes, flags, method, size: unpacked, compressed, crc, offset, end: 0 };
    record.file = file;
    files.push(file);
  }
  if (position !== length) damaged();
  records.sort((a, b) => a.offset - b.offset);
  for (let index = 0; index < records.length; index++) {
    const { offset, file } = records[index];
    const end = records[index + 1]?.offset ?? start;
    if (offset + 30 > end) damaged();
    if (file) file.end = end;
  }
  return { folders: [...folders.values()], files, skipped, size };
}

export async function extractZipFile(
  blob: Blob,
  file: ZipFile,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
): Promise<Blob> {
  signal?.throwIfAborted();
  const header = await read(blob, file.offset, file.offset + 30);
  const field = (offset: number) => header.getUint16(offset, true);
  if (header.getUint32(0, true) !== 0x04034b50 || field(6) !== file.flags || field(8) !== file.method ||
    field(26) !== file.nameBytes.length) damaged();
  const start = file.offset + 30 + field(26) + field(28);
  if (start + file.compressed > file.end) damaged();
  if (!(file.flags & 8) && (header.getUint32(14, true) !== file.crc ||
    header.getUint32(18, true) !== file.compressed || header.getUint32(22, true) !== file.size)) damaged();
  if (file.flags & 8) {
    const descriptorStart = start + file.compressed;
    if (descriptorStart + 12 > file.end) damaged();
    const descriptor = await read(blob, descriptorStart, Math.min(file.end, descriptorStart + 16));
    const matches = (offset: number) => descriptor.byteLength >= offset + 12 &&
      descriptor.getUint32(offset, true) === file.crc &&
      descriptor.getUint32(offset + 4, true) === file.compressed &&
      descriptor.getUint32(offset + 8, true) === file.size;
    if (!matches(0) && !(descriptor.getUint32(0, true) === 0x08074b50 && matches(4))) damaged();
  }
  const name = await read(blob, file.offset + 30, file.offset + 30 + field(26));
  if (file.nameBytes.some((byte, index) => byte !== name.getUint8(index))) damaged();
  const input = blob.slice(start, start + file.compressed);
  let stream = input.stream();
  if (file.method === 8) {
    try {
      stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
    } catch {
      throw new ZipError("Този браузър не поддържа разархивиране на DEFLATE.");
    }
  }
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  const chunks: BlobPart[] = [];
  let size = 0;
  let crc = 0xffffffff;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > file.size) damaged();
      crc = updateCRC(crc, value);
      if (file.method === 8) chunks.push(value);
      onBytes?.(size);
    }
    signal?.throwIfAborted();
    if (size !== file.size || ((crc ^ 0xffffffff) >>> 0) !== file.crc) damaged();
    return file.method === 0 ? input : new Blob(chunks);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ZipError) throw error;
    damaged();
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}
