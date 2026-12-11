import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { calculate, decodeCalculators, encodeCalculators } from "../dist/calculator.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { createFolder, createNote, deleteEntry, duplicateNote, editLibraryTags, importPDFs, listEntries, moveEntries, openLibrary, readCalculator, readLibraryTags, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { matchesTags, splitPresentation, tagKey } from "../dist/library-tags.js";
import { makePDF } from "./pdf-fixture.mjs";

const source = await readFile(new URL("../dist/formats/tandembox-example.json", import.meta.url), "utf8");

test("JSON v1 restores presentation independently of fixed reference IDs", () => {
  const [definition] = decodeCalculators(source);
  assert.deepEqual(decodeCalculators(encodeCalculators([definition])), [definition]);
  assert.deepEqual(calculate(definition, new Map()), [489, 476]);
  assert.deepEqual(calculate(splitPresentation(definition).plain, new Map()), [489, 476]);
  const malformed = structuredClone(definition);
  malformed.parameters[0].style.color = "url(https://example.test/)";
  assert.throws(() => decodeCalculators(encodeCalculators([malformed])), /стил/);
  const old = splitPresentation(definition).plain;
  assert.deepEqual(decodeCalculators(encodeCalculators([old])), [old]);
});

test("global tags and calculator styles survive reload, movement, duplication and ZIP restore", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  let db = await openLibrary();
  const [definition] = decodeCalculators(source);
  await editLibraryTags(db, state => { state.tags.push({ name: "ЧЕКМЕДЖЕТА", color: "red" }); });
  const [id] = await saveCalculators(db, [definition]);
  assert.deepEqual((await readLibraryTags(db)).tags[0], { name: "ЧЕКМЕДЖЕТА", color: "red" });
  await createFolder(db, null, "Обков");
  await importPDFs(db, null, [new File([makePDF(1)], "Чертеж.pdf")]);
  const entries = await listEntries(db);
  const folder = entries.find(entry => entry.kind === "folder");
  const pdf = entries.find(entry => entry.kind === "pdf");
  const note = await createNote(db, null);
  const shared = tagKey("Чекмеджета");
  await editLibraryTags(db, state => {
    state.assignments[note] = [shared];
    state.assignments[pdf.id] = [shared];
  });
  const copy = await duplicateNote(db, note);
  await moveEntries(db, [id, pdf.id, note], folder.id);
  let state = await readLibraryTags(db);
  assert.ok([id, note, copy, pdf.id].every(key => matchesTags(state, key, new Set([shared]))));
  assert.ok(matchesTags(state, id, new Set([shared, "разкрой"])));
  assert.ok(!matchesTags(state, copy, new Set([shared, "разкрой"])));
  const after = await updateCalculatorValues(db, id, new Map([["width", 600]]));
  assert.deepEqual(calculate(after, new Map()), [525, 476]);
  assert.equal(after.results[0].valueStyle.highlight, "yellow");
  db.close();
  db = await openLibrary();
  assert.deepEqual(await readLibraryTags(db), state);
  assert.deepEqual((await readCalculator(db, id)).definition, after);
  const snapshot = await readLibrarySnapshot(db);
  const archive = await exportBackup(snapshot, "2026-12-11T12:00:00.000Z");
  const inspected = await inspectBackup(archive);
  assert.equal(inspected.manifest.version, 3);
  const restored = await unpackBackup(archive, inspected);
  assert.deepEqual(restored.tags, state);
  await deleteEntry(db, id);
  await replaceLibrary(db, restored, (await readLibrarySnapshot(db)).revision);
  assert.deepEqual((await readCalculator(db, id)).definition, after);
  state = await readLibraryTags(db);
  await editLibraryTags(db, current => {
    current.tags = current.tags.filter(tag => tagKey(tag.name) !== shared);
    for (const key of Object.keys(current.assignments)) {
      current.assignments[key] = current.assignments[key].filter(tag => tag !== shared);
    }
  });
  assert.equal((await listEntries(db)).length, restored.entries.length);
  assert.ok(!matchesTags(await readLibraryTags(db), id, new Set([shared])));
});
