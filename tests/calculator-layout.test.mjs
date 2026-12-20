import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { arrangeCalculator } from "../dist/calculator-layout.js";
import { calculatorResultEntries } from "../dist/calculator-display.js";
import { decodeCalculators, encodeCalculators, validateCalculator, withCalculatorValues } from "../dist/calculator.js";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=";
const definition = {
  name: "Blum AVENTOS HK-XS",
  parameters: [{ id: "shared", label: "Отстъп", default: 100, locked: true }],
  constants: [], tables: [],
  formulas: [
    { id: "width", expression: { op: "add", args: [{ ref: "shared" }, 37] } },
    { id: "height", expression: { op: "add", args: [{ ref: "shared" }, 40.5] } },
    { id: "depth", expression: 30.5 },
  ],
  results: [
    { id: "widthOut", ref: "width", label: "Насрещник", unit: "мм" },
    { id: "heightOut", ref: "height", label: "Височина", unit: "мм" },
  ],
};
const layout = [
  { kind: "section", text: "Насрещник на страницата" },
  { kind: "input", ref: "shared" },
  { kind: "text", text: "37 мм от предния кант." },
  { kind: "richText", html: "<p><strong>Внимание</strong>: монтаж.</p>" },
  { kind: "table", headers: ["Детайл", "Размер"], rows: [["Панел", 16]], caption: "Размери" },
  { kind: "link", label: "Каталог", url: "https://example.test/technical" },
  { kind: "formula", ref: "width" },
  { kind: "resultHeading", text: "Резултати" },
  { kind: "result", ref: "widthOut" },
  { kind: "divider" },
  { kind: "subtitle", text: "Позициониране" },
  { kind: "image", data: png, alt: "Схема" },
  { kind: "result", ref: "heightOut" },
  { kind: "result", ref: "formula:depth" },
];

test("layout and image round-trip without changing shared calculation, locks or legacy results", () => {
  const [copy] = decodeCalculators(encodeCalculators([{ ...definition, layout }]));
  assert.deepEqual(copy.layout, layout);
  assert.deepEqual(arrangeCalculator(copy), layout);
  assert.equal(copy.parameters[0].locked, true);
  assert.deepEqual([...calculatorResultEntries(copy).values()], ["Насрещник: 137 мм", "Височина: 140,5 мм", "Резултат 3: 30,5"]);
  const updated = withCalculatorValues(copy, new Map([["shared", 101]]));
  assert.deepEqual([...calculatorResultEntries(updated).values()], ["Насрещник: 138 мм", "Височина: 141,5 мм", "Резултат 3: 30,5"]);
  assert.deepEqual(arrangeCalculator(definition).map(item => item.kind), ["input", "result", "result", "result"]);
});
test("formula edits retain placement and missing inputs/results are appended exactly once", () => {
  const edited = {
    ...definition,
    parameters: [...definition.parameters, { id: "extra", label: "Друг размер", default: 1 }],
    results: [{ ...definition.results[0], hidden: true }, definition.results[1], { id: "depthOut", ref: "depth", label: "Дълбочина" }],
  };
  const draft = arrangeCalculator(edited, layout);
  assert.deepEqual(draft.filter(item => item.kind === "input" || item.kind === "result").map(item => item.ref), ["shared", "heightOut", "depthOut", "extra"]);
  assert.equal(arrangeCalculator(definition, []).length, 4);
  validateCalculator({ ...edited, layout: draft });
});
test("layout rejects unknown/duplicate placements, HTML image URLs and oversized payloads", () => {
  for (const invalid of [
    [{ kind: "input", ref: "missing" }], [layout[1], layout[1]],
    [{ kind: "formula", ref: "missing" }], [{ kind: "resultHeading", text: " " }],
    [{ kind: "link", text: "Активен URL", href: "javascript:void(0)" }],
    [{ kind: "link", label: "Връзка", url: "https://example.test@example.org" }],
    [{ kind: "table", headers: ["A"], rows: [[1, 2]] }],
    [{ kind: "richText", html: false }],
    [{ kind: "image", data: "https://example.com/image.png", alt: "" }],
    [{ kind: "image", data: png.replace("image/png", "image/svg+xml"), alt: "" }],
    [{ kind: "image", data: "data:image/png;base64," + "AAAA".repeat(90000), alt: "" }],
    Array.from({ length: 140 }, () => ({ kind: "text", text: "а".repeat(4000) })),
  ]) assert.throws(() => validateCalculator({ ...definition, layout: invalid }), /layout/u);
});

test("automatic groups keep independent inputs with the same caption and place shared inputs once", async () => {
  const { automaticCalculatorLayout, presentedCalculatorLayout } = await import("../dist/calculator-presentation.js");
  const calculator = {
    ...definition,
    parameters: [
      { id: "d1", label: "D", default: 10, locked: true },
      { id: "d2", label: "D", default: 20 },
      { id: "k", label: "K", default: 5 },
      { id: "unused", label: "D", default: 30 },
    ],
    formulas: [
      { id: "one", expression: { op: "add", args: [{ ref: "d1" }, { ref: "k" }] } },
      { id: "two", expression: { op: "add", args: [{ ref: "d2" }, { ref: "one" }] } },
    ],
    results: [{ id: "out", label: "Първи", ref: "one" }],
  };
  const expected = [
    { kind: "input", ref: "d1" }, { kind: "input", ref: "k" }, { kind: "result", ref: "out" },
    { kind: "input", ref: "d2" }, { kind: "input", ref: "unused" },
  ];
  assert.deepEqual(automaticCalculatorLayout(validateCalculator(calculator)), expected);
  const explicit = [{ kind: "input", ref: "d2" }, { kind: "result", ref: "formula:two" }];
  assert.deepEqual(presentedCalculatorLayout(validateCalculator({ ...calculator, layout: explicit })),
    [...explicit, expected[0], expected[1], expected[4]]);
  assert.deepEqual(automaticCalculatorLayout({ ...calculator, results: [{ ...calculator.results[0], hidden: true }] }),
    [expected[0], expected[3], expected[1], expected[4]]);
});


test("the public schema declares every implemented layout kind", async () => {
  const schema = JSON.parse(await readFile(new URL("../dist/formats/calculator-v1.schema.json", import.meta.url), "utf8"));
  const kinds = schema.$defs.layoutItem.oneOf.map(branch =>
    (branch.$ref ? schema.$defs[branch.$ref.split("/").at(-1)] : branch).properties.kind.const);
  assert.deepEqual(new Set(kinds), new Set([...layout.map(item => item.kind), "pdf", "diagram", "row"]));
});

test("structured rich text and a document without calculation results round-trip", () => {
  const note = { version: 1, children: [{ tag: "p", children: [{ tag: "strong", children: ["Монтаж"] }] }] };
  const doc = { name: "Инструкции", parameters: [], constants: [], tables: [], formulas: [], results: [],
    layout: [{ kind: "richText", content: note }, { kind: "table", rows: [["Детайл"], ["Рафт"]] }] };
  assert.deepEqual(decodeCalculators(encodeCalculators([doc])), [doc]);
  const invalid = { ...doc, layout: [{ kind: "richText", content: { version: 1, children: [{ tag: "script", children: [] }] } }] };
  assert.throws(() => encodeCalculators([invalid]), /layout/u);
});
