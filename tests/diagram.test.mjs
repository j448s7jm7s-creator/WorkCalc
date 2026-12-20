import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { exportBackup, inspectBackup, unpackBackup } from "../dist/backup-format.js";
import { readLibrarySnapshot, replaceLibrary } from "../dist/backup-storage.js";
import { CalculatorSession } from "../dist/calculator-session.js";
import { decodeCalculators, encodeCalculators, readCalculatorFiles } from "../dist/calculator.js";
import { diagramLimits, diagramSources, validDiagram } from "../dist/diagram-format.js";
import { diagramScene, shown } from "../dist/diagram-svg.js";
import { openLibrary, readCalculator, saveCalculators, updateCalculatorValues } from "../dist/storage.js";
import { IndexedDBFixture } from "./indexed-db-fixture.mjs";

const formats = new URL("../dist/formats/", import.meta.url);
const cabloxx = await readFile(new URL("cabloxx-diagram.example.json", formats), "utf8");
const drilling = await readFile(new URL("drill-diagram.example.json", formats), "utf8");
const [example] = decodeCalculators(cabloxx);
const drawing = example.layout.find(item => item.kind === "diagram");
const base = { kind: "diagram", title: "Технически чертеж", elements: [{ kind: "rect", x: 0, y: 0, width: 10, height: 20 }] };
const ref = key => ({ ref: key });

class TestSVG {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.classList = { add() {} }; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  replaceChildren(...children) { this.children = children; }
  find(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(child => child.find(predicate))]; }
}
globalThis.document = { createElementNS(namespace, tag) {
  assert.equal(namespace, "http://www.w3.org/2000/svg");
  return new TestSVG(tag);
} };

test("CABLOXX and drill examples use the existing graph and update stacks, conditions and dimensions", () => {
  for (const json of [cabloxx, drilling]) {
    const [model] = decodeCalculators(json);
    assert.deepEqual(decodeCalculators(encodeCalculators([model])), [model]);
    assert.ok(validDiagram(model.layout.find(item => item.kind === "diagram"), diagramSources(model)));
  }

  const session = new CalculatorSession(example);
  const read = key => session.outcome(key).value ?? NaN;
  const draw = () => diagramScene(drawing, read);
  assert.equal(read("used"), 557);
  assert.equal(read("free"), 163);
  assert.equal(read("short"), 0);
  assert.deepEqual(draw().body.find(node => node.tag === "g" && node.attributes.transform?.startsWith("translate(0 ")).map(node => node.attributes.transform),
    ["translate(0 0)", "translate(0 134)", "translate(0 304)"]);
  assert.ok(draw().texts.some(({ label }) => label.textContent === "Свободни 163 мм"));
  assert.ok(!draw().texts.some(({ label }) => label.textContent.startsWith("Недостиг")));
  session.setInput("count", 2);
  session.setInput("h1", 130.5);
  session.setInput("gap", 12);
  session.setInput("cabinet", 330);
  assert.equal(read("used"), 351.5);
  assert.equal(read("short"), 21.5);
  const updated = draw();
  assert.ok(updated.texts.some(({ label }) => label.textContent === "Недостиг 21,5 мм"));
  assert.ok(updated.texts.some(({ label }) => label.textContent === "130,5 мм"));
  assert.equal(updated.body.find(node => node.attributes.transform === "translate(0 142.5)").length, 1);
  assert.equal(updated.body.find(node => node.textContent === "Чекмедже 3").length, 0);
  assert.ok(shown({ ref: "hasShort", equals: 1 }, read));
  session.setInput("h1", NaN);
  assert.match(draw().warning, /няма валидни/);
});

