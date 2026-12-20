export type Binding = number | { ref: string };
export type DiagramCondition = { ref: string; equals: number };
type Point = [Binding, Binding];
type Label = string | { value: Binding; prefix?: string; suffix?: string; decimals?: number };
type DrawStyle = {
  stroke?: string; fill?: string; strokeWidth?: number; opacity?: number; dashed?: boolean; hatch?: boolean;
};
type Positioned = { x: Binding; y: Binding };
type Segment = { from: Point; to: Point };
type Primitive =
  | ({ kind: "rect"; width: Binding; height: Binding; radius?: Binding } & Positioned)
  | ({ kind: "circle" | "hole"; radius: Binding } & Positioned)
  | ({ kind: "ellipse"; rx: Binding; ry: Binding } & Positioned)
  | ({ kind: "line" | "arrow" } & Segment)
  | ({ kind: "polygon"; points: Point[] })
  | ({ kind: "text"; text: Label; size?: number; align?: "start" | "middle" | "end" } & Positioned)
  | ({ kind: "dimension"; axis: "x" | "y"; offset: Binding; value?: Binding; decimals?: number; unit?: string } & Segment);
export type DiagramNode =
  | (Primitive & DrawStyle & { when?: DiagramCondition })
  | ({ kind: "group"; children: DiagramNode[]; x?: Binding; y?: Binding; rotate?: Binding; mirrorX?: boolean; mirrorY?: boolean; when?: DiagramCondition })
  | ({ kind: "repeat"; count: Binding; stepX?: Binding; stepY?: Binding; children: DiagramNode[]; when?: DiagramCondition })
  | ({ kind: "stack"; axis: "x" | "y"; x?: Binding; y?: Binding; gap?: Binding; count?: Binding;
    items: { size: Binding; when?: DiagramCondition; children: DiagramNode[] }[]; when?: DiagramCondition });
export type Diagram = {
  kind: "diagram"; title: string; description?: string; when?: DiagramCondition; elements: DiagramNode[];
  viewBox?: { x?: Binding; y?: Binding; width: Binding; height: Binding };
};

