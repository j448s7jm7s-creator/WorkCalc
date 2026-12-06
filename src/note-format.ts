export const noteTags = ["p", "div", "br", "h1", "h2", "h3", "ul", "ol", "li", "strong", "em", "u", "s", "span"] as const;
export const noteColors = ["default", "red", "green", "blue", "orange", "yellow"] as const;
type Tag = typeof noteTags[number];
type Color = typeof noteColors[number];
export type NoteNode = string | {
  tag: Tag;
  children: NoteNode[];
  color?: Color;
  highlight?: Exclude<Color, "default">;
  size?: "small" | "large" | "xlarge";
  checklist?: true;
  checked?: boolean;
};
export type Note = { version: 1; children: NoteNode[] };
export const emptyNote: Note = { version: 1, children: [] };

export function validateNote(value: unknown): Note {
  const fail = (): never => { throw new Error("Невалиден формат или прекалено голяма бележка."); };
  const root = value as Note;
  if (!root || root.version !== 1 || !Array.isArray(root.children) ||
    Object.keys(root).some(key => key !== "version" && key !== "children")) fail();
  let count = 0;
  let length = 0;
  const walk = (child: NoteNode, depth: number, parent?: Tag): void => {
    if (++count > 20_000 || depth > 32) fail();
    if (typeof child === "string") {
      length += child.length;
      if (length > 1_000_000) fail();
      return;
    }
    if (!child || !noteTags.includes(child.tag) || !Array.isArray(child.children) ||
      Object.keys(child).some(key => !["tag", "children", "color", "highlight", "size", "checklist", "checked"].includes(key))) fail();
    if (child.tag === "br" && child.children.length) fail();
    if (child.color !== undefined && !noteColors.includes(child.color)) fail();
    if (child.highlight !== undefined && (!noteColors.includes(child.highlight) || String(child.highlight) === "default")) fail();
    if (child.size !== undefined && !["small", "large", "xlarge"].includes(child.size)) fail();
    if (child.checklist !== undefined && (child.tag !== "ul" || child.checklist !== true)) fail();
    if (child.checked !== undefined && (child.tag !== "li" || parent !== "ul" || typeof child.checked !== "boolean")) fail();
    for (const nested of child.children) walk(nested, depth + 1, child.tag);
  };
  for (const child of root.children) walk(child, 1);
  return root;
}

const blocks = new Set<Tag>(["div", "p", "h1", "h2", "h3", "li", "ul", "ol", "br"]);
export function noteText(note: Note): string {
  const parts: string[] = [];
  function visit(node: NoteNode): void {
    if (typeof node === "string") { parts.push(node); return; }
    if (blocks.has(node.tag)) parts.push("\n");
    node.children.forEach(visit);
    if (blocks.has(node.tag)) parts.push("\n");
  }
  note.children.forEach(visit);
  return parts.join("").replace(/\n+/gu, "\n").trim();
}
