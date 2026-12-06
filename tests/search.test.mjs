import assert from "node:assert/strict";
import { test } from "node:test";
import { searchLibrary } from "../dist/search.js";

test("name search is case insensitive, global and returns nested paths", () => {
  const entries = [
    { id: "1", parentId: null, name: "Мебели", kind: "folder" },
    { id: "2", parentId: "1", name: "Кухня", kind: "folder" },
    { id: "3", parentId: "2", name: "Работен чертеж.pdf", kind: "pdf" },
    { id: "4", parentId: "2", name: "Cabinet PLAN.pdf", kind: "pdf" },
    { id: "5", parentId: null, name: "Други", kind: "folder" },
  ];
  assert.deepEqual(searchLibrary(entries, " ЧЕРТЕЖ "), [{ entry: entries[2], location: "Библиотека / Мебели / Кухня" }]);
  assert.deepEqual(searchLibrary(entries, "plan"), [{ entry: entries[3], location: "Библиотека / Мебели / Кухня" }]);
  assert.deepEqual(searchLibrary(entries, "КУХНЯ"), [{ entry: entries[1], location: "Библиотека / Мебели" }]);
  assert.deepEqual(searchLibrary(entries, "  "), []);
});
