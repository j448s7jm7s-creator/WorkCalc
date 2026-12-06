import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readBackupState, readLibrarySnapshot, recordGeneratedBackup, replaceLibrary } from "../dist/backup-storage.js";
import { digestBlob } from "../dist/backup-zip.js";
import { calculate } from "../dist/calculator.js";
import { createFolder, createNote, importPDFs, listEntries, openLibrary, readPDF, saveCalculators, saveNote, savePDFPosition, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";
import { makeZip } from "./zip-fixture.mjs";

const date = "2026-12-06T14:00:00.000Z";
const none = { entries: [], pdfs: new Map(), calculators: [], notes: new Map(), links: [] };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const stored = (_manifest, files = []) => {
  const manifest = JSON.stringify(_manifest);
  return new Blob([makeZip([
    { name: "library.json", data: manifest },
    { name: "library.sha256", data: sha(manifest) + "\n" },
    ...files,
  ])]);
};
const setup = async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  return { fixture, db: await openLibrary() };
};

test("streaming SHA-256 agrees with Node crypto on block boundaries and across chunks", async () => {
  for (const size of [0, 3, 55, 56, 63, 64, 65, 1_048_579]) {
    const bytes = randomBytes(size);
    assert.equal((await digestBlob(new Blob([bytes]))).sha256, sha(bytes));
  }
});

