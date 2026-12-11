import { documentColors } from "./document-style.js";
import type { DocumentStyle } from "./document-style.js";
import { colorNames } from "./tag-ui.js";

export function showStyle(element: HTMLElement, style?: DocumentStyle): void {
  for (const [key, value] of Object.entries({
    color: style?.color, highlight: style?.highlight, size: style?.size,
    bold: style?.bold, italic: style?.italic, underline: style?.underline,
  })) {
    if (value) element.setAttribute(`data-style-${key}`, String(value));
    else element.removeAttribute(`data-style-${key}`);
  }
}

export function styleEditor(title: string, value: DocumentStyle | undefined, change: (style?: DocumentStyle) => void): HTMLElement {
  const panel = document.createElement("details");
  panel.className = "document-style-controls";
  const summary = document.createElement("summary");
  summary.textContent = title;
  panel.append(summary);
  const style = { ...value };
  function update(): void { change(Object.keys(style).length ? { ...style } : undefined); }
  const resets: (() => void)[] = [];
  function select(key: "color" | "highlight" | "size", caption: string, choices: readonly (readonly [string, string])[]): void {
    const label = document.createElement("label");
    label.textContent = caption;
    const field = document.createElement("select");
    field.setAttribute("aria-label", caption);
    field.add(new Option("Стандартен", ""));
    for (const [id, name] of choices) field.add(new Option(name, id));
    field.value = style[key] ?? "";
    field.onchange = () => {
      if (field.value) Object.assign(style, { [key]: field.value });
      else delete style[key];
      update();
    };
    resets.push(() => { field.value = ""; });
    label.append(field);
    panel.append(label);
  }
  const palette = documentColors.filter(color => color !== "default").map(color => [color, colorNames[color]] as const);
  select("color", "Цвят на текста", palette);
  select("highlight", "Маркер", palette);
  select("size", "Размер", [["small", "Малък"], ["large", "Голям"], ["xlarge", "Много голям"]]);
  for (const [key, caption] of [["bold", "Удебеляване"], ["italic", "Курсив"], ["underline", "Подчертаване"]] as const) {
    const label = document.createElement("label");
    const field = document.createElement("input");
    field.type = "checkbox";
    field.checked = style[key] === true;
    field.onchange = () => {
      if (field.checked) style[key] = true;
      else delete style[key];
      update();
    };
    label.append(field, caption);
    panel.append(label);
    resets.push(() => { field.checked = false; });
  }
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "Стандартно форматиране";
  reset.onclick = () => {
    resets.forEach(clear => clear());
    for (const key of Object.keys(style) as (keyof DocumentStyle)[]) delete style[key];
    update();
  };
  panel.append(reset);
  return panel;
}