export const diagramLimits = {
  diagrams: 8, nodes: 200, depth: 8, repeats: 40, expanded: 480, coordinate: 1_000_000, bytes: 48 * 1024,
};
export const diagramColors = [
  "ink", "muted", "surface", "none", "red", "orange", "green", "blue", "yellow", "gray", "black", "white",
] as const;
const color = /^[#][0-9a-f]{6}$/iu;
const colorNames = new Set<string>(diagramColors);
const keys = {
  rect: ["x", "y", "width", "height"], circle: ["x", "y", "radius"], hole: ["x", "y", "radius"],
  ellipse: ["x", "y", "rx", "ry"], line: ["from", "to"], arrow: ["from", "to"], polygon: ["points"],
  text: ["x", "y", "text"], dimension: ["axis", "from", "to", "offset"], group: ["children"],
  repeat: ["count", "children"], stack: ["axis", "items"],
} as const;
const styleKeys = ["stroke", "fill", "strokeWidth", "opacity", "dashed", "hatch"];
const optional = {
  rect: ["radius"], text: ["size", "align"], dimension: ["value", "decimals", "unit"],
  group: ["x", "y", "rotate", "mirrorX", "mirrorY"], repeat: ["stepX", "stepY"], stack: ["x", "y", "count", "gap"],
} as const;
const encoder = new TextEncoder();
const refId = /^[A-Za-z][A-Za-z0-9_]{0,47}$/u;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function has(value: unknown, required: readonly string[], extra: readonly string[] = []): value is Record<string, unknown> {
  return record(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || extra.includes(key));
}
function numeric(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}
function text(value: unknown, length: number, blank = true): value is string {
  return typeof value === "string" && Array.from(value).length <= length && (blank || !!value.trim());
}
function array(value: unknown, min: number, max: number): value is unknown[] {
  return Array.isArray(value) && value.length >= min && value.length <= max;
}

export function diagramSources(calculator: {
  parameters: { id: string }[]; constants: { id: string }[]; formulas: { id: string }[]; results: { id: string }[];
}): Set<string> {
  return new Set([...calculator.parameters, ...calculator.constants, ...calculator.formulas, ...calculator.results].map(({ id }) => id));
}

/** Accept only numeric bindings and data passed to known SVG attributes. */
export function validDiagram(value: unknown, sources: ReadonlySet<string>): value is Diagram {
  const ref = (id: unknown): id is string => typeof id === "string" && refId.test(id) && sources.has(id);
  const binding = (source: unknown, min = -diagramLimits.coordinate, max = diagramLimits.coordinate): boolean =>
    numeric(source, min, max) || (has(source, ["ref"]) && ref(source.ref));
  const when = (condition: unknown): boolean =>
    has(condition, ["ref", "equals"]) && ref(condition.ref) && typeof condition.equals === "number" && Number.isFinite(condition.equals);
  const label = (source: unknown): boolean => text(source, 200) ||
    (has(source, ["value"], ["prefix", "suffix", "decimals"]) && binding(source.value) &&
      (source.prefix === undefined || text(source.prefix, 60)) && (source.suffix === undefined || text(source.suffix, 60)) &&
      (source.decimals === undefined || (numeric(source.decimals, 0, 6) && Number.isInteger(source.decimals))));
  const point = (source: unknown): boolean => array(source, 2, 2) && source.every(value => binding(value));
  const axis = (value: unknown) => value === "x" || value === "y";
  const count = (value: unknown) => binding(value, 0, diagramLimits.repeats) && (typeof value !== "number" || Number.isInteger(value));
  const boolean = (value: unknown) => typeof value === "boolean";
  const paint = (value: unknown) => typeof value === "string" && (colorNames.has(value) || color.test(value));
  let nodes = 0;
  function list(value: unknown, depth: number): boolean {
    return depth <= diagramLimits.depth && array(value, 1, diagramLimits.nodes) && value.every(item => node(item, depth));
  }
  function node(value: unknown, depth: number): boolean {
    if (++nodes > diagramLimits.nodes || !record(value) || typeof value.kind !== "string" || !Object.hasOwn(keys, value.kind)) return false;
    const kind = value.kind as keyof typeof keys;
    const primitive = kind !== "stack" && kind !== "repeat" && kind !== "group";
    const extras = Object.hasOwn(optional, kind) ? optional[kind as keyof typeof optional] : [];
    if (!has(value, ["kind", ...keys[kind]], ["when", ...(primitive ? styleKeys : []), ...extras])) return false;
    if (value.when !== undefined && !when(value.when)) return false;
    if (["x", "y", "rotate", "stepX", "stepY", "offset", "value"].some(key =>
      value[key] !== undefined && !binding(value[key]))) return false;
    if (["width", "height", "radius", "rx", "ry", "gap"].some(key =>
      value[key] !== undefined && !binding(value[key], 0))) return false;
    if (primitive && (
      (value.stroke !== undefined && !paint(value.stroke)) || (value.fill !== undefined && !paint(value.fill)) ||
      (value.strokeWidth !== undefined && !numeric(value.strokeWidth, 0, 12)) ||
      (value.opacity !== undefined && !numeric(value.opacity, 0, 1)) ||
      (value.dashed !== undefined && !boolean(value.dashed)) || (value.hatch !== undefined && !boolean(value.hatch))
    )) return false;
    switch (kind) {
      case "rect": case "circle": case "ellipse": case "hole": return true;
      case "line": case "arrow": return point(value.from) && point(value.to);
      case "polygon": return array(value.points, 3, 32) && value.points.every(point);
      case "text": return label(value.text) &&
        (value.align === undefined || value.align === "start" || value.align === "middle" || value.align === "end") &&
        (value.size === undefined || numeric(value.size, 11, 28));
      case "dimension": return axis(value.axis) && point(value.from) && point(value.to) &&
        (value.unit === undefined || text(value.unit, 12)) &&
        (value.decimals === undefined || (numeric(value.decimals, 0, 6) && Number.isInteger(value.decimals)));
      case "group": return (value.mirrorX === undefined || boolean(value.mirrorX)) &&
        (value.mirrorY === undefined || boolean(value.mirrorY)) && list(value.children, depth + 1);
      case "repeat": return count(value.count) && list(value.children, depth + 1);
      case "stack": return axis(value.axis) && (value.count === undefined || count(value.count)) &&
        array(value.items, 1, diagramLimits.repeats) && value.items.every(item =>
          has(item, ["size", "children"], ["when"]) && binding(item.size, 0) &&
          (item.when === undefined || when(item.when)) && list(item.children, depth + 1));
    }
  }

  return has(value, ["kind", "title", "elements"], ["when", "description", "viewBox"]) && value.kind === "diagram" &&
    text(value.title, 120, false) && (value.description === undefined || text(value.description, 400)) &&
    (value.when === undefined || when(value.when)) &&
    (value.viewBox === undefined || (
      has(value.viewBox, ["width", "height"], ["x", "y"]) &&
      binding(value.viewBox.width, 1) && binding(value.viewBox.height, 1) &&
      (value.viewBox.x === undefined || binding(value.viewBox.x)) &&
      (value.viewBox.y === undefined || binding(value.viewBox.y))
    )) && list(value.elements, 1) && encoder.encode(JSON.stringify(value)).length <= diagramLimits.bytes;
}