test("strict SVG vocabulary isolates invalid drawings and bounds nested geometry", () => {
  const sources = diagramSources(example);
  const valid = { ...base, viewBox: { width: 100, height: 100 }, elements: [
    { ...base.elements[0], radius: 5, hatch: true },
    { kind: "line", from: [0, 0], to: [12, 4], dashed: true },
    { kind: "circle", x: 0, y: 0, radius: 2 },
    { kind: "ellipse", x: 0, y: 0, rx: 2, ry: 3 },
    { kind: "arrow", from: [0, 0], to: [10, 10], stroke: "blue" },
    { kind: "polygon", points: [[0, 0], [1, 0], [2, 1]], opacity: .8 },
    { kind: "group", x: 1, y: 2, rotate: 90, mirrorX: true, mirrorY: true,
      children: [{ kind: "text", x: 0, y: 0, text: "<script>alert(1)</script>" }] },
    { kind: "stack", axis: "x", gap: 2, items: [
      { size: 10, when: { ref: "count", equals: 3 }, children: base.elements },
      { size: 20, children: base.elements },
    ] },
  ] };
  assert.ok(validDiagram(valid, sources));
  const rendered = diagramScene(valid, key => key === "count" ? 3 : NaN);
  assert.equal(rendered.body.find(node => node.tag === "script").length, 0);
  assert.ok(rendered.texts.some(({ label }) => label.textContent === "<script>alert(1)</script>"));
  assert.equal(rendered.body.find(node => node.attributes.transform === "translate(1 2) rotate(90) scale(-1 -1)").length, 1);
  assert.equal(rendered.body.find(node => node.attributes.transform === "translate(12 0)").length, 1);
  assert.equal(diagramScene(valid, () => 1).body.find(node => node.attributes.transform === "translate(12 0)").length, 0);

  const invalid = [
    { kind: "image", href: "https://example.test/x" },
    { ...base.elements[0], onclick: "alert(1)" },
    { ...base.elements[0], fill: "url(https://example.test/x)" },
    { ...base.elements[0], width: ref("unknown") },
    { ...base.elements[0], height: -30 },
    { kind: "repeat", count: 41, children: base.elements },
    { kind: "polygon", points: [[0, 0], [2, 3]] },
  ];
  for (const node of invalid) {
    const item = { ...base, elements: [node] };
    assert.equal(validDiagram(item, sources), false);
    const [model] = decodeCalculators(JSON.stringify({
      format: "shopdraw-calculators", version: 1,
      calculators: [{ ...example, layout: [item, { kind: "input", ref: "cabinet" }, { kind: "result", ref: "remaining" }, drawing] }],
    }));
    assert.match(model.layout[0].text, /пропуснат/);
    assert.deepEqual(model.layout.slice(1).map(block => block.kind), ["input", "result", "diagram"]);
    assert.equal(new CalculatorSession(model).outcome("free").value, 163);
  }
  const tooDeep = Array.from({ length: diagramLimits.depth }, () => null)
    .reduce(children => [{ kind: "group", children }], base.elements);
  assert.equal(validDiagram({ ...base, elements: tooDeep }, sources), false);
  assert.equal(validDiagram({ ...base, elements: Array(diagramLimits.nodes + 1).fill(base.elements[0]) }, sources), false);
  const nested = { ...base, elements: [{ kind: "repeat", count: 40, children: [{ kind: "repeat", count: 40, children: base.elements }] }] };
  assert.ok(validDiagram(nested, sources));
  const overflow = diagramScene(nested, () => NaN);
  assert.equal(overflow.body.children.length, 0);
  assert.match(overflow.warning, /допустимия брой/);
});

test("file import, autosave, ZIP export and restore retain declarative diagrams", async () => {
  globalThis.indexedDB = new IndexedDBFixture();
  const database = await openLibrary();
  try {
    const file = new File([cabloxx], "cabloxx.json", { type: "application/json" });
    assert.deepEqual(await readCalculatorFiles([file]), [example]);
    const [id] = await saveCalculators(database, [example]);
    await updateCalculatorValues(database, id, new Map([["count", 5], ["h5", 147]]));
    const snapshot = await readLibrarySnapshot(database);
    assert.equal(snapshot.calculatorImages.size, 0);
    const backup = await exportBackup(snapshot, "2026-12-20T12:00:00.000Z");
    const inspected = await inspectBackup(backup);
    await replaceLibrary(database, await unpackBackup(backup, inspected), snapshot.revision);
    const { definition: restored } = await readCalculator(database, id);
    assert.deepEqual(restored.layout, example.layout);
    assert.equal(restored.parameters.find(field => field.id === "h5").default, 147);
    assert.equal(new CalculatorSession(restored).outcome("used").value, 849);
    assert.deepEqual(decodeCalculators(encodeCalculators([restored])), [restored]);
  } finally { database.close(); }
});
