import { noteColors, noteTags, validateNote } from "./note-format.js";
import type { Note, NoteNode } from "./note-format.js";

type ElementNode = Exclude<NoteNode, string>;
type Color = typeof noteColors[number];
export const ink: Record<Color, string> = {
  default: "#000000", red: "#ad2020", green: "#206f42", blue: "#205cb4", orange: "#9b4900", yellow: "#765d00",
};
export const marks: Record<Exclude<Color, "default">, string> = {
  red: "#ffd9dc", green: "#d9f3dc", blue: "#dceaff", orange: "#ffe2c4", yellow: "#fff2aa",
};
const dropped = new Set(["script", "style", "iframe", "object", "embed", "template", "svg", "math", "form", "video", "audio", "canvas", "noscript"]);

function color(value: string, highlight: boolean): Color | undefined {
  const normalized = value.trim().toLowerCase();
  const token = normalized.match(/^var\(--note-(?:text|mark)-([a-z]+)\)$/u)?.[1];
  if (noteColors.includes(token as Color)) return token as Color;
  const named = ({ black: "default", red: "red", green: "green", blue: "blue", orange: "orange", yellow: "yellow" } as const);
  if (Object.hasOwn(named, normalized)) return named[normalized as keyof typeof named];
  const rgb = normalized.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*1)?\s*\)$/u);
  const hex = rgb ? "#" + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, "0")).join("") : normalized;
  const palette = highlight ? marks : ink;
  const matched = Object.entries(palette).find(([, candidate]) => candidate === hex)?.[0];
  const common = ({ "#ff0000": "red", "#008000": "green", "#0000ff": "blue", "#ffa500": "orange", "#ffff00": "yellow" } as const);
  return (matched ?? common[hex as keyof typeof common]) as Color | undefined;
}

export function readNoteDOM(container: ParentNode): Note {
  let count = 0;
  function collect(node: Node, depth: number, parent?: string): NoteNode[] {
    if (++count > 20_000 || depth > 32) throw new Error("Бележката е прекалено голяма.");
    if (node.nodeType === 3) return [node.textContent ?? ""];
    if (node.nodeType !== 1 || !(node instanceof HTMLElement)) return [];
    const source = node.localName;
    if (dropped.has(source)) return [];
    const mapped = ({ b: "strong", i: "em", strike: "s", del: "s", mark: "span", font: "span" } as const);
    const tag = mapped[source as keyof typeof mapped] ?? source;
    let children = tag === "br" ? [] : Array.from(node.childNodes).flatMap(child => collect(child, depth + 1, tag));
    const style = node.style;
    if (/^(bold|[6-9]00)$/u.test(style.fontWeight) && tag !== "strong") children = [{ tag: "strong", children }];
    if (/^(italic|oblique)/u.test(style.fontStyle) && tag !== "em") children = [{ tag: "em", children }];
    if (style.textDecoration.includes("underline") && tag !== "u") children = [{ tag: "u", children }];
    if (style.textDecoration.includes("line-through") && tag !== "s") children = [{ tag: "s", children }];
    const allowed = noteTags.includes(tag as ElementNode["tag"]);
    const output: ElementNode = { tag: allowed ? tag as ElementNode["tag"] : "span", children };
    const foreground = node.dataset.noteColor;
    const background = node.dataset.noteHighlight;
    output.color = noteColors.includes(foreground as Color) ? foreground as Color : color(style.color || node.getAttribute("color") || "", false);
    const highlight = noteColors.includes(background as Color) ? background as Color : color(style.backgroundColor || (source === "mark" ? "yellow" : ""), true);
    if (highlight && highlight !== "default") output.highlight = highlight;
    const size = node.dataset.noteSize;
    const font = node.getAttribute("size");
    const sizeToken = style.fontSize.match(/^var\(--note-size-(small|large|xlarge)\)$/u)?.[1];
    const pixels = /^\d+(?:\.\d+)?px$/u.test(style.fontSize) ? Number.parseFloat(style.fontSize) : 0;
    if (sizeToken) output.size = sizeToken as ElementNode["size"];
    else if (size === "small" || size === "large" || size === "xlarge") output.size = size;
    else if (font === "1" || font === "2" || (pixels > 0 && pixels < 15)) output.size = "small";
    else if (Number(font) >= 5 || pixels >= 24) output.size = "xlarge";
    else if (font === "4" || pixels >= 18) output.size = "large";
    if (output.tag === "ul" && node.hasAttribute("data-checklist")) output.checklist = true;
    if (output.tag === "li" && parent === "ul" && node.hasAttribute("data-checked")) output.checked = node.dataset.checked === "true";
    if (output.color === undefined) delete output.color;
    return output.tag === "span" && !output.color && !output.highlight && !output.size ? children : [output];
  }
  return validateNote({ version: 1, children: Array.from(container.childNodes).flatMap(node => collect(node, 1)) });
}

export function appendNote(container: ParentNode, note: Note): void {
  function render(node: NoteNode): Node {
    if (typeof node === "string") return document.createTextNode(node);
    const element = document.createElement(node.tag);
    if (node.color) element.style.color = `var(--note-text-${node.color})`;
    if (node.highlight) {
      element.style.backgroundColor = `var(--note-mark-${node.highlight})`;
      if (!node.color) element.style.color = "#242323";
    }
    if (node.size) element.style.fontSize = `var(--note-size-${node.size})`;
    if (node.checklist) element.dataset.checklist = "";
    if (node.checked !== undefined) element.dataset.checked = String(node.checked);
    element.append(...node.children.map(render));
    return element;
  }
  container.append(...validateNote(note).children.map(render));
}

export function cleanPastedHTML(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  const safe = document.createElement("div");
  appendNote(safe, readNoteDOM(template.content));
  return safe.innerHTML;
}
