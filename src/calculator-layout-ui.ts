import { editCombinedResult } from "./combined-result-ui.js";
import { freshFormulaId } from "./formula-builder.js";
import { showStyle, styleEditor } from "./document-style-ui.js";
import { appendNote } from "./note-dom.js";
import { validateNote } from "./note-format.js";
import { presentedCalculatorLayout } from "./calculator-presentation.js";
import { displayCaption, resultDescription } from "./calculator-display.js";
import { calculatorAssetBlob, decodeCalculatorAsset, rasterBlob } from "./calculator-images.js";
import { calculatorOutputs, layoutLeaves, safeLayoutLink, validateLayout } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";
import { CalculatorError } from "./calculator.js";
import type { Calculator } from "./calculator.js";
import { diagramSources, validDiagram } from "./diagram-format.js";
import { watchPinch } from "./pinch-zoom.js";

const contentLabels = {
  section: "Секция", subtitle: "Подзаглавие", text: "Пояснение", richText: "Форматиран текст",
  table: "Таблица", link: "Връзка", divider: "Разделител", image: "Изображение", pdf: "PDF документ",
  diagram: "Технически чертеж", resultHeading: "Заглавие на резултати", row: "Хоризонтален ред",
} as const;

function showImage(source: Blob | string, alt: string): void {
  const dialog = document.createElement("dialog");
  dialog.className = "calculator-image-dialog";
  dialog.setAttribute("aria-label", alt || "Изображение на калкулатора");
  const controls = document.createElement("div");
  const viewport = document.createElement("div");
  viewport.className = "calculator-image-viewport";
  const image = document.createElement("img");
  image.alt = alt;
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  let fitWidth = 0;
  let ratio = 1;
  let scale = 1;
  const zoom = button("Действителен размер", () => {
    resize(scale === 1 ? image.naturalWidth / fitWidth : 1);
  });
  zoom.disabled = true;
  function resize(next: number): void {
    if (!fitWidth) return;
    scale = Math.max(1, Math.min(Math.max(8, image.naturalWidth / fitWidth), next));
    image.style.width = `${fitWidth * scale}px`;
    image.style.height = `${fitWidth * scale / ratio}px`;
    if (scale === 1) viewport.scrollTo(0, 0);
    const label = scale > 1 ? "Побери на екрана" : "Действителен размер";
    zoom.textContent = label;
    zoom.setAttribute("aria-label", label);
  }
  image.addEventListener("load", () => {
    if (!image.naturalWidth || !image.naturalHeight) return;
    ratio = image.naturalWidth / image.naturalHeight;
    fitWidth = Math.min(image.naturalWidth, viewport.clientWidth, viewport.clientHeight * ratio);
    resize(1);
    zoom.disabled = fitWidth >= image.naturalWidth;
  }, { once: true });
  watchPinch(viewport, (factor, from, to) => {
    const before = image.getBoundingClientRect();
    resize(scale * factor);
    if (scale === 1 || !before.width) return;
    const after = image.getBoundingClientRect();
    viewport.scrollBy(after.left + (from.x - before.left) * after.width / before.width - to.x,
      after.top + (from.y - before.top) * after.height / before.height - to.y);
  });
  controls.append(zoom, button("Затвори", () => dialog.close()));
  viewport.append(image);
  dialog.append(controls, viewport);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    if (typeof source !== "string") URL.revokeObjectURL(url);
    dialog.remove();
  }, { once: true });
  dialog.showModal();
  image.src = url;
}

