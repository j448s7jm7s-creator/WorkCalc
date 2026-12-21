import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readHTMLSource, validateHTMLSource, validateHTMLValues, maxHTMLBytes, externalHTMLLink } from "../dist/html-calculator-format.js";
import { prepareHTMLCalculator } from "../dist/html-calculator-sandbox.js";
import { openLibrary, createFolder, createNote, saveHTMLCalculator, saveHTMLCalculatorValues,
  readHTMLCalculator, renameEntry, moveEntries, deleteEntry, listEntries } from "../dist/storage.js";
import { readBackupState, readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const date = "2026-12-21T12:00:00.000Z";
const sample = await readFile(new URL("../dist/examples/drawer-fronts.html", import.meta.url), "utf8");

test("standalone HTML bounds and value bridge format", async () => {
  assert.equal(await readHTMLSource(new Blob(["\uFEFF<p>Мярка</p>"])), "\uFEFF<p>Мярка</p>");
  assert.equal(validateHTMLSource("<canvas></canvas>"), "<canvas></canvas>");
  assert.equal(externalHTMLLink("https://example.test/manual?language=bg")?.hostname, "example.test");
  assert.equal(externalHTMLLink("http://example.test")?.protocol, "http:");
  for (const address of ["javascript:alert(1)", "data:text/html,test", "file:///test", "//example.test",
    "https://user@example.test", "https://", 5]) assert.equal(externalHTMLLink(address),undefined);
  assert.throws(() => validateHTMLSource(" "), /UTF-8/);
  assert.throws(() => validateHTMLSource("я".repeat(maxHTMLBytes / 2 + 1)), /2 MiB/);
  await assert.rejects(() => readHTMLSource(new Blob([Uint8Array.of(0xff)])), /UTF-8/);
  for (const payload of [[], new Date(), { x: Infinity }, { x: { y: 1 } }, { x: "a".repeat(257) },
    { constructor: true }, JSON.parse('{"__proto__":{}}'),
    Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["p" + i, 1])),
    Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["p" + i, "я".repeat(200)]))]) {
    assert.throws(() => validateHTMLValues(payload));
  }
  assert.deepEqual(validateHTMLValues({ count: 4, title: "Тест", disabled: false, last: null }),
    { count: 4, title: "Тест", disabled: false, last: null });
});

test("inert parsing creates the trusted policy first and hashes every script before mounting", async () => {
  const { document, title } = await prepareHTMLCalculator('<html lang="bg"><head id="custom"><title>Тест</title>' +
    '<base href="https://invalid.test"><meta http-equiv="refresh" content="0;url=https://invalid.test">' +
    '<script src="https://invalid.test/s.js"></script><script>window.ok=1;</script></head><body class="test">' +
    '<img src="https://invalid.test" onload="window.error=1"><svg><use href="#legend"></use></svg>' +
    '<iframe srcdoc="<script>window.error=1</script>"></iframe><a href="#target">Go</a>' +
    '<a href="https://example.test/manual" target="_blank">Manual</a><a href="javascript:alert(1)">Unsafe</a></body></html>', "https://workcalc.test");
  assert.equal(title, "Тест");
  assert.match(document, /<head id="custom"><meta http-equiv="Content-Security-Policy"/);
  assert.match(document, /connect-src 'none'; frame-src 'none'/);
  assert.doesNotMatch(document, /invalid\.test|onload=|<iframe|window\.error/);
  assert.match(document, /<body class="test">/);
  assert.match(document, /<use href="#legend">/);
  assert.match(document, /<a href="https:\/\/example.test\/manual" target="_blank">/);
  assert.match(document, /<a>Unsafe<\/a>/);
  assert.match(document, /window\.ok=1/);
  const scripts = [...document.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
  assert.equal(scripts.length, 2);
  for (const [, code] of scripts) assert.ok(document.includes("'sha256-" + createHash("sha256").update(code).digest("base64") + "'"));
  const nested = "<div>".repeat(90) + "x" + "</div>".repeat(90);
  await assert.rejects(() => prepareHTMLCalculator(nested, "https://workcalc.test"), /сложна структура/);
});

test("HTML entries move, rename, retain input values and round-trip with the regular library backup", async () => {
  const fixture = new IndexedDBFixture();
  globalThis.indexedDB = fixture;
  const db = await openLibrary();
  try {
    await createFolder(db, null, "HTML примери");
    const [{id: folder}] = await listEntries(db);
    const note = await createNote(db, folder);
    const example = await saveHTMLCalculator(db, null, "Чела", "\uFEFF" + sample);
    await saveHTMLCalculatorValues(db, example, { opening: 650, mode: "manual" });
    await moveEntries(db, [example], folder);
    await renameEntry(db, example, "Чела и фуги");
    const before = await readLibrarySnapshot(db);
    const zip = await exportBackup(before, date);
    const inspected = await inspectBackup(zip);
    assert.equal(inspected.manifest.version, 5);
    assert.equal(inspected.summary.html, 1);
    const restored = await unpackBackup(zip, inspected);
    assert.equal(restored.entries.find(entry => entry.id === example).parentId, folder);
    assert.equal(restored.entries.find(entry => entry.id === example).name, "Чела и фуги");
    assert.ok(restored.notes.has(note));
    assert.deepEqual(restored.htmlCalculators.get(example), { source: "\uFEFF" + sample, values: { opening:650, mode:"manual" } });
    const tampered = structuredClone(inspected);
    tampered.manifest.html[0].sha256 = "0".repeat(64);
    await assert.rejects(() => unpackBackup(zip, tampered), /SHA-256/);
    await deleteEntry(db, example);
    await assert.rejects(() => readHTMLCalculator(db, example));
    await assert.rejects(() => saveHTMLCalculatorValues(db, example, { size: 12 }));
    await replaceLibrary(db, restored, (await readBackupState(db)).revision);
    assert.deepEqual(await readHTMLCalculator(db, example), restored.htmlCalculators.get(example));
    await deleteEntry(db, folder);
    assert.deepEqual(await listEntries(db), []);
    await assert.rejects(() => readHTMLCalculator(db, example));
  } finally { db.close(); }
});
