import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectZip, extractZipFile } from "../dist/zip.js";
import { importZip, inspectPDFZip } from "../dist/zip-import.js";
import { children, createFolder, importPDFs, listEntries, openLibrary, readPDF } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";
import { makeZip } from "./zip-fixture.mjs";

const pdf = makePDF(1);
const otherPDF = makePDF(3);
const zip = entries => new Blob([makeZip(entries)]);
async function setup() {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  return { fixture, db: await openLibrary() };
}

test("single PDF, original bytes and progress", async () => {
  const { db } = await setup();
  const archive = zip([{ name: "Чертеж 1.pdf", data: pdf }]);
  const plan = await inspectPDFZip(archive);
  assert.equal(plan.size, pdf.length);
  assert.equal(plan.files.length, 1);
  assert.deepEqual(plan.folders, []);
  const progress = [];
  assert.deepEqual(await importZip(db, archive, plan, null, new AbortController().signal, (...event) => progress.push(event)),
    { imported: 1, skipped: 0, foldersCreated: 0 });
  assert.deepEqual(progress[0], [0, 1, 0, pdf.length]);
  assert.deepEqual(progress.at(-1), [1, 1, pdf.length, pdf.length]);
  const [entry] = await listEntries(db);
  assert.equal(entry.name, "Чертеж 1.pdf");
  assert.match(entry.id, /^[\da-f-]{36}$/u);
  const original = await readPDF(db, entry.id);
  assert.equal(original.type, "application/pdf");
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), pdf);
});

test("nested and empty folders, mixed formats, deflate, duplicates and chosen destination", async () => {
  const { db } = await setup();
  await createFolder(db, null, "Приети");
  const [target] = await listEntries(db);
  await importPDFs(db, target.id, [new File([otherPDF], "Original.pdf")]);
  const [existing] = children(await listEntries(db), target.id);
  const archive = zip([
    { name: "original.PDF", data: pdf },
    { name: "Склад /Parts/План А.pdf", data: pdf, deflate: true, descriptor: true },
    { name: "Склад /Parts/план а.PDF", data: otherPDF },
    { name: "Склад /Parts/Plan B.pdf", data: otherPDF, deflate: true },
    { name: "Склад /Празна папка/" },
    { name: "Склад /Само текст/note.txt", data: "test" },
    { name: "no.pdf", data: "not a PDF" },
    { name: "Склад /.DS_Store" },
    { name: "__MACOSX/parts/._Plan.pdf" },
    { name: "shortcut.pdf", data: pdf, attributes: 0xa0000000 },
  ]);
  const plan = await inspectPDFZip(archive);
  assert.equal(plan.files.length, 5);
  assert.equal(plan.folders.length, 4);
  const result = await importZip(db, archive, plan, target.id, new AbortController().signal, () => {});
  assert.deepEqual(result, { imported: 2, skipped: 7, foldersCreated: 4 });
  const entries = await listEntries(db);
  const warehouse = entries.find(entry => entry.name === "Склад ");
  assert.equal(warehouse.parentId, target.id);
  const parts = entries.find(entry => entry.name === "Parts");
  assert.equal(parts.parentId, warehouse.id);
  assert.deepEqual(children(entries, parts.id).map(entry => entry.name), ["План А.pdf", "Plan B.pdf"]);
  const empty = entries.find(entry => entry.name === "Празна папка");
  assert.equal(empty.parentId, warehouse.id);
  assert.deepEqual(children(entries, empty.id), []);
  const file = entries.find(entry => entry.name === "План А.pdf");
  assert.deepEqual(Buffer.from(await (await readPDF(db, file.id)).arrayBuffer()), pdf);
  assert.deepEqual(Buffer.from(await (await readPDF(db, existing.id)).arrayBuffer()), otherPDF);
  assert.equal(entries.length, new Set(entries.map(entry => entry.id)).size);
  const repeat = await importZip(db, archive, plan, target.id, new AbortController().signal, () => {});
  assert.deepEqual(repeat, { imported: 0, skipped: 9, foldersCreated: 0 });
});

test("rejects unsafe paths, password protection, corrupt archives and oversized expansion", async () => {
  for (const name of ["../file.pdf", "/absolute.pdf", "C:/file.pdf", "a\\..\\file.pdf", "a/../file.pdf"]) {
    await assert.rejects(inspectPDFZip(zip([{ name, data: pdf }])), /небезопасен път/u);
  }
  await assert.rejects(inspectPDFZip(zip([{ name: "secret.pdf", data: pdf, flags: 1 }])), /парола/u);
  await assert.rejects(inspectPDFZip(new Blob(["PK"])), /повреден/u);
  await assert.rejects(inspectPDFZip(zip([{ name: "huge.pdf", data: pdf, size: 2_000_000 }])), /безопасния лимит/u);

  const understated = zip([{ name: "short.pdf", data: pdf, deflate: true, size: 20 }]);
  const plan = await inspectPDFZip(understated);
  await assert.rejects(extractZipFile(understated, plan.files[0]), /повреден/u);
});

test("integrity errors, quota errors and cancellation leave every store unchanged", async () => {
  const { db, fixture } = await setup();
  await createFolder(db, null, "Остава");
  const original = await listEntries(db);
  const corrupt = zip([
    { name: "New/First.pdf", data: pdf },
    { name: "New/Second.pdf", data: otherPDF, crc: 123 },
  ]);
  await assert.rejects(importZip(db, corrupt, await inspectPDFZip(corrupt), null, new AbortController().signal, () => {}), /повреден/u);
  const archive = zip([{ name: "New/First.pdf", data: pdf }, { name: "New/Second.pdf", data: otherPDF }]);
  const plan = await inspectPDFZip(archive);
  fixture.failWrite = { store: "pdfs", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(importZip(db, archive, plan, null, new AbortController().signal, () => {}), { name: "QuotaExceededError" });
  fixture.failWrite = undefined;

  const extraction = new AbortController();
  await assert.rejects(importZip(db, archive, plan, null, extraction.signal, (_done, _total, bytes) => { if (bytes > 0) extraction.abort(); }), { name: "AbortError" });
  const writing = new AbortController();
  fixture.beforeWrite = store => { if (store === "pdfs") writing.abort(); };
  await assert.rejects(importZip(db, archive, plan, null, writing.signal, () => {}), { name: "AbortError" });
  assert.deepEqual(await listEntries(db), original);
  assert.equal(fixture.stores.get("pdfs").size, 0);
});

test("the archive reader can select non-PDF records for future callers", async () => {
  const archive = zip([{ name: "meta.json", data: '{"version":1}', deflate: true, flags: 0 }]);
  const plan = await inspectZip(archive, path => path[0] === "meta.json");
  assert.equal(await (await extractZipFile(archive, plan.files[0])).text(), '{"version":1}');
});