test("full backup restores original IDs, mixed hierarchy, PDF bytes and position, calculator state and formatted notes", async () => {
  const { db } = await setup();
  await createFolder(db, null, "Работни");
  const [root] = await listEntries(db);
  await createFolder(db, root.id, "Детайли");
  const folder = (await listEntries(db)).find(row => row.name === "Детайли");
  const bytes = makePDF(4);
  await importPDFs(db, folder.id, [new File([bytes], "Част #2.pdf")]);
  const pdf = (await listEntries(db)).find(row => row.kind === "pdf");
  await savePDFPosition(db, pdf.id, 3, { pageNumber: 3, left: 12, top: 99, scale: 1.2 });
  const [calc] = await saveCalculators(db, [{
    name: "Разкрой", parameters: [{ id: "n", label: "Ширина", default: 10 }], constants: [], tables: [],
    formulas: [{ id: "result", expression: { op: "mul", args: [{ ref: "n" }, 2] } }],
    results: [{ id: "size", label: "Размер", ref: "result" }],
    layout: [
      { kind: "section", text: "Размери" },
      { kind: "input", ref: "n" },
      { kind: "image", alt: "Схема", data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=" },
      { kind: "result", ref: "size" },
    ],
  }], undefined, { pdfId: pdf.id });
  await updateCalculatorValues(db, calc, new Map([["n", 17.5]]));
  const note = await createNote(db, folder.id);
  await saveNote(db, note, { version: 1, children: [{ tag: "ul", checklist: true, children: [{
    tag: "li", checked: true, children: [{ tag: "em", highlight: "yellow", color: "red", size: "large", children: ["Винт φ6"] }],
  }] }] });

  const original = await readLibrarySnapshot(db);
  const archive = await exportBackup(original, date);
  await recordGeneratedBackup(db, date, original.revision);
  assert.deepEqual((await readBackupState(db)).latest, { date, revision: original.revision });
  await createNote(db, null);
  const before = await readBackupState(db);
  assert.notEqual(before.revision, before.latest.revision);
  const inspected = await inspectBackup(archive);
  assert.deepEqual(inspected.summary, { date, size: archive.size, folders: 2, pdfs: 1, calculators: 1, notes: 1 });
  await replaceLibrary(db, await unpackBackup(archive, inspected), before.revision);
  db.close();
  const reopened = await openLibrary();
  const restored = await readLibrarySnapshot(reopened);
  for (const field of ["entries", "calculators", "notes", "links"]) assert.deepEqual(restored[field], original[field]);
  assert.deepEqual(calculate(restored.calculators[0].definition, new Map()), [35]);
  assert.deepEqual(Buffer.from(await (await readPDF(reopened, pdf.id)).arrayBuffer()), bytes);
  assert.equal((await readBackupState(reopened)).latest.date, date);
});

test("empty backup replaces the library only on explicit storage commit", async () => {
  const { db } = await setup();
  await createNote(db, null);
  const archive = await exportBackup(none, date);
  const inspected = await inspectBackup(archive);
  assert.equal(inspected.summary.notes, 0);
  assert.equal((await listEntries(db)).length, 1);
  await replaceLibrary(db, await unpackBackup(archive, inspected), (await readBackupState(db)).revision);
  assert.deepEqual((await readLibrarySnapshot(db)).entries, []);
});

test("large backup streams a PDF above ordinary import limits", async () => {
  const id = crypto.randomUUID();
  const part = new Blob([new Uint8Array(1024 * 1024)]);
  const pdf = new Blob(["%PDF-1.7\n", ...Array(49).fill(part)]);
  const source = { ...none, entries: [{ id, kind: "pdf", parentId: null, name: "Каталог.pdf" }], pdfs: new Map([[id, pdf]]) };
  const archive = await exportBackup(source, date);
  const restored = await unpackBackup(archive, await inspectBackup(archive));
  assert.equal(restored.pdfs.get(id).size, pdf.size);
  assert.deepEqual(await digestBlob(restored.pdfs.get(id)), await digestBlob(pdf));
});

test("rejects corruption, unsupported versions, duplicate IDs, bad paths, invalid links and formulas", async () => {
  const base = (await inspectBackup(await exportBackup(none, date))).manifest;
  await assert.rejects(inspectBackup(new Blob(["PK"])));
  await assert.rejects(inspectBackup(stored({ ...base, version: 2 })), /Версията/u);
  await assert.rejects(inspectBackup(stored(base, [{ name: "../escape.pdf", data: "x" }])), /път/u);
  await assert.rejects(inspectBackup(stored({ ...base, entries: [{ id: "bad", parentId: null, name: "A", kind: "folder" }] })), /идентификатор/u);
  const id = crypto.randomUUID();
  const folder = { id, parentId: null, name: "A", kind: "folder" };
  await assert.rejects(inspectBackup(stored({ ...base, entries: [folder, { ...folder, name: "B" }] })), /дублиран/u);
  await assert.rejects(inspectBackup(stored({ ...base, entries: [{ ...folder, parentId: id }] })), /циклична/u);
  await assert.rejects(inspectBackup(stored({ ...base, links: [{ id: `${id}:${id}`, pdfId: id, calculatorId: id }] })), /връзка/u);
  await assert.rejects(inspectBackup(stored({ ...base, entries: [{ ...folder, kind: "calculator" }], calculators: [{
    id, definition: { name: "A", parameters: [], constants: [], tables: [],
      formulas: [{ id: "loop", expression: { ref: "loop" } }], results: [{ id: "v", label: "V", ref: "loop" }] },
  }] })), /циклична/u);
  const bytes = makePDF(1);
  const initial = { ...base, entries: [{ ...folder, kind: "pdf" }], pdfs: [{ id, size: bytes.length, sha256: sha(bytes) }] };
  const corrupted = Buffer.from(bytes);
  corrupted[100] ^= 1;
  const archive = stored(initial, [{ name: `pdf/${id}.pdf`, data: corrupted }]);
  await assert.rejects(unpackBackup(archive, await inspectBackup(archive)), /SHA-256/u);
  const invalidIndexHash = new Blob([makeZip([
    { name: "library.json", data: JSON.stringify(base) }, { name: "library.sha256", data: "0".repeat(64) + "\n" },
  ])]);
  await assert.rejects(inspectBackup(invalidIndexHash), /SHA-256/u);
});

test("quota failure, cancellation and intervening edits protect all existing data", async () => {
  const { db, fixture } = await setup();
  await createNote(db, null);
  const initial = await readLibrarySnapshot(db);
  const id = crypto.randomUUID();
  const replacement = { ...none, entries: [{ id, kind: "note", parentId: null, name: "Чужд", noteText: "нов" }],
    notes: new Map([[id, { version: 1, children: ["нов"] }]]) };
  fixture.failWrite = { store: "notes", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(replaceLibrary(db, replacement, initial.revision), { name: "QuotaExceededError" });
  fixture.failWrite = undefined;
  assert.deepEqual(await readLibrarySnapshot(db), initial);

  const signal = new AbortController();
  fixture.beforeWrite = name => { if (name === "notes") signal.abort(); };
  await assert.rejects(replaceLibrary(db, replacement, initial.revision, signal.signal), { name: "AbortError" });
  fixture.beforeWrite = undefined;
  assert.deepEqual(await readLibrarySnapshot(db), initial);
  await createFolder(db, null, "Промяна");
  const changed = await readLibrarySnapshot(db);
  await assert.rejects(replaceLibrary(db, replacement, initial.revision), /променена/u);
  assert.deepEqual(await readLibrarySnapshot(db), changed);
});

test("v6 upgrade preserves library data and initializes backup tracking independently", async () => {
  const { db, fixture } = await setup();
  const id = await createNote(db, null);
  await saveNote(db, id, { version: 1, children: ["Запазен текст"] });
  const previous = await readLibrarySnapshot(db);
  db.close();
  fixture.version = 6;
  fixture.stores.delete("backupState");
  const migrated = await openLibrary();
  assert.equal(fixture.version, 8);
  const current = await readLibrarySnapshot(migrated);
  assert.deepEqual(current.entries, previous.entries);
  assert.deepEqual(current.notes, previous.notes);
  assert.equal(current.revision, null);
  assert.equal((await readBackupState(migrated)).latest, undefined);
});

test("many binary calculator images survive JSON, ZIP, migration and removal", async () => {
  const { calculatorImageKey, inlineCalculatorImages } = await import("../dist/calculator-images.js");
  const { decodeCalculators, encodeCalculators } = await import("../dist/calculator.js");
  const { deleteEntry, readCalculator, readCalculatorImages } = await import("../dist/storage.js");
  const { db, fixture } = await setup();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=", "base64");
  const manual = new Map(Array.from({ length: 5 }, () => [crypto.randomUUID(),
    new Blob([png, randomBytes(230_000)], { type: "image/png" })]));
  const definition = {
    name: "Технически лист", parameters: [], constants: [], tables: [],
    formulas: [{ id: "number", expression: 15 }], results: [{ id: "answer", ref: "number", label: "Резултат" }],
    layout: Array.from(manual.keys(), assetId => ({ kind: "image", assetId, alt: "Чертеж" })),
  };
  const [id] = await saveCalculators(db, [definition], undefined, {}, manual);
  const record = await readCalculator(db, id);
  const storedImages = await readCalculatorImages(db, record);
  assert.ok(JSON.stringify(record.definition).length < 2_000);
  const json = encodeCalculators([await inlineCalculatorImages(record.definition, storedImages)]);
  assert.ok(json.length > 1024 * 1024);
  const [imported] = decodeCalculators(json);
  const [copy] = await saveCalculators(db, [imported]);
  const importedImages = await readCalculatorImages(db, await readCalculator(db, copy));
  const hashes = async images => Promise.all(Array.from(images.values(), async blob => sha(Buffer.from(await blob.arrayBuffer()))));
  assert.deepEqual(await hashes(importedImages), await hashes(manual));
  const original = await readLibrarySnapshot(db);
  const archive = await exportBackup(original, date);
  const inspection = await inspectBackup(archive);
  assert.equal(inspection.manifest.version, 2);
  assert.equal(inspection.manifest.images.length, 10);
  const corrupted = stored(inspection.manifest, await Promise.all([...original.calculatorImages].map(async ([key, blob], index) => {
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (index === 0) bytes[bytes.length - 1] ^= 1;
    return { name: `image/${key.replace(":", "/")}.bin`, data: bytes };
  })));
  await assert.rejects(unpackBackup(corrupted, await inspectBackup(corrupted)), /SHA-256/u);
  await replaceLibrary(db, await unpackBackup(archive, inspection), original.revision);
  assert.deepEqual(await hashes((await readLibrarySnapshot(db)).calculatorImages), await hashes(original.calculatorImages));
  const backupV1 = await exportBackup({
    ...none,
    entries: [{ id, parentId: null, kind: "calculator", name: imported.name }],
    calculators: [{ id, definition: imported }],
  }, date);
  const oldInspection = await inspectBackup(backupV1);
  assert.equal(oldInspection.manifest.version, 1);
  assert.deepEqual(await hashes((await unpackBackup(backupV1, oldInspection)).calculatorImages), await hashes(manual));
  const beforeFailedSave = await readLibrarySnapshot(db);
  fixture.failWrite = { store: "calculatorImages", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(saveCalculators(db, [definition], undefined, {}, manual), { name: "QuotaExceededError" });
  fixture.failWrite = undefined;
  assert.deepEqual(await readLibrarySnapshot(db), beforeFailedSave);
  await deleteEntry(db, id);
  assert.equal((await readLibrarySnapshot(db)).calculatorImages.size, 5);

  // Exercise an actual v7 schema with an inline image already on disk.
  db.close();
  fixture.version = 7;
  fixture.stores.delete("calculatorImages");
  fixture.stores.get("calculators").set(copy, { id: copy, definition: { ...imported, name: fixture.stores.get("entries").get(copy).name } });
  const upgraded = await openLibrary();
  const migrated = await readCalculator(upgraded, copy);
  assert.ok(migrated.definition.layout.every(item => item.assetId && !item.data));
  assert.deepEqual(await hashes(await readCalculatorImages(upgraded, migrated)), await hashes(manual));
  assert.ok(fixture.stores.get("calculatorImages").has(calculatorImageKey(copy, migrated.definition.layout[0].assetId)));
});
