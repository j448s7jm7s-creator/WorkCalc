import { maxHTMLBytes, readHTMLSource, validateHTMLSource, validateHTMLValues } from "./html-calculator-format.js";
import type { HTMLCalculator, HTMLValues } from "./html-calculator-format.js";
import { splitPresentation, tagKey, validTag } from "./library-tags.js";
import type { LibraryTags } from "./library-tags.js";
import { calculatorImageKey, detachCalculatorAssets, imageIdPattern, assetReferences, calculatorAssetBlob, maxCalculatorPDFBytes, maxCalculatorPDFTotal } from "./calculator-images.js";
import { validateCalculator } from "./calculator.js";
import { validateNote, noteText } from "./note-format.js";
import type { Note } from "./note-format.js";
import type { DocumentLink, Entry, PDFPosition, SavedCalculator } from "./storage.js";
import type { LibrarySnapshot } from "./backup-storage.js";
import { archivePart, digestBlob, makeStoredZIP } from "./backup-zip.js";
import { backupZipLimits, extractZipFile, inspectZip } from "./zip.js";
import type { ZipFile } from "./zip.js";

const manifestPath = "library.json";
const checksumPath = "library.sha256";
const manifestLimit = 16 * 1024 * 1024;
const format = "shopdraw-backup";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const checksum = /^[a-f0-9]{64}$/u;
type PdfIndex = { id: string; size: number; sha256: string };
type HTMLIndex = PdfIndex & { values: HTMLValues };
type Manifest = {
  format: typeof format;
  version: 1 | 2 | 3 | 4 | 5;
  createdAt: string;
  entries: Entry[];
  pdfs: PdfIndex[];
  images?: PdfIndex[];
  attachments?: PdfIndex[];
  html?: HTMLIndex[];
  calculators: SavedCalculator[];
  notes: { id: string; content: Note }[];
  links: DocumentLink[];
  tags?: LibraryTags;
};
export type BackupSummary = { date: string; size: number; folders: number; pdfs: number; calculators: number; notes: number; html?: number };

export class BackupError extends Error {}

function invalid(detail: string): never { throw new BackupError(detail); }
function fields(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  const shape = value as Record<string, unknown>;
  if (!shape || typeof shape !== "object" || Array.isArray(shape) ||
    required.some(key => !Object.hasOwn(shape, key)) ||
    Object.keys(shape).some(key => !required.includes(key) && !optional.includes(key))) {
    invalid("Невалидна структура на резервното копие.");
  }
  return shape;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 60_000) invalid("Невалиден списък в резервното копие.");
  return value;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) invalid("Невалиден идентификатор в резервното копие.");
  return value;
}
function finite(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }
function pageNumber(value: unknown): boolean { return finite(value) && Number.isSafeInteger(value) && value >= 1; }
function pathFor(id: string): string { return `pdf/${id}.pdf`; }
function htmlPath(id: string): string { return `html/${id}.html`; }

function assetPath(key: string, kind: "image" | "pdf"): string {
  const [calculator, asset, extra] = key.split(":");
  if (!uuid.test(calculator) || !imageIdPattern.test(asset ?? "") || extra !== undefined) invalid("Невалиден идентификатор на изображение.");
  return kind === "image" ? `image/${calculator}/${asset}.bin` : `attachment/${calculator}/${asset}.pdf`;
}

