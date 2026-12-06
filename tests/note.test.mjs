import assert from "node:assert/strict";
import { test } from "node:test";
import { readNoteDOM } from "../dist/note-dom.js";
import { noteText, validateNote } from "../dist/note-format.js";
import { searchLibrary } from "../dist/search.js";
import { createFolder, createNote, deleteEntry, duplicateNote, importPDFs, listEntries, moveEntry, openLibrary, readNote, renameEntry, saveCalculators, saveNote } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";
import { makePDF } from "./pdf-fixture.mjs";

class Element {
  nodeType = 1;
  constructor(localName, childNodes, { style = {}, attrs = {}, dataset = {} } = {}) {
    Object.assign(this, { localName, childNodes, style: { fontWeight: "", fontStyle: "", textDecoration: "", fontSize: "", ...style }, attrs, dataset });
  }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
}
globalThis.HTMLElement = Element;
const el = (tag, children, options) => new Element(tag, children, options);
const text = textContent => ({ nodeType: 3, textContent });

test("format conversion keeps supported text marks and removes active DOM content", () => {
  const clean = readNoteDOM({ childNodes: [
    el("h2", [text("Чертеж & ъ")]),
    el("p", [el("b", [text("Винт")]), el("i", [text(" M6")]), el("u", [text(" — 6 мм")]), el("strike", [text(" стар")])]),
    el("font", [text("цветно")], { attrs: { color: "#205cb4", size: "4", onclick: "x()" } }),
    el("mark", [text("маркер")]),
    el("ol", [el("li", [text("първо")])]),
    el("ul", [el("li", [text("точка")])]),
    el("ul", [el("li", [text("готово")], { attrs: { "data-checked": "true" }, dataset: { checked: "true" } })],
      { attrs: { "data-checklist": "" } }),
    el("script", [text("alert(1)")]),
    el("iframe", [text("secret")], { attrs: { src: "https://example.test/a" } }),
    el("a", [text("линк")], { attrs: { href: "javascript:alert(1)" } }),
    el("img", [], { attrs: { src: "https://example.test/b" } }),
  ] });
  assert.equal(clean.children[2].color, "blue");
  assert.equal(clean.children[2].size, "large");
  assert.equal(clean.children[3].highlight, "yellow");
  assert.deepEqual(clean.children[1].children.map(node => node.tag), ["strong", "em", "u", "s"]);
  assert.equal(clean.children[6].children[0].checked, true);
  assert.match(noteText(clean), /Чертеж & ъ\nВинт M6/u);
  assert.doesNotMatch(JSON.stringify(clean), /javascript:|https:|alert|secret|onclick/u);
  assert.throws(() => validateNote({ version: 1, children: [{ tag: "img", children: [] }] }));
  assert.throws(() => validateNote({ version: 1, children: [{ tag: "span", color: "url()", children: [] }] }));
});

test("v5 migration, persistence, duplicate, move, title and full text search coexist with other documents", async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  fixture.version = 5;
  for (const table of ["pdfs", "thumbnails", "calculators", "documentLinks"]) fixture.stores.set(table, new Map());
  let db = await openLibrary();
  assert.equal(fixture.version, 8);
  await createFolder(db, null, "Архив");
  const [folder] = await listEntries(db);
  await importPDFs(db, folder.id, [new File([makePDF(1)], "Чертеж.pdf")]);
  await saveCalculators(db, [{ name: "Размер", parameters: [], formulas: [], tables: [],
    constants: [{ id: "n", value: 18 }], results: [{ id: "size", label: "мм", ref: "n" }] }], undefined, { parentId: folder.id });
  const id = await createNote(db, folder.id);
  const note = { version: 1, children: [{ tag: "strong", children: ["Винт & φ6 — монтаж"] }] };
  await saveNote(db, id, note);
  await renameEntry(db, id, "Сглобка");
  const copy = await duplicateNote(db, id);
  await moveEntry(db, copy, null);
  db.close();
  db = await openLibrary();
  assert.deepEqual(await readNote(db, copy), note);
  assert.equal(searchLibrary(await listEntries(db), "ВИНТ & φ6").length, 2);
  assert.equal(searchLibrary(await listEntries(db), "сглобка")[0].entry.id, id);
  fixture.failWrite = { store: "notes", error: new DOMException("Full", "QuotaExceededError") };
  await assert.rejects(saveNote(db, id, { version: 1, children: ["нова стойност"] }), { name: "QuotaExceededError" });
  assert.deepEqual(await readNote(db, id), note);
  assert.equal(searchLibrary(await listEntries(db), "нова стойност").length, 0);
  fixture.failWrite = undefined;
  await deleteEntry(db, folder.id);
  assert.equal(await readNote(db, id), undefined);
  assert.deepEqual(await readNote(db, copy), note);
});
