import { automaticCalculatorLayout } from "./calculator-presentation.js";
import { displayCaption, resultDescription } from "./calculator-display.js";
import { arrangeCalculator, calculatorOutputs, isLayoutImage } from "./calculator-layout.js";
import type { LayoutItem } from "./calculator-layout.js";
import { CalculatorError } from "./calculator.js";
import type { Calculator } from "./calculator.js";

const contentLabels = {
  section: "Секция", subtitle: "Подзаглавие", text: "Пояснение", divider: "Разделител", image: "Изображение",
} as const;

export function layoutContent(item: Exclude<LayoutItem, { ref: string }>): HTMLElement {
  if (item.kind === "image") {
    const image = document.createElement("img");
    image.className = "calculator-layout-image";
    image.src = item.data;
    image.alt = item.alt;
    image.loading = "lazy";
    image.decoding = "async";
    return image;
  }
  const element = document.createElement(
    item.kind === "section" ? "h4" : item.kind === "subtitle" ? "h5" : item.kind === "divider" ? "hr" : "p",
  );
  element.className = `calculator-layout-${item.kind}`;
  if ("text" in item) element.textContent = item.text;
  return element;
}

function readImage(file: File): Promise<string> {
  const localAddress = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (const [type, quality] of [["image/png", 1], ["image/webp", .85], ["image/jpeg", .82]] as const) {
          if (type === "image/jpeg") {
            context.globalCompositeOperation = "destination-over";
            context.fillStyle = "#fff";
            context.fillRect(0, 0, canvas.width, canvas.height);
          }
          const data = canvas.toDataURL(type, quality);
          if (isLayoutImage(data)) {
            resolve(data);
            return;
          }
        }
        reject(new CalculatorError("Изображението е твърде голямо. Изберете по-малък файл."));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(localAddress);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(localAddress);
      reject(new CalculatorError("Изображението не може да бъде отворено."));
    };
    image.src = localAddress;
  });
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
  definition: Calculator, previous: LayoutItem[] | undefined, report: (error: unknown) => void,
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
        if (image) row.append(layoutContent(item));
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
    if (file.size > 12 * 1024 * 1024 || !/\.(?:jpe?g|png|webp)$/iu.test(file.name)) {
      report(new CalculatorError("Изберете PNG, JPEG или WebP файл до 12 MiB."));
      return;
    }
    reading = true;
    try {
      // The decoded image is redrawn to strip metadata and store only raster pixels.
      const bytes = await file.slice(0, 12).arrayBuffer();
      const signature = Array.from(new Uint8Array(bytes), byte => String.fromCharCode(byte)).join("");
      if (!signature.startsWith("\xFF\xD8\xFF") && !signature.startsWith("\x89PNG\r\n\x1A\n") &&
        !(signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP")) {
        throw new CalculatorError("Файлът не е PNG, JPEG или WebP изображение.");
      }
      const data = await readImage(file);
      if (!root.isConnected) return;
      items.push({ kind: "image", data, alt: "" });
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