function validateManifest(value: unknown): Manifest {
  const record = fields(value, ["format", "version", "createdAt", "entries", "pdfs", "calculators", "notes", "links"], ["images", "tags", "attachments", "html"]);
  if (record.format !== format || ![1, 2, 3, 4, 5].includes(record.version as number) ||
    (Number(record.version) < 3 && (Object.hasOwn(record, "images") !== (record.version === 2) || Object.hasOwn(record, "tags"))) ||
    (Number(record.version) < 4 && Object.hasOwn(record, "attachments")) ||
    (Object.hasOwn(record, "html") !== (record.version === 5))) invalid("Версията или форматът на резервното копие не се поддържа.");
  if (typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
    new Date(record.createdAt).toISOString() !== record.createdAt) invalid("Невалидна дата на резервното копие.");

  const entries = new Map<string, Entry>();
  const siblings = new Map<string | null, Set<string>>();
  for (const raw of list(record.entries)) {
    const row = fields(raw, ["id", "kind", "parentId", "name"], ["lastPage", "pdfPosition"]);
    const key = id(row.id);
    if (entries.has(key) || !["folder", "pdf", "calculator", "note", ...(record.version === 5 ? ["html"] : [])].includes(String(row.kind)) ||
      typeof row.kind !== "string" || typeof row.name !== "string" || !row.name.trim() || row.name.length > 65_535) {
      invalid("Невалиден или дублиран запис в библиотеката.");
    }
    const parentId = row.parentId === null ? null : id(row.parentId);
    const nameKey = row.name.normalize("NFC").toLocaleLowerCase("bg");
    let names = siblings.get(parentId);
    if (!names) siblings.set(parentId, names = new Set());
    if (names.has(nameKey)) invalid("Дублирано име в папка.");
    names.add(nameKey);
    if (Object.hasOwn(row, "lastPage") && (row.kind !== "pdf" || !pageNumber(row.lastPage))) invalid("Невалидна PDF страница.");
    if (Object.hasOwn(row, "pdfPosition")) {
      const pos = fields(row.pdfPosition, ["pageNumber", "left", "top", "scale"]) as PDFPosition;
      if (row.kind !== "pdf" || !pageNumber(row.lastPage) || !pageNumber(pos.pageNumber) || !finite(pos.left) || !finite(pos.top) ||
        (pos.scale !== "page-width" && (!finite(pos.scale) || pos.scale <= 0))) invalid("Невалидна PDF позиция.");
    }
    entries.set(key, row as Entry);
  }

  const checked = new Set<string>();
  for (const row of entries.values()) {
    let parentId = row.parentId;
    const chain = new Set([row.id]);
    while (parentId !== null && !checked.has(parentId)) {
      const parent = entries.get(parentId);
      if (parent?.kind !== "folder" || chain.has(parentId)) invalid("Невалидна или циклична структура на папките.");
      chain.add(parentId);
      parentId = parent.parentId;
    }
    for (const key of chain) {
      if (entries.get(key)?.kind === "folder") checked.add(key);
    }
  }

  const covered = new Set<string>();
  function content(value: unknown, kind: Entry["kind"]): Entry {
    const key = id(value);
    const entry = entries.get(key);
    if (entry?.kind !== kind || covered.has(key)) invalid("Липсващ или дублиран документ в резервното копие.");
    covered.add(key);
    return entry;
  }
  for (const raw of list(record.pdfs)) {
    const row = fields(raw, ["id", "size", "sha256"]);
    content(row.id, "pdf");
    if (!finite(row.size) || !Number.isSafeInteger(row.size) || row.size < 5 ||
      typeof row.sha256 !== "string" || !checksum.test(row.sha256)) invalid("Невалидни данни за PDF файл.");
  }
  const expectedImages = new Set<string>();
  const expectedAttachments = new Set<string>();
  for (const raw of list(record.calculators)) {
    const row = fields(raw, ["id", "definition"]);
    const entry = content(row.id, "calculator");
    const definition = validateCalculator(row.definition);
    if (definition.tags !== undefined || (Number(record.version) < 3 && (definition.linkedInputs?.length || definition.parameters.some(field => field.activeWhen || field.choiceRules) || definition.results.some(row => row.combined) || splitPresentation(definition).presentation))) {
      invalid("Метаданните на калкулатора не съответстват на версията на архива.");
    }
    if (definition.name !== entry.name) invalid("Несъответстващо име на калкулатор.");
    if (Number(record.version) < 4 && definition.layout?.some(item => item.kind === "pdf" || item.kind === "row" || item.when)) invalid("Подредбата изисква резервно копие версия 4.");
    if (definition.layout?.some(item => item.kind === "pdf" && item.data)) invalid("PDF файловете в ZIP се записват отделно.");
    for (const [asset, kind] of assetReferences(definition)) {
      (kind === "image" ? expectedImages : expectedAttachments).add(calculatorImageKey(entry.id, asset));
    }
  }
  for (const raw of Object.hasOwn(record, "images") ? list(record.images) : []) {
    const row = fields(raw, ["id", "size", "sha256"]);
    if (typeof row.id !== "string" || !expectedImages.delete(row.id) ||
      !finite(row.size) || !Number.isSafeInteger(row.size) || row.size < 12 ||
      typeof row.sha256 !== "string" || !checksum.test(row.sha256)) invalid("Невалидни данни за изображение.");
    assetPath(row.id, "image");
  }
  if (expectedImages.size) invalid("Липсва изображение в резервното копие.");
  const attachmentSizes = new Map<string, number>();
  for (const raw of Object.hasOwn(record, "attachments") ? list(record.attachments) : []) {
    const row = fields(raw, ["id", "size", "sha256"]);
    if (typeof row.id !== "string" || !expectedAttachments.delete(row.id) ||
      !finite(row.size) || !Number.isSafeInteger(row.size) || row.size < 5 || row.size > maxCalculatorPDFBytes ||
      typeof row.sha256 !== "string" || !checksum.test(row.sha256)) invalid("Невалидни данни за вграден PDF.");
    assetPath(row.id, "pdf");
    const calculator = row.id.split(":")[0];
    const total = (attachmentSizes.get(calculator) ?? 0) + row.size;
    if (total > maxCalculatorPDFTotal) invalid("Вградените PDF файлове надхвърлят общо 128 MiB.");
    attachmentSizes.set(calculator, total);
  }
  if (expectedAttachments.size) invalid("Липсва вграден PDF в резервното копие.");
  for (const raw of list(record.notes)) {
    const row = fields(raw, ["id", "content"]);
    content(row.id, "note");
    validateNote(row.content);
  }
  if (record.version === 5) {
    const html = list(record.html);
    if (!html.length) invalid("Липсва HTML калкулатор в архив версия 5.");
    for (const raw of html) {
      const row = fields(raw, ["id", "size", "sha256", "values"]);
      const entry = content(row.id, "html");
      if (entry.name.length > 120 || !finite(row.size) || !Number.isSafeInteger(row.size) ||
          row.size < 1 || row.size > maxHTMLBytes || typeof row.sha256 !== "string" || !checksum.test(row.sha256)) {
        invalid("Невалиден HTML калкулатор в архива.");
      }
      validateHTMLValues(row.values);
    }
  }
  if ([...entries.values()].some(entry => entry.kind !== "folder" && !covered.has(entry.id))) invalid("Архивът е непълен.");

  const links = new Set<string>();
  for (const raw of list(record.links)) {
    const row = fields(raw, ["id", "pdfId", "calculatorId"]);
    const pdf = id(row.pdfId);
    const calculator = id(row.calculatorId);
    const key = `${pdf}:${calculator}`;
    if (row.id !== key || links.has(key) || entries.get(pdf)?.kind !== "pdf" || entries.get(calculator)?.kind !== "calculator") {
      invalid("Невалидна или дублирана връзка между документи.");
    }
    links.add(key);
  }
  if (Object.hasOwn(record, "tags")) {
    const metadata = fields(record.tags, ["tags", "assignments"]);
    const keys = new Set<string>();
    for (const tag of list(metadata.tags)) {
      if (!validTag(tag) || keys.has(tagKey(tag.name))) invalid("Невалиден или повтарящ се таг.");
      keys.add(tagKey(tag.name));
    }
    const assignments = metadata.assignments;
    if (!assignments || typeof assignments !== "object" || Array.isArray(assignments)) invalid("Невалидни тагове на документи.");
    for (const [id, values] of Object.entries(assignments)) {
      const entry = entries.get(id);
      const assigned = list(values);
      if (!entry || entry.kind === "folder" || assigned.some(key => typeof key !== "string" || !keys.has(key)) ||
        new Set(assigned).size !== assigned.length) invalid("Невалидна връзка между таг и документ.");
    }
  }
  return record as unknown as Manifest;
}