function externalLink(link: HTMLAnchorElement, href: string): void {
  if (!safeLayoutLink(href)) return;
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

const richTextTags = new Set([
  "p", "div", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "s", "del",
  "sub", "sup", "mark", "span", "ul", "ol", "li", "dl", "dt", "dd", "blockquote", "pre", "code", "a",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
]);
const omittedTags = new Set(["script", "style", "iframe", "object", "embed", "template", "svg", "math", "form", "noscript"]);

function appendRichText(container: HTMLElement, html: string): void {
  // Template content stays inert. Only reconstructed text and allowlisted elements reach the document.
  const template = document.createElement("template");
  template.innerHTML = html;
  const pending = Array.from(template.content.childNodes, node => ({ node, parent: container })).reverse();
  while (pending.length) {
    const { node, parent } = pending.pop()!;
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent ?? ""));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const source = node as Element;
    const tag = source.localName;
    if (omittedTags.has(tag)) continue;
    let destination = parent;
    if (richTextTags.has(tag)) {
      destination = document.createElement(tag);
      if (destination instanceof HTMLAnchorElement) externalLink(destination, source.getAttribute("href") ?? "");
      parent.append(destination);
    }
    for (let child = source.lastChild; child; child = child.previousSibling) pending.push({ node: child, parent: destination });
  }
}

function renderTable(item: Extract<LayoutItem, { kind: "table" }>): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "calculator-layout-table";
  const table = document.createElement("table");
  if (item.caption) table.createCaption().textContent = item.caption;
  const [first, ...remaining] = item.rows;
  const headers = item.headers ?? first;
  if (headers) {
    const header = table.createTHead().insertRow();
    for (const text of headers) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = String(text);
      header.append(cell);
    }
  }
  const body = table.createTBody();
  for (const data of item.headers ? item.rows : remaining) {
    const row = body.insertRow();
    for (const cell of data) row.insertCell().textContent = String(cell);
  }
  wrapper.append(table);
  return wrapper;
}

export function layoutContent(
  item: Exclude<LayoutItem, { ref: string } | { kind: "row" }>, images: ReadonlyMap<string, Blob>, enlarge = false,
  report: (error: unknown) => void = () => {},
): HTMLElement {
  if (item.kind === "pdf") {
    const source = item.assetId ? images.get(item.assetId) : item.data;
    const open = button(item.name, () => {
      if (!source) return;
      void import("./viewer.js").then(({ showEmbeddedPDF }) =>
        showEmbeddedPDF(item.name, typeof source === "string" ? decodeCalculatorAsset(source) : source),
      ).catch(report);
    });
    open.classList.add("calculator-pdf-attachment");
    open.disabled = !source;
    if (!source) open.textContent = `${item.name} — файлът липсва`;
    return open;
  }
  if (item.kind === "image") {
    const source = item.data ?? images.get(item.assetId!);
    if (!source) {
      const unavailable = document.createElement("p");
      unavailable.textContent = "Изображението липсва.";
      return unavailable;
    }
    const image = document.createElement("img");
    image.className = "calculator-layout-image";
    image.alt = item.alt;
    image.decoding = "async";
    const url = typeof source === "string" ? source : URL.createObjectURL(source);
    if (typeof source !== "string") {
      const release = () => URL.revokeObjectURL(url);
      image.addEventListener("load", release, { once: true });
      image.addEventListener("error", release, { once: true });
    }
    image.src = url;
    if (!enlarge) return image;
    const open = button(item.alt ? `Увеличи изображението · ${item.alt}` : "Увеличи изображението", () => showImage(source, item.alt), "");
    open.className = "calculator-layout-image-button";
    open.append(image);
    return open;
  }
  if (item.kind === "table") return renderTable(item);
  if (item.kind === "link") {
    const link = document.createElement("a");
    link.className = "calculator-layout-link";
    link.textContent = item.text ?? item.label ?? "";
    externalLink(link, item.href ?? item.url ?? "");
    return link;
  }
  const element = document.createElement(
    item.kind === "section" ? "h4" : item.kind === "subtitle" || item.kind === "resultHeading" ? "h5" :
      item.kind === "divider" ? "hr" : item.kind === "richText" ? "div" : "p",
  );
  element.className = `calculator-layout-${item.kind}`;
  if ("text" in item) {
    element.textContent = item.text;
    if ("style" in item) showStyle(element, item.style);
  }
  if (item.kind === "richText") {
    if (item.content) appendNote(element, item.content);
    else appendRichText(element, item.html!);
  }
  return element;
}

function button(label: string, handler: () => void, symbol = label): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "button";
  element.textContent = symbol;
  element.setAttribute("aria-label", label);
  element.onclick = handler;
  return element;
}

