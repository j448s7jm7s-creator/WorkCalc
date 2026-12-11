import { documentColors } from "./document-style.js";
import { customTagColor, tagKey, validTag } from "./library-tags.js";
import type { LibraryTags } from "./library-tags.js";

function colorPicker(caption: string, value = "default") {
  const palette = document.createElement("select");
  palette.setAttribute("aria-label", caption);
  for (const color of documentColors) palette.add(new Option(colorNames[color], color));
  palette.add(new Option("Друг цвят", "custom"));
  const custom = document.createElement("input");
  custom.type = "color";
  custom.className = "tag-custom-color";
  custom.setAttribute("aria-label", caption + " · друг");
  const isCustom = customTagColor.test(value);
  palette.value = isCustom ? "custom" : value;
  custom.value = isCustom ? value : "#63738a";
  const update = () => { custom.hidden = palette.value !== "custom"; };
  palette.onchange = update;
  update();
  return { palette, custom, value: () => palette.value === "custom" ? custom.value : palette.value };
}

export function paintTag(chip: HTMLElement, color: string): void {
  if (!customTagColor.test(color)) { chip.dataset.color = color; return; }
  const [red, green, blue] = [1, 3, 5].map(index => {
    const channel = parseInt(color.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  chip.style.backgroundColor = color;
  chip.style.color = luminance > 0.179 ? "#000" : "#fff";
}

export function tagEditor(root: HTMLElement, state: LibraryTags, documentId?: string): () => LibraryTags {
  const rows = state.tags.map(tag => {
    const row = document.createElement("fieldset");
    const name = document.createElement("input");
    const color = colorPicker("Цвят", tag.color);
    const assigned = document.createElement("input");
    const deleted = document.createElement("input");
    name.value = tag.name;
    name.maxLength = 60;
    name.setAttribute("aria-label", "Име на таг");
    assigned.type = deleted.type = "checkbox";
    assigned.checked = documentId !== undefined && (state.assignments[documentId] ?? []).includes(tagKey(tag.name));
    row.append(name, color.palette, color.custom);
    if (documentId) row.append(withLabel("Присвои", assigned));
    row.append(withLabel("Изтрий тага", deleted));
    root.append(row);
    return { name, color, assigned, deleted, previous: tagKey(tag.name) };
  });
  const create = document.createElement("input");
  create.placeholder = "Име на нов таг";
  create.setAttribute("aria-label", "Име на нов таг");
  create.maxLength = 60;
  const color = colorPicker("Цвят на нов таг");
  root.append(create, color.palette, color.custom);
  return () => {
    const changes = new Map<string, string>();
    const tags: LibraryTags["tags"] = [];
    const selected = new Set<string>();
    function add(name: string, value: string): string {
      const tag = { name: name.trim(), color: value };
      if (!validTag(tag)) throw new Error("Въведете валидно име на таг.");
      const key = tagKey(name);
      if (tags.some(existing => tagKey(existing.name) === key)) throw new Error("Таг с това име вече съществува.");
      tags.push(tag);
      return key;
    }
    for (const row of rows) {
      if (row.deleted.checked) continue;
      const key = add(row.name.value, row.color.value());
      changes.set(row.previous, key);
      if (row.assigned.checked) selected.add(key);
    }
    if (create.value.trim()) {
      const key = add(create.value, color.value());
      if (documentId) selected.add(key);
    }
    const assignments: LibraryTags["assignments"] = {};
    for (const [id, keys] of Object.entries(state.assignments)) {
      const next = keys.flatMap(key => changes.has(key) ? [changes.get(key)!] : []);
      if (next.length) assignments[id] = next;
    }
    if (documentId) {
      if (selected.size) assignments[documentId] = [...selected];
      else delete assignments[documentId];
    }
    return { tags, assignments };
  };
}

export const colorNames = {
  default: "Системен", gray: "Сиво", yellow: "Жълто", green: "Зелено",
  orange: "Оранжево", red: "Червено", blue: "Синьо",
};

export function withLabel(text: string, input: HTMLElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.append(input, text);
  return label;
}
