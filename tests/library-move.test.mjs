import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFolder, createNote, documentLinks, importPDFs, listEntries, moveEntries, moveEntry, openLibrary,
  readCalculator, readCalculatorImages, readNote, readPDF, renameEntry, saveCalculators, setDocumentLink,
} from "../dist/storage.js";
import { searchLibrary } from "../dist/search.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

test("moves folders, notes, PDFs and calculators without rewriting their contents or links", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const id = async name => (await listEntries(db)).find(entry => entry.name === name).id;
  await createFolder(db, null, "А");
  await createFolder(db, null, "Б");
  const a = await id("А"), b = await id("Б");
  await createFolder(db, b, "Вложена");
  const nested = await id("Вложена");
  await createFolder(db, a, "Пакет");
  const folder = await id("Пакет");
  const note = await createNote(db, folder);
  await renameEntry(db, note, "Бележка");
  await importPDFs(db, a, [new File(["%PDF-1.7"], "Чертеж.pdf")]);
  const pdf = await id("Чертеж.pdf");
  const [calc] = await saveCalculators(db, [{
    name: "Размер", parameters: [{ id: "x", label: "Ширина", default: 42, locked: true }], constants: [],
    tables: [], formulas: [{ id: "double", expression: { op: "mul", args: [{ ref: "x" }, 2] } }],
    results: [{ id: "value", ref: "double", label: "Разкрой" }],
    layout: [{ kind: "input", ref: "x" }, { kind: "image", alt: "Схема",
      data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=" }],
  }], undefined, { parentId: a });
  await setDocumentLink(db, pdf, calc, true);
  const original = await readCalculator(db, calc);
  const images = await readCalculatorImages(db, original);
  const noteBefore = await readNote(db, note);
  await moveEntry(db, calc, nested);
  assert.deepEqual([...(await documentLinks(db, pdf)).linked], [calc]);
  await moveEntry(db, calc, null);
  await moveEntries(db, [calc, pdf, note, folder], nested);
  await assert.rejects(moveEntries(db, [b, pdf], nested), /подпапка/u);
  db.close();
  db = await openLibrary();
  const all = await listEntries(db);
  for (const id of [calc, pdf, note, folder]) assert.equal(all.find(item => item.id === id).parentId, nested);
  assert.deepEqual(await readCalculator(db, calc), original);
  assert.deepEqual(await readCalculatorImages(db, original), images);
  assert.deepEqual(await readNote(db, note), noteBefore);
  assert.equal(await (await readPDF(db, pdf)).text(), "%PDF-1.7");
  assert.deepEqual([...(await documentLinks(db, calc)).linked], [pdf]);
  assert.match(searchLibrary(all, "размер")[0].location, /Б.*Вложена/u);
});

test("rejects a conflicting mixed move atomically", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  const db = await openLibrary();
  await createFolder(db, null, "Цел");
  const [target] = await listEntries(db);
  await createFolder(db, target.id, "Повторение");
  const note = await createNote(db, null);
  await renameEntry(db, note, "Повторение");
  await importPDFs(db, null, [new File(["%PDF-1.7"], "Друг.pdf")]);
  const before = await listEntries(db);
  const pdf = before.find(entry => entry.kind === "pdf");
  await assert.rejects(moveEntries(db, [pdf.id, note], target.id), /същото име/u);
  assert.deepEqual(await listEntries(db), before);
});