export async function exportBackup(
  snapshot: LibrarySnapshot, createdAt: string, signal?: AbortSignal, progress: (done: number, total: number) => void = () => {},
): Promise<Blob> {
  const imageFiles = snapshot.calculatorImages ?? new Map<string, Blob>();
  const htmlFiles = Array.from(snapshot.htmlCalculators ?? [], ([id, { source, values }]) =>
    ({ id, values: validateHTMLValues(values), file: new Blob([validateHTMLSource(source)], { type: "text/html;charset=utf-8" }) }));
  const fileCount = snapshot.pdfs.size + imageFiles.size + htmlFiles.length;
  if (fileCount + 2 > backupZipLimits.records ||
    [...snapshot.pdfs.values(), ...imageFiles.values(), ...htmlFiles.map(row => row.file)].reduce((total, file) => total + file.size, 0) > backupZipLimits.archive) {
    invalid("Библиотеката надхвърля лимита за резервен архив.");
  }
  let done = 0;
  const parts = [];
  const pdfs: PdfIndex[] = [];
  for (const [idValue, file] of snapshot.pdfs) {
    const part = await archivePart(pathFor(id(idValue)), file, signal);
    parts.push(part);
    pdfs.push({ id: idValue, size: file.size, sha256: part.sha256 });
    progress(++done, fileCount);
  }
  const images: PdfIndex[] = [];
  const attachments: PdfIndex[] = [];
  const pdfAssets = new Set(snapshot.calculators.flatMap(({ id, definition }) =>
    [...assetReferences(definition)].filter(([, kind]) => kind === "pdf").map(([asset]) => calculatorImageKey(id, asset))));
  for (const [key, file] of imageFiles) {
    const kind = pdfAssets.has(key) ? "pdf" : "image";
    const part = await archivePart(assetPath(key, kind), file, signal);
    parts.push(part);
    (kind === "pdf" ? attachments : images).push({ id: key, size: file.size, sha256: part.sha256 });
    progress(++done, fileCount);
  }
  const html: HTMLIndex[] = [];
  for (const row of htmlFiles) {
    const part = await archivePart(htmlPath(id(row.id)), row.file, signal);
    parts.push(part);
    html.push({ id: row.id, values: row.values, size: row.file.size, sha256: part.sha256 });
    progress(++done, fileCount);
  }
  const entries = snapshot.entries.map(({ noteText: _index, ...entry }) => entry);
  const manifest: Manifest = {
    format, version: html.length ? 5 : attachments.length || snapshot.calculators.some(row => row.definition.layout?.some(item => item.kind === "row" || item.when)) ? 4 : snapshot.tags || snapshot.calculators.some(row => row.definition.linkedInputs?.length || row.definition.parameters.some(field => field.activeWhen || field.choiceRules) || row.definition.results.some(result => result.combined) || splitPresentation(row.definition).presentation) ? 3 : images.length ? 2 : 1, createdAt, entries, pdfs, calculators: snapshot.calculators,
    ...(images.length ? { images } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(html.length ? { html } : {}),
    ...(snapshot.tags ? { tags: snapshot.tags } : {}),
    notes: Array.from(snapshot.notes, ([id, content]) => ({ id, content })), links: snapshot.links,
  };
  validateManifest(manifest);
  const body = new Blob([JSON.stringify(manifest)], { type: "application/json" });
  if (body.size > manifestLimit) invalid("Метаданните на архива надхвърлят 16 MiB.");
  const indexed = await archivePart(manifestPath, body, signal);
  const digest = await archivePart(checksumPath, new Blob([indexed.sha256 + "\n"]), signal);
  return makeStoredZIP([indexed, digest, ...parts]);
}

export async function inspectBackup(blob: Blob, signal?: AbortSignal): Promise<{
  manifest: Manifest; files: Map<string, ZipFile>; summary: BackupSummary;
}> {
  const plan = await inspectZip(blob, () => true, backupZipLimits);
  if (plan.skipped || plan.folders.some(path => !(path.length === 1 && ["pdf", "image", "attachment", "html"].includes(path[0])) &&
    !(path.length === 2 && ["image", "attachment"].includes(path[0]) && uuid.test(path[1])))) invalid("Архивът съдържа неочаквани записи.");
  const files = new Map(plan.files.map(file => [file.path.join("/"), file]));
  if (files.size !== plan.files.length) invalid("Архивът съдържа дублирани файлове.");
  const index = files.get(manifestPath);
  const digest = files.get(checksumPath);
  if (!index || !digest || index.size > manifestLimit || digest.size !== 65) invalid("Липсващи или невалидни метаданни на архива.");
  const indexBlob = await extractZipFile(blob, index, signal);
  const digestBlobPart = await extractZipFile(blob, digest, signal);
  const actual = await digestBlob(indexBlob, signal);
  if (await digestBlobPart.text() !== actual.sha256 + "\n") invalid("Невалидна SHA-256 проверка на метаданните.");

  let json: unknown;
  try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await indexBlob.arrayBuffer())); }
  catch { invalid("Метаданните не са валиден UTF-8 JSON."); }
  const manifest = validateManifest(json);
  const images = manifest.images ?? [];
  const attachments = manifest.attachments ?? [];
  const html = manifest.html ?? [];
  if (files.size !== manifest.pdfs.length + images.length + attachments.length + html.length + 2 ||
    manifest.pdfs.some(pdf => files.get(pathFor(pdf.id))?.size !== pdf.size) ||
    images.some(image => files.get(assetPath(image.id, "image"))?.size !== image.size) ||
    attachments.some(pdf => files.get(assetPath(pdf.id, "pdf"))?.size !== pdf.size) ||
    html.some(row => files.get(htmlPath(row.id))?.size !== row.size)) {
    invalid("Архивът съдържа липсващи или неочаквани файлове.");
  }
  return { manifest, files, summary: {
    date: manifest.createdAt, size: blob.size, folders: manifest.entries.filter(row => row.kind === "folder").length,
    pdfs: manifest.pdfs.length, calculators: manifest.calculators.length, notes: manifest.notes.length,
    ...(html.length ? { html: html.length } : {}),
  } };
}

