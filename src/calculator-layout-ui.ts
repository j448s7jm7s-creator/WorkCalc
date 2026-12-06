import { automaticCalculatorLayout } from "./calculator-presentation.js";
import { displayCaption, resultDescription } from "./calculator-display.js";
import { rasterBlob } from "./calculator-images.js";
import { arrangeCalculator, calculatorOutputs } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";
import { CalculatorError } from "./calculator.js";
import type { Calculator } from "./calculator.js";

const contentLabels = {
  section: "Секция", subtitle: "Подзаглавие", text: "Пояснение", divider: "Разделител", image: "Изображение",
} as const;

function showImage(source: Blob | string, alt: string): void {
  const dialog = document.createElement("dialog");
  dialog.className = "calculator-image-dialog";
  dialog.setAttribute("aria-label", alt || "Изображение на калкулатора");
  const controls = document.createElement("div");
  const zoom = button("Действителен размер", () => {
    const actual = dialog.classList.toggle("actual-image");
    const label = actual ? "Побери на екрана" : "Действителен размер";
    zoom.textContent = label;
    zoom.setAttribute("aria-label", label);
  });
  const image = document.createElement("img");
  image.alt = alt;
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  image.src = url;
  controls.append(zoom, button("Затвори", () => dialog.close()));
  dialog.append(controls, image);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    if (typeof source !== "string") URL.revokeObjectURL(url);
    dialog.remove();
  }, { once: true });
  dialog.showModal();
}

export function layoutContent(
  item: Exclude<LayoutItem, { ref: string }>, images: ReadonlyMap<string, Blob>, enlarge = false,
): HTMLElement {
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
  const element = document.createElement(
    item.kind === "section" ? "h4" : item.kind === "subtitle" ? "h5" : item.kind === "divider" ? "hr" : "p",
  );
  element.className = `calculator-layout-${item.kind}`;
  if ("text" in item) element.textContent = item.text;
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
  const items = (previous === undefined ? automaticCalculatorLayout(definition) : arrangeCalculator(definition, previous)).map(item => ({ ...item }));
  const fields = new Map([
    ...definition.parameters.map(field => [field.id, displayCaption(field.label, field.abbreviation)] as const),
    ...definition.constants.map(field => [field.id, field.id] as const),
  ]);
  const results = new Map(calculatorOutputs(definition).map((result, index) =>
    [result.id, resultDescription(result.label) || `Резултат ${index + 1}`] as const));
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
  let reading = false;

  function render(focusIndex?: number, focusControl = "primary"): void {
    list.replaceChildren();
    for (const [index, item] of items.entries()) {
      const row = document.createElement("li");
      const title = document.createElement("strong");
      if (item.kind === "input") title.textContent = fields.get(item.ref) || "Число";
      else if (item.kind === "result") title.textContent = results.get(item.ref) || "Резултат";
      else title.textContent = contentLabels[item.kind];
      row.dataset.kind = item.kind;
      row.append(title);
      if ("text" in item || item.kind === "image") {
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
      if (!("ref" in item)) controls.append(button("Премахни елемента", () => {
        items.splice(index, 1);
        render(Math.min(index, items.length - 1));
      }, "×"));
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

  for (const kind of ["section", "subtitle", "text", "divider"] as const) {
    options.append(button(contentLabels[kind], () => {
      items.push(kind === "divider" ? { kind } : { kind, text: "" });
      add.open = false;
      render(items.length - 1);
    }));
  }
  options.append(button(contentLabels.image, () => { if (!reading) picker.click(); }));
  picker.onchange = async () => {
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
      items.push({ kind: "image", assetId, alt: "" });
      add.open = false;
      render(items.length - 1);
    } catch (error) { report(error); }
    finally { reading = false; }
  };
  add.append(summary, options);
  root.append(heading, list, add, picker);
  render();
  return {
    element: root,
    get items() {
      if (reading) throw new CalculatorError("Изчакайте обработката на изображението.");
      return items;
    },
  };
}