export function editCalculatorLayout(
  definition: Calculator, previous: LayoutItem[] | undefined, report: (error: unknown) => void, images: Map<string, Blob>,
) {
  const items = presentedCalculatorLayout({ ...definition, layout: previous }).map(item => ({ ...item }));
  const fields = new Map([
    ...definition.parameters.map(field => [field.id, displayCaption(field.label, field.abbreviation)] as const),
    ...definition.constants.map(field => [field.id, field.id] as const),
  ]);
  const results = new Map(calculatorOutputs(definition).filter(result => !result.hidden).map((result, index) =>
    [result.id, resultDescription(result.label) || `Резултат ${index + 1}`] as const));
  const combined = structuredClone(definition.results.filter(row => row.combined));
  const sources: [string, string][] = [
    ...fields,
    ...definition.formulas.map(({ id }): [string, string] => [id, `Формула · ${id}`]),
  ];
  const root = document.createElement("section");
  root.className = "calculator-layout-editor";
  const heading = document.createElement("h3");
  heading.textContent = "Подредба на калкулатора";
  const list = document.createElement("ol");
  list.setAttribute("aria-label", "Подредба на елементите");
  const add = document.createElement("details");
  const summary = document.createElement("summary");
  summary.className = "button";
  summary.textContent = "Добави елемент";
  const options = document.createElement("div");
  options.className = "calculator-layout-controls";
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";
  picker.hidden = true;
  const pdfPicker = document.createElement("input");
  pdfPicker.type = "file";
  pdfPicker.accept = "application/pdf,.pdf";
  pdfPicker.hidden = true;
  let reading = false;
  let pdfReplacement: Extract<LayoutItem, { kind: "pdf" }> | undefined;
  let replacement: Extract<LayoutItem, { kind: "image" }> | undefined;
  const tableDrafts = new WeakMap<LayoutItem, string>();
  const diagramDrafts = new WeakMap<LayoutItem, string>();
  const rowDrafts = new WeakMap<LayoutItem, string>();
  const graphicsSources = diagramSources(definition);
  const noteDrafts = new WeakMap<LayoutItem, string>();
  const referenceOptions: { kind: "input" | "result" | "formula"; ref: string; control: HTMLButtonElement }[] = [];

  function editorField(label: string, value: string, change: (value: string) => void, multiline = false): HTMLElement {
    const field = multiline ? document.createElement("textarea") : document.createElement("input");
    field.setAttribute("aria-label", label);
    field.placeholder = label;
    field.value = value;
    field.oninput = () => change(field.value);
    return field;
  }

  function render(focusIndex?: number, focusControl = "primary"): void {
    list.replaceChildren();
    const placed = layoutLeaves(items);
    for (const { kind, ref, control } of referenceOptions) {
      control.disabled = placed.some(item => item.kind === kind && item.ref === ref);
    }
    for (const [index, item] of items.entries()) {
      const row = document.createElement("li");
      const title = document.createElement("strong");
      if (item.kind === "input") title.textContent = fields.get(item.ref) || "Число";
      else if (item.kind === "result") title.textContent = results.get(item.ref) || "Резултат";
      else if (item.kind === "formula") title.textContent = `Формула · ${item.ref}`;
      else if (!("ref" in item)) title.textContent = contentLabels[item.kind];
      row.dataset.kind = item.kind;
      const combinedResult = item.kind === "result" ? combined.find(result => result.id === item.ref) : undefined;
      if (combinedResult) title.textContent = "Комбиниран резултат";
      row.append(title);
      if (combinedResult) row.append(editCombinedResult(combinedResult, sources, button));
      if (item.kind === "richText") {
        const field = item.content
          ? editorField("Структуриран форматиран текст (JSON)", noteDrafts.get(item) ?? JSON.stringify(item.content, null, 2),
            value => { noteDrafts.set(item, value); }, true)
          : editorField("HTML на форматирания текст", item.html!, value => { item.html = value; }, true);
        field.dataset.control = "primary";
        row.append(field);
      } else if (item.kind === "link") {
        const caption = editorField("Текст на връзката", item.text ?? item.label ?? "", value => {
          if (item.label !== undefined) item.label = value;
          else item.text = value;
        });
        caption.dataset.control = "primary";
        row.append(caption, editorField("Адрес на връзката", item.href ?? item.url ?? "", value => {
          if (item.url !== undefined) item.url = value;
          else item.href = value;
        }));
      } else if (item.kind === "table") {
        const { headers, rows, caption } = item;
        const field = editorField("Таблица (JSON)", tableDrafts.get(item) ?? JSON.stringify({ headers, rows, caption }, null, 2),
          value => { tableDrafts.set(item, value); }, true);
        field.dataset.control = "primary";
        row.append(field);
      } else if (item.kind === "diagram") {
        const { kind: _kind, when: _when, ...data } = item;
        const field = editorField("Описание на чертежа (JSON)", diagramDrafts.get(item) ?? JSON.stringify(data, null, 2),
          value => { diagramDrafts.set(item, value); }, true);
        field.dataset.control = "primary";
        row.append(field);
      } else if (item.kind === "row") {
        const { kind: _kind, when: _when, ...data } = item;
        const field = editorField("Хоризонтален ред (JSON)", rowDrafts.get(item) ?? JSON.stringify(data, null, 2),
          value => { rowDrafts.set(item, value); }, true);
        field.dataset.control = "primary";
        row.append(field);
      } else if (item.kind === "pdf") {
        const name = editorField("Име на PDF файла", item.name, value => { item.name = value; });
        name.dataset.control = "primary";
        row.append(name, layoutContent(item, images, false, report));
      } else if ("text" in item || item.kind === "image") {
        const field = item.kind === "text" ? document.createElement("textarea") : document.createElement("input");
        const image = item.kind === "image";
        field.setAttribute("aria-label", image ? "Описание на изображението" : title.textContent);
        field.placeholder = image ? "Описание на изображението" : title.textContent;
        field.maxLength = image ? 200 : item.kind === "text" ? 4000 : 120;
        field.value = image ? item.alt : item.text;
        field.oninput = () => {
          if (item.kind === "image") item.alt = field.value;
          else item.text = field.value;
        };
        field.dataset.control = "primary";
        if (image) row.append(layoutContent(item, images));
        row.append(field);
        if (item.kind === "section" || item.kind === "subtitle" || item.kind === "text" || item.kind === "resultHeading") {
          showStyle(field, item.style);
          row.append(styleEditor("Форматиране", item.style, style => {
            if (style) item.style = style;
            else delete item.style;
            showStyle(field, style);
          }));
        }
      }
      const controls = document.createElement("div");
      controls.className = "calculator-layout-controls";
      for (const [direction, offset, symbol] of [["Нагоре", -1, "↑"], ["Надолу", 1, "↓"]] as const) {
        const target = index + offset;
        const move = button(direction, () => {
          [items[index], items[target]] = [items[target], items[index]];
          render(target, direction);
        }, symbol);
        move.dataset.control = direction;
        move.disabled = target < 0 || target >= items.length;
        controls.append(move);
      }
      if (item.kind === "image") controls.append(button("Смени изображението", () => {
        if (reading) return;
        replacement = item;
        picker.click();
      }));
      if (item.kind === "pdf") controls.append(button("Смени PDF файла", () => {
        if (reading) return;
        pdfReplacement = item;
        pdfPicker.click();
      }));
      if (item.kind !== "input") controls.append(button("Премахни елемента", () => {
        if (combinedResult) combined.splice(combined.indexOf(combinedResult), 1);
        items.splice(index, 1);
        render(Math.min(index, items.length - 1));
      }, "×"));
      if (definition.parameters.length || (item.kind === "diagram" && graphicsSources.size)) row.append(conditionEditor(item));
      row.append(controls);
      list.append(row);
    }
    if (focusIndex !== undefined) {
      const row = list.children[focusIndex];
      const target = row?.querySelector<HTMLElement>(`[data-control="${focusControl}"]:not(:disabled)`) ??
        row?.querySelector<HTMLElement>("button:not(:disabled)") ?? summary;
      target.focus();
    }
  }

  function conditionEditor(item: LayoutItem): HTMLElement {
    const panel = document.createElement("details");
    const toggle = document.createElement("summary");
    toggle.textContent = "Условие за показване";
    const field = document.createElement("select");
    field.setAttribute("aria-label", "Условие за показване");
    field.add(new Option("Винаги", ""));
    for (const parameter of definition.parameters) field.add(new Option(parameter.label, parameter.id));
    if (item.kind === "diagram") {
      for (const note of definition.constants) field.add(new Option(note.id, note.id));
      for (const formula of definition.formulas) field.add(new Option(`Формула · ${formula.id}`, formula.id));
      const inputs = new Set([...definition.parameters, ...definition.constants, ...definition.formulas].map(({ id }) => id));
      for (const result of definition.results) if (!inputs.has(result.id)) field.add(new Option(result.label, result.id));
    }
    field.value = item.when?.ref ?? "";
    const value = document.createElement("input");
    value.inputMode = "decimal";
    value.setAttribute("aria-label", "Равно на");
    value.value = item.when ? String(item.when.equals) : "";
    const choices = document.createElement("select");
    choices.setAttribute("aria-label", "Равно на");
    const update = () => {
      const parameter = definition.parameters.find(row => row.id === field.value);
      choices.hidden = !parameter?.choices;
      value.hidden = !field.value || !!parameter?.choices;
      choices.replaceChildren(...(parameter?.choices ?? []).map((option, index) => new Option(
        (Array.isArray(parameter?.choiceLabels) ? parameter.choiceLabels[index] : parameter?.choiceLabels?.[String(option)]) ?? String(option),
        String(option),
      )));
      if (item.when) choices.value = String(item.when.equals);
    };
    field.onchange = () => {
      const parameter = definition.parameters.find(row => row.id === field.value);
      if (parameter) item.when = { ref: parameter.id, equals: parameter.default };
      else if (field.value && item.kind === "diagram") item.when = { ref: field.value, equals: 1 };
      else delete item.when;
      value.value = item.when ? String(item.when.equals) : "";
      update();
    };
    value.oninput = () => {
      if (item.when) item.when = { ...item.when, equals: value.value.trim() ? Number(value.value.replace(",", ".")) : NaN };
    };
    choices.onchange = () => {
      if (item.when) item.when = { ...item.when, equals: Number(choices.value) };
    };
    update();
    panel.append(toggle, field, value, choices);
    return panel;
  }

  function addItem(item: LayoutItem): void {
    items.push(item);
    add.open = false;
    render(items.length - 1);
  }
  if (sources.length) options.append(button("Комбиниран резултат", () => {
    const id = freshFormulaId("result");
    combined.push({ id, label: "Детайл", ref: sources[0][0],
      combined: { parts: [sources[1]?.[0] ?? sources[0][0]], separator: " / " } });
    addItem({ kind: "result", ref: id });
  }));
  for (const kind of ["section", "subtitle", "text", "resultHeading"] as const) {
    options.append(button(contentLabels[kind], () => addItem({ kind, text: "" })));
  }
  options.append(
    button(contentLabels.richText, () => addItem({ kind: "richText", content: { version: 1, children: [] } })),
    button(contentLabels.table, () => addItem({ kind: "table", headers: ["Колона"], rows: [[""]] })),
    button(contentLabels.link, () => addItem({ kind: "link", text: "", href: "" })),
    button(contentLabels.divider, () => addItem({ kind: "divider" })),
    button(contentLabels.diagram, () => addItem({ kind: "diagram", title: "Технически чертеж",
      elements: [{ kind: "rect", x: 0, y: 0, width: 100, height: 75 }] })),
    button(contentLabels.image, () => {
      if (reading) return;
      replacement = undefined;
      picker.click();
    }),
    button(contentLabels.pdf, () => {
      if (reading) return;
      pdfReplacement = undefined;
      pdfPicker.click();
    }),
  );
  function option(kind: "input" | "result" | "formula", ref: string, label: string): void {
    const control = button(label, () => addItem({ kind, ref }));
    referenceOptions.push({ kind, ref, control });
    options.append(control);
  }
  for (const [ref, name] of fields) option("input", ref, `Добави поле · ${name}`);
  for (const [ref, name] of results) option("result", ref, `Добави резултат · ${name}`);
  for (const { id } of definition.formulas) option("formula", id, `Добави формула · ${id}`);
  picker.onchange = async () => {
    const target = replacement;
    replacement = undefined;
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    reading = true;
    try {
      const blob = await rasterBlob(file);
      if (!blob) throw new CalculatorError("Изберете PNG, JPEG или WebP изображение.");
      if (!root.isConnected) return;
      const assetId = crypto.randomUUID();
      images.set(assetId, blob);
      if (!target) addItem({ kind: "image", assetId, alt: "" });
      else {
        const index = items.indexOf(target);
        if (index < 0) return;
        items[index] = { kind: "image", assetId, alt: target.alt, ...(target.when && { when: target.when }) };
        render(index);
      }
    } catch (error) { report(error); }
    finally { reading = false; }
  };
  pdfPicker.onchange = async () => {
    const target = pdfReplacement;
    pdfReplacement = undefined;
    const file = pdfPicker.files?.[0];
    pdfPicker.value = "";
    if (!file) return;
    reading = true;
    try {
      const blob = await calculatorAssetBlob("pdf", file);
      if (!blob) throw new CalculatorError("Изберете PDF файл до 48 MiB.");
      if (!root.isConnected) return;
      const assetId = crypto.randomUUID();
      images.set(assetId, blob);
      const item: LayoutItem = {
        kind: "pdf", name: target?.name ?? file.name, assetId, ...(target?.when && { when: target.when }),
      };
      if (!target) addItem(item);
      else {
        const index = items.indexOf(target);
        if (index >= 0) { items[index] = item; render(index); }
      }
    } catch (error) { report(error); }
    finally { reading = false; }
  };
  add.append(summary, options);
  root.append(heading, list, add, picker, pdfPicker);
  render();
  return {
    element: root,
    combined,
    get items() {
      if (reading) throw new CalculatorError("Изчакайте обработката на файла.");
      return items.map(item => {
        const group = rowDrafts.get(item);
        if (group !== undefined) {
          let data: unknown;
          try { data = JSON.parse(group); }
          catch { throw new CalculatorError("Хоризонтален ред: невалиден JSON."); }
          if (!data || typeof data !== "object" || Array.isArray(data) || "kind" in data || "when" in data) {
            throw new CalculatorError("Хоризонтален ред: очакват се items и по избор gap.");
          }
          return validateLayout([{ ...data, kind: "row", ...(item.when && { when: item.when }) }],
            { ...definition, results: [...definition.results.filter(result => !result.combined), ...combined] },
            message => { throw new CalculatorError(message); })[0];
        }
        const drawing = diagramDrafts.get(item);
        if (drawing !== undefined) {
          try {
            const data = JSON.parse(drawing);
            if (!data || typeof data !== "object" || Array.isArray(data) || "kind" in data || "when" in data) throw new Error();
            const diagram = { ...data, kind: "diagram", ...(item.when && { when: item.when }) };
            if (validDiagram(diagram, graphicsSources)) return diagram;
          } catch { /* Report the same validation message for syntax and content. */ }
          throw new CalculatorError("Чертеж: проверете елементите, размерите и препратките в JSON.");
        }
        const note = noteDrafts.get(item);
        if (note !== undefined) {
          try { return { kind: "richText", content: validateNote(JSON.parse(note)), ...(item.when && { when: item.when }) }; }
          catch { throw new CalculatorError("Невалиден структуриран форматиран текст."); }
        }
        const draft = tableDrafts.get(item);
        if (draft === undefined) return item;
        try {
          const value = JSON.parse(draft);
          if (!value || Array.isArray(value) || typeof value !== "object" || Object.hasOwn(value, "kind")) throw new Error();
          return { ...value, kind: "table", ...(item.when && { when: item.when }) };
        } catch { throw new CalculatorError("Таблица: въведете JSON обект с rows и по избор headers и caption."); }
      });
    },
  };
}