export async function unpackBackup(
  archive: Blob, inspected: Awaited<ReturnType<typeof inspectBackup>>, signal?: AbortSignal,
  progress: (done: number, total: number) => void = () => {},
): Promise<LibrarySnapshot> {
  const { manifest, files } = inspected;
  const pdfs = new Map<string, Blob>();
  let done = 0;
  const fileCount = manifest.pdfs.length + (manifest.images?.length ?? 0) + (manifest.attachments?.length ?? 0) + (manifest.html?.length ?? 0);
  for (const row of manifest.pdfs) {
    const file = await extractZipFile(archive, files.get(pathFor(row.id))!, signal);
    if (await file.slice(0, 5).text() !== "%PDF-" || (await digestBlob(file, signal)).sha256 !== row.sha256) {
      invalid("PDF файл в архива не премина проверката SHA-256.");
    }
    pdfs.set(row.id, file.slice(0, file.size, "application/pdf"));
    progress(++done, fileCount);
  }
  const calculatorImages = new Map<string, Blob>();
  for (const [kind, index] of [["image", manifest.images], ["pdf", manifest.attachments]] as const) {
    for (const row of index ?? []) {
      const file = await extractZipFile(archive, files.get(assetPath(row.id, kind))!, signal);
      const asset = await calculatorAssetBlob(kind, file);
      if (!asset || (await digestBlob(asset, signal)).sha256 !== row.sha256) {
        invalid(kind === "pdf" ? "Вграден PDF не премина проверката SHA-256." : "Изображение в архива не премина проверката SHA-256.");
      }
      calculatorImages.set(row.id, asset);
      progress(++done, fileCount);
    }
  }
  const htmlCalculators = new Map<string, HTMLCalculator>();
  for (const row of manifest.html ?? []) {
    const file = await extractZipFile(archive, files.get(htmlPath(row.id))!, signal);
    if ((await digestBlob(file, signal)).sha256 !== row.sha256) invalid("HTML файл в архива не премина проверката SHA-256.");
    htmlCalculators.set(row.id, { source: await readHTMLSource(file), values: row.values });
    progress(++done, fileCount);
  }
  const calculators = manifest.calculators.map(record => ({
    ...record,
    definition: detachCalculatorAssets(record.definition, (assetId, image) => {
      calculatorImages.set(calculatorImageKey(record.id, assetId), image);
    }),
  }));
  signal?.throwIfAborted();
  const notes = new Map(manifest.notes.map(row => [row.id, row.content]));
  return {
    entries: manifest.entries.map(row => row.kind === "note" ? { ...row, noteText: noteText(notes.get(row.id)!) } : row),
    pdfs, calculators, calculatorImages, notes, links: manifest.links,
    ...(htmlCalculators.size ? { htmlCalculators } : {}),
    ...(manifest.tags ? { tags: manifest.tags } : {}),
  };
}
