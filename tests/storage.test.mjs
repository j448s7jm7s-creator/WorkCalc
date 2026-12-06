import assert from "node:assert/strict";
import { test } from "node:test";
import {
  children, createFolder, deleteEntry, importPDFs, listEntries, moveEntry, openLibrary, readPDF, readThumbnail, renameEntry, saveLastPage, saveThumbnail,
} from "../dist/storage.js";

import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const fixture = new IndexedDBFixture();
globalThis.indexedDB = fixture;
const pdf = Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 55, 10, 0, 128, 255]);
const file = (name, bytes = pdf) => new File([bytes], name, { type: "application/pdf" });

test("migration, Bulgarian names, nesting, duplicates, permanent IDs, and reopen", async () => {
  let db = await openLibrary();
  assert.equal(fixture.version, 7);
  await createFolder(db, null, "Чертежи");
  await createFolder(db, null, "Архив");
  await assert.rejects(createFolder(db, null, "чертежи"), /същото име/);
  const root = children(await listEntries(db), null);
  assert.deepEqual(root.map(item => item.name), ["Архив", "Чертежи"]);
  const [archive, drawings] = root;
  await createFolder(db, drawings.id, "Монтаж");
  const [assembly] = children(await listEntries(db), drawings.id);
  await createFolder(db, assembly.id, "Детайли");
  const [details] = children(await listEntries(db), assembly.id);
  await assert.rejects(moveEntry(db, drawings.id, details.id), /подпапка/);
  await assert.rejects(moveEntry(db, assembly.id, assembly.id), /себе си/);

  await importPDFs(db, details.id, [file("Скица.pdf"), file("скица.PDF")]);
  await importPDFs(db, details.id, [file("Скица.pdf")]);
  let entries = await listEntries(db);
  assert.deepEqual(new Set(children(entries, details.id).map(item => item.name)),
    new Set(["Скица.pdf", "скица (2).pdf", "Скица (3).pdf"]));
  const original = entries.find(item => item.name === "Скица.pdf");
  await assert.rejects(renameEntry(db, original.id, "СКИЦА (2)"), /същото име/);
  await renameEntry(db, original.id, "Работен чертеж № 1");
  await moveEntry(db, original.id, archive.id);
  await saveLastPage(db, original.id, 12);
  await saveThumbnail(db, original.id, new Blob(["thumbnail"]));
  await renameEntry(db, details.id, "Размери");
  await moveEntry(db, details.id, archive.id);
  db.close();
  db = await openLibrary();
  assert.equal(fixture.closed, 1);

  entries = await listEntries(db);
  assert.deepEqual(entries.find(item => item.id === original.id), {
    id: original.id, parentId: archive.id, name: "Работен чертеж № 1.pdf", kind: "pdf", lastPage: 12,
  });
  assert.deepEqual(entries.find(item => item.id === details.id), {
    id: details.id, parentId: archive.id, name: "Размери", kind: "folder",
  });
  const persisted = await readPDF(db, original.id);
  assert.equal(await (await readThumbnail(db, original.id)).text(), "thumbnail");
  assert.deepEqual(new Uint8Array(await persisted.arrayBuffer()), pdf);
  assert.equal(children(entries, details.id).length, 2);

  await importPDFs(db, null, [file("Работен чертеж № 1.pdf")]);
  await assert.rejects(moveEntry(db, original.id, null), /същото име/);
  assert.equal((await listEntries(db)).find(item => item.id === original.id).parentId, archive.id);
  await deleteEntry(db, archive.id);
  assert.equal((await listEntries(db)).some(item => item.id === details.id), false);
  assert.equal(fixture.stores.get("pdfs").has(original.id), false);
  assert.equal(await readThumbnail(db, original.id), undefined);
  assert.equal(fixture.stores.get("pdfs").size, 1);
});

test("invalid PDFs and failed transactions preserve the previous library", async () => {
  const db = await openLibrary();
  const before = await listEntries(db);
  const filesBefore = fixture.stores.get("pdfs").size;
  await assert.rejects(importPDFs(db, null, [file("Валиден.pdf"), file("Невалиден.pdf", new Uint8Array([0]))]), /не е разпознат/);
  for (const name of ["QuotaExceededError", "UnknownError"]) {
    fixture.failWrite = { store: "pdfs", error: new DOMException("Write failed", name) };
    await assert.rejects(importPDFs(db, null, [file("А.pdf"), file("Б.pdf")]), { name });
    fixture.failWrite = undefined;
    assert.deepEqual(await listEntries(db), before);
    assert.equal(fixture.stores.get("pdfs").size, filesBefore);
  }
});
