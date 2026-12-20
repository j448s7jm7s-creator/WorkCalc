import { diagramLimits } from "./diagram-format.js";
import type { Binding, Diagram, DiagramCondition, DiagramNode } from "./diagram-format.js";

export type DiagramLookup = (ref: string) => number;
export type ViewBox = { x: number; y: number; width: number; height: number };
const svgNamespace = "http://www.w3.org/2000/svg";
const printNumber = new Intl.NumberFormat("bg", { maximumFractionDigits: 2 });
const symbolic = new Set(["ink", "muted", "surface", "red", "orange", "green", "blue", "yellow", "gray"]);
const paint = (value: string): string => symbolic.has(value) ? `var(--diagram-${value})` : value;
const pointText = (a: number, b: number): string => `${a},${b}`;

export function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K, attributes: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

export function shown(condition: DiagramCondition | undefined, read: DiagramLookup): boolean {
  return condition === undefined || read(condition.ref) === condition.equals;
}

const unavailable = Symbol("unavailable diagram geometry");
const overBudget = Symbol("diagram render limit");
const fallbackFrame = { x: 0, y: 0, width: 100, height: 75 };

export function diagramScene(diagram: Diagram, read: DiagramLookup) {
  const body = svgNode("g");
  let defs: SVGDefsElement | undefined;
  let localId = 0;
  let idPrefix: string | undefined;
  function resource(): string {
    idPrefix ??= `diagram-${crypto.randomUUID()}`;
    return `${idPrefix}-${++localId}`;
  }
  function define(node: SVGElement): void {
    defs ??= svgNode("defs");
    defs.append(node);
  }
  const texts: { label: SVGTextElement; px: number }[] = [];
  const markers = new Map<string, string>();
  const patterns = new Map<string, string>();
  let warning = "";
  let remaining = diagramLimits.expanded;
  function dimension(value: Binding | undefined, min = -diagramLimits.coordinate): number {
    const number = typeof value === "object" ? read(value.ref) : value ?? 0;
    if (!Number.isFinite(number) || number < min || number > diagramLimits.coordinate) throw unavailable;
    return number;
  }
  function repetitions(value: Binding): number {
    const count = dimension(value, 0);
    if (!Number.isInteger(count) || count > diagramLimits.repeats) throw unavailable;
    return count;
  }
  function translate(x: number, y: number): SVGGElement {
    return svgNode("g", { transform: `translate(${x} ${y})` });
  }
  function marker(color: string, start = false): string {
    const key = `${color}|${start}`;
    const saved = markers.get(key);
    if (saved) return saved;
    const id = resource();
    const arrow = svgNode("marker", {
      id, markerWidth: 7, markerHeight: 7, refX: 6, refY: 3, viewBox: "0 0 7 6",
      orient: start ? "auto-start-reverse" : "auto",
    });
    arrow.append(svgNode("path", { d: "M0 0 L6 3 L0 6 Z", fill: color, stroke: "none" }));
    define(arrow);
    markers.set(key, id);
    return id;
  }
  function pattern(fill: string, color: string): string {
    const key = `${fill}|${color}`;
    const saved = patterns.get(key);
    if (saved) return saved;
    const id = resource();
    // Relative repeat keeps the texture visible when the drawing is scaled to fit.
    const hatch = svgNode("pattern", { id, width: .12, height: .12, patternUnits: "objectBoundingBox",
      x: 0, y: 0, viewBox: "0 0 8 8" });
    hatch.append(svgNode("rect", { width: 8, height: 8, fill }));
    hatch.append(svgNode("path", { d: "M-2 2L2 -2 M0 8L8 0 M6 10L10 6",
      stroke: color, "stroke-width": .6, opacity: .8 }));
    define(hatch);
    patterns.set(key, id);
    return id;
  }
  function format(value: number, decimals: number | undefined): string {
    return decimals === undefined ? printNumber.format(value) : new Intl.NumberFormat("bg", {
      minimumFractionDigits: decimals, maximumFractionDigits: decimals,
    }).format(value);
  }
  function label(x: number, y: number, value: string, color: string, size = 13, align = "middle"): SVGTextElement {
    const node = svgNode("text", {
      x, y, fill: color, stroke: "none", "text-anchor": align, "dominant-baseline": "central", "font-size": 1,
    });
    node.textContent = value;
    texts.push({ label: node, px: size });
    return node;
  }
  function line(x1: number, y1: number, x2: number, y2: number): SVGLineElement {
    return svgNode("line", { x1, y1, x2, y2, "vector-effect": "non-scaling-stroke" });
  }
  function draw(node: DiagramNode): SVGElement | undefined {
    if (--remaining < 0) throw overBudget;
    if (!shown(node.when, read)) return;
    if (node.kind === "group") {
      const group = svgNode("g", { transform:
        `translate(${dimension(node.x)} ${dimension(node.y)}) rotate(${dimension(node.rotate)}) scale(${node.mirrorX ? -1 : 1} ${node.mirrorY ? -1 : 1})`,
      });
      children(node.children, group);
      return group;
    }
    if (node.kind === "repeat") {
      const group = svgNode("g");
      const count = repetitions(node.count);
      const dx = dimension(node.stepX), dy = dimension(node.stepY);
      for (let index = 0; index < count; index++) {
        const copy = translate(index * dx, index * dy);
        children(node.children, copy);
        group.append(copy);
      }
      return group;
    }
    if (node.kind === "stack") {
      const group = translate(dimension(node.x), dimension(node.y));
      const count = node.count === undefined ? node.items.length : repetitions(node.count);
      if (count > node.items.length) throw unavailable;
      const gap = dimension(node.gap, 0);
      let offset = 0;
      for (const item of node.items.slice(0, count)) {
        if (!shown(item.when, read)) continue;
        const size = dimension(item.size, 0);
        const row = node.axis === "x" ? translate(offset, 0) : translate(0, offset);
        children(item.children, row);
        group.append(row);
        offset += size + gap;
      }
      return group;
    }
    const stroke = paint(node.stroke ?? "ink");
    const fill = paint(node.fill ?? "none");
    const style = {
      stroke, fill: node.hatch ? `url(#${pattern(fill, stroke)})` : fill, opacity: node.opacity ?? 1,
      "stroke-width": node.strokeWidth ?? 1.4, "stroke-dasharray": node.dashed ? "6 4" : "none",
    };
    let shape: SVGElement;
    switch (node.kind) {
      case "rect": shape = svgNode("rect", {
        x: dimension(node.x), y: dimension(node.y), width: dimension(node.width, 0), height: dimension(node.height, 0),
        rx: dimension(node.radius, 0),
      }); break;
      case "circle": shape = svgNode("circle", {
        cx: dimension(node.x), cy: dimension(node.y), r: dimension(node.radius, 0),
      }); break;
      case "ellipse": shape = svgNode("ellipse", {
        cx: dimension(node.x), cy: dimension(node.y), rx: dimension(node.rx, 0), ry: dimension(node.ry, 0),
      }); break;
      case "polygon": shape = svgNode("polygon", {
        points: node.points.map(([x, y]) => pointText(dimension(x), dimension(y))).join(" "),
      }); break;
      case "hole": {
        const x = dimension(node.x), y = dimension(node.y), r = dimension(node.radius, 0);
        shape = svgNode("g");
        const ring = svgNode("circle", { cx: x, cy: y, r, "vector-effect": "non-scaling-stroke" });
        shape.append(ring, line(x - r * 1.4, y, x + r * 1.4, y), line(x, y - r * 1.4, x, y + r * 1.4));
        break;
      }
      case "text": {
        const display = typeof node.text === "string" ? node.text :
          `${node.text.prefix ?? ""}${format(dimension(node.text.value), node.text.decimals)}${node.text.suffix ?? ""}`;
        shape = label(dimension(node.x), dimension(node.y), display, paint(node.fill ?? node.stroke ?? "ink"), node.size, node.align);
        shape.setAttribute("opacity", String(style.opacity));
        return shape;
      }
      case "line": case "arrow":
        shape = line(dimension(node.from[0]), dimension(node.from[1]), dimension(node.to[0]), dimension(node.to[1]));
        if (node.kind === "arrow") shape.setAttribute("marker-end", `url(#${marker(stroke)})`);
        break;
      case "dimension": {
        const [x1, y1] = node.from.map(value => dimension(value));
        const [x2, y2] = node.to.map(value => dimension(value));
        const offset = dimension(node.offset);
        const horizontal = node.axis === "x";
        const measure = node.value === undefined ? Math.abs(horizontal ? x2 - x1 : y2 - y1) : dimension(node.value);
        const text = `${format(measure, node.decimals)}${node.unit === "" ? "" : ` ${node.unit ?? "мм"}`}`;
        shape = svgNode("g");
        const ordinate = (horizontal ? y1 : x1) + offset;
        const rule = horizontal ? line(x1, ordinate, x2, ordinate) : line(ordinate, y1, ordinate, y2);
        // An internal marker is generated for the given safe stroke color.
        const arrows = `url(#${marker(stroke, true)})`;
        rule.setAttribute("marker-start", arrows);
        rule.setAttribute("marker-end", arrows);
        const caption = horizontal ? label((x1 + x2) / 2, ordinate, text, stroke) : label(ordinate, (y1 + y2) / 2, text, stroke);
        caption.classList.add("diagram-dimension-label");
        if (horizontal) caption.setAttribute("dy", "-.65em");
        else {
          caption.setAttribute("dy", "-.65em");
          caption.setAttribute("transform", `rotate(-90 ${ordinate} ${(y1 + y2) / 2})`);
        }
        shape.append(
          horizontal ? line(x1, y1, x1, ordinate) : line(x1, y1, ordinate, y1),
          horizontal ? line(x2, y2, x2, ordinate) : line(x2, y2, ordinate, y2),
          rule, caption,
        );
        break;
      }
    }
    for (const [key, value] of Object.entries(style)) shape!.setAttribute(key, String(value));
    if (shape!.localName !== "g") shape!.setAttribute("vector-effect", "non-scaling-stroke");
    return shape;
  }
  function children(nodes: DiagramNode[], parent: SVGElement): void {
    for (const node of nodes) {
      try {
        const rendered = draw(node);
        if (rendered) parent.append(rendered);
      } catch (error) {
        if (error !== unavailable) throw error;
        warning = "Част от чертежа няма валидни размери или стойности.";
      }
    }
  }

  try { children(diagram.elements, body); }
  catch (error) {
    if (error !== overBudget) throw error;
    warning = "Чертежът надхвърля допустимия брой графични елементи.";
    body.replaceChildren();
    texts.length = 0;
  }
  let box: ViewBox | undefined;
  if (diagram.viewBox) {
    try {
      const { x, y, width, height } = diagram.viewBox;
      box = { x: dimension(x), y: dimension(y), width: dimension(width, 1), height: dimension(height, 1) };
    } catch (error) {
      if (error !== unavailable) throw error;
      warning ||= "Размерът на изгледа е невалиден. Използван е автоматичен мащаб.";
    }
  }
  return { body, defs, texts, box, warning };
}

export function autoDiagramBox(body: SVGGraphicsElement): ViewBox {
  const measured = body.getBBox();
  const extent = Math.max(measured.width, measured.height);
  if (!extent || !Number.isFinite(extent)) {
    return { ...fallbackFrame, x: (measured.x || 0) - 50, y: (measured.y || 0) - 37.5 };
  }
  const pad = Math.max(2, extent * .14);
  return { x: measured.x - pad, y: measured.y - pad, width: measured.width + pad * 2, height: measured.height + pad * 2 };
}
