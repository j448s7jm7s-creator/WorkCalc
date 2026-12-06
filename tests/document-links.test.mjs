import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFolder, deleteEntry, documentLinks, importPDFs, listCalculators, listEntries, moveEntry, openLibrary,
  readCalculator, readPDF, renameEntry, saveCalculators, saveLastPage, savePDFPosition, setDocumentLink, updateCalculatorValues,
} from "../dist/storage.js";
import { searchLibrary } from "../dist/search.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";

const definition = name => ({
  name,
  parameters: [{ id: "width", label: "Ширина", default: 10 }],
  constants: [], tables: [], formulas: [],
  results: [{ id: "size", label: "Размер", ref: "width" }],
});

test("v4 migration registers calculators with original IDs, formulas and values, and resolves root collisions", async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  fixture.version = 4;
  const old = definition("Размери");
  fixture.stores.get("entries").set("folder", { id: "folder", name: "Размери", parentId: null, kind: "folder" });
  fixture.stores.set("pdfs", new Map());
  fixture.stores.set("thumbnails", new Map());
  fixture.stores.set("calculators", new Map([["legacy", { id: "legacy", definition: old }]]));
  fixture.failWrite = { store: "entries", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(openLibrary(), { name: "QuotaExceededError" });
  assert.equal(fixture.version, 4);
  assert.deepEqual(fixture.stores.get("calculators").get("legacy").definition, old);
  assert.equal(fixture.stores.has("documentLinks"), false);
  fixture.failWrite = undefined;

  let db = await openLibrary();
  assert.equal(fixture.version, 7);
  const entry = (await listEntries(db)).find(item => item.kind === "calculator");
  assert.deepEqual(entry, { id: "legacy", name: "Размери (2)", parentId: null, kind: "calculator" });
  assert.deepEqual((await readCalculator(db, "legacy")).definition, { ...old, name: entry.name });
  db.close();
  db = await openLibrary();
  assert.equal((await listEntries(db)).length, 2);
});

test("many-to-many links, grouped placement, search, last values and deletion isolation", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  await createFolder(db, null, "Работни");
  await createFolder(db, null, "Архив");
  const folders = await listEntries(db);
  const work = folders.find(row => row.name === "Работни");
  const archive = folders.find(row => row.name === "Архив");
  const bytes = makePDF(4);
  await importPDFs(db, work.id, [new File([bytes], "Първи.pdf"), new File([bytes], "Втори.pdf")]);
  const [first, second] = (await listEntries(db)).filter(row => row.kind === "pdf");
  const [left] = await saveCalculators(db, [definition("Разкрой")], undefined, { pdfId: first.id });
  const [right] = await saveCalculators(db, [definition("Сглобка")], undefined, { parentId: work.id });
  await setDocumentLink(db, first.id, right, true);
  await setDocumentLink(db, first.id, right, true);
  await setDocumentLink(db, second.id, left, true);
  assert.deepEqual((await documentLinks(db, first.id)).linked, new Set([left, right]));
  assert.deepEqual((await documentLinks(db, left)).linked, new Set([first.id, second.id]));
  assert.equal((await listEntries(db)).find(row => row.id === left).parentId, work.id);
  await assert.rejects(setDocumentLink(db, first.id, archive.id, true), /вид документ/u);

  await renameEntry(db, left, "Рафт");
  await moveEntry(db, left, archive.id);
  await renameEntry(db, second.id, "Схема");
  await moveEntry(db, second.id, archive.id);
  await saveLastPage(db, second.id, 3);
  const position = { pageNumber: 3, left: 20, top: 100, scale: 1.5 };
  await savePDFPosition(db, second.id, 3, position);
  await updateCalculatorValues(db, left, new Map([["width", 19.5]]));
  db.close();
  db = await openLibrary();
  const entries = await listEntries(db);
  assert.equal(searchLibrary(entries, "РАФТ")[0].location, "Библиотека / Архив");
  assert.equal((await readCalculator(db, left)).definition.name, "Рафт");
  assert.equal((await readCalculator(db, left)).definition.parameters[0].default, 19.5);
  const restored = (await documentLinks(db, second.id)).source;
  assert.equal(restored.lastPage, 3);
  assert.deepEqual(restored.pdfPosition, position);
  assert.deepEqual((await documentLinks(db, left)).linked, new Set([first.id, second.id]));

  await setDocumentLink(db, first.id, right, false);
  assert.deepEqual((await documentLinks(db, first.id)).linked, new Set([left]));
  assert.ok(await readCalculator(db, right));
  await deleteEntry(db, work.id);
  assert.deepEqual((await documentLinks(db, left)).linked, new Set([second.id]));
  assert.equal(await readCalculator(db, right), undefined);
  await deleteEntry(db, left);
  assert.equal((await documentLinks(db, second.id)).linked.size, 0);
  assert.deepEqual(Buffer.from(await (await readPDF(db, second.id)).arrayBuffer()), bytes);
  assert.equal((await listCalculators(db)).length, 0);
});

test("failed create-and-link rolls back the calculator and library row", async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  const db = await openLibrary();
  await importPDFs(db, null, [new File([makePDF(1)], "Чертеж.pdf")]);
  const [entry] = await listEntries(db);
  fixture.failWrite = { store: "documentLinks", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(saveCalculators(db, [definition("Размер")], undefined, { pdfId: entry.id }), { name: "QuotaExceededError" });
  assert.deepEqual(await listEntries(db), [entry]);
  assert.deepEqual(await listCalculators(db), []);
  assert.equal((await documentLinks(db, entry.id)).linked.size, 0);
});
