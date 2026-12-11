import { documentColors } from "./document-style.js";
import type { Calculator } from "./calculator.js";

export type Tag = { name: string; color: string };
export const customTagColor = /^#[0-9a-f]{6}$/iu;
export type LibraryTags = { tags: Tag[]; assignments: Record<string, string[]> };
export const tagKey = (name: string) => name.trim().normalize("NFC").toLocaleLowerCase("bg");
export const tagsKey = "workcalc:tags";
export const presentationPrefix = "workcalc:presentation:";
export const presentationKey = (id: string) => presentationPrefix + id;
export function emptyTags(): LibraryTags { return { tags: [], assignments: {} }; }

export function validTag(value: unknown): value is Tag {
  const item = value as Tag;
  return !!item && typeof item === "object" && Object.keys(item).length === 2 &&
    typeof item.name === "string" && !!item.name.trim() && item.name.length <= 60 &&
    !/[\u0000-\u001f]/u.test(item.name) && (documentColors.some(color => color === item.color) || (typeof item.color === "string" && customTagColor.test(item.color)));
}

export function assignImportedTags(state: LibraryTags, id: string, tags: Tag[]): void {
  if (!tags.length) return;
  for (const tag of tags) if (!state.tags.some(existing => tagKey(existing.name) === tagKey(tag.name))) {
    state.tags.push({ name: tag.name.trim(), color: tag.color });
  }
  state.assignments[id] = [...new Set(tags.map(tag => tagKey(tag.name)))];
}

export function matchesTags(state: LibraryTags, id: string, selected: ReadonlySet<string>): boolean {
  const assigned = state.assignments[id] ?? [];
  return [...selected].every(key => assigned.includes(key));
}

export function splitPresentation(definition: Calculator) {
  const { tags, ...plain } = definition;
  const inputs = definition.parameters.flatMap(({ id, style }) => style ? [{ id, style }] : []);
  const results = definition.results.flatMap(({ id, labelStyle, valueStyle }) =>
    labelStyle || valueStyle ? [{ id, ...(labelStyle ? { labelStyle } : {}), ...(valueStyle ? { valueStyle } : {}) }] : []);
  const blocks = definition.layout?.flatMap(item =>
    "text" in item && item.kind !== "link" ? [{ kind: item.kind, text: item.text, style: item.style }] : []) ?? [];
  plain.parameters = definition.parameters.map(({ style, ...item }) => item);
  plain.results = definition.results.map(({ labelStyle, valueStyle, ...item }) => item);
  if (definition.layout) plain.layout = definition.layout.map(item => {
    if (!("style" in item)) return item;
    const { style, ...block } = item;
    return block;
  });
  return { plain, tags, presentation: inputs.length || results.length || blocks.some(block => block.style) ? { inputs, results, blocks } : undefined };
}

export type Presentation = NonNullable<ReturnType<typeof splitPresentation>["presentation"]>;
export function attachPresentation(plain: Calculator, presentation?: Presentation): Calculator {
  if (!presentation) return plain;
  const blocks = [...presentation.blocks];
  return {
    ...plain,
    parameters: plain.parameters.map(item => {
      const match = presentation.inputs.find(row => row.id === item.id);
      return match ? { ...item, style: match.style } : item;
    }),
    results: plain.results.map(item => {
      const match = presentation.results.find(row => row.id === item.id);
      return match ? { ...item, ...match } : item;
    }),
    ...(plain.layout ? { layout: plain.layout.map(item => {
      if (!("text" in item) || item.kind === "link") return item;
      const index = blocks.findIndex(block => block.kind === item.kind && block.text === item.text);
      const style = index < 0 ? undefined : blocks.splice(index, 1)[0].style;
      return style ? { ...item, style } : item;
    }) } : {}),
  };
}
