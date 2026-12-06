import { children } from "./storage.js";
import type { Entry } from "./storage.js";
import type { ZipMessage } from "./zip-import.js";

export function bindZipImport(
  button: HTMLButtonElement,
  currentFolder: () => string | null,
  libraryEntries: () => Entry[],
  refresh: () => Promise<void>,
): void {
  const picker = document.querySelector<HTMLInputElement>("#zip-picker")!;
  const dialog = document.querySelector<HTMLDialogElement>("#zip-dialog")!;
  const summary = document.querySelector<HTMLParagraphElement>("#zip-summary")!;
  const destination = document.querySelector<HTMLElement>("#zip-target")!;
  const path = document.querySelector<HTMLElement>("#zip-path")!;
  const folders = document.querySelector<HTMLElement>("#zip-folders")!;
  const progress = document.querySelector<HTMLProgressElement>("#zip-progress")!;
  const confirm = document.querySelector<HTMLButtonElement>("#zip-confirm")!;
  const cancel = document.querySelector<HTMLButtonElement>("#zip-cancel")!;
  let worker: Worker | undefined;
  let target: string | null = null;
  let running = false;

  function selectFolder(id: string | null): void {
    target = id;
    const entries = libraryEntries();
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    let parent = id;
    const names: string[] = [];
    while (parent !== null) {
      const entry = byId.get(parent);
      if (!entry) break;
      names.push(entry.name);
      parent = entry.parentId;
    }
    path.textContent = `Целева папка: ${["Библиотека", ...names.reverse()].join(" / ")}`;
    folders.replaceChildren();
    function option(label: string, value: string | null): void {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.className = "button";
      choice.textContent = label;
      choice.onclick = () => selectFolder(value);
      folders.append(choice);
    }
    if (id !== null) option("← Нагоре", byId.get(id)?.parentId ?? null);
    for (const entry of children(entries, id)) {
      if (entry.kind === "folder") option(entry.name, entry.id);
    }
  }

  function finish(message: string): void {
    worker?.terminate();
    worker = undefined;
    running = false;
    destination.hidden = confirm.hidden = progress.hidden = true;
    summary.textContent = message;
    cancel.textContent = "Готово";
    cancel.disabled = false;
    cancel.focus();
  }

  function stop(): void {
    if (!running) {
      dialog.close();
    } else if (!cancel.disabled) {
      worker?.postMessage({ type: "cancel" });
      cancel.disabled = true;
      summary.textContent = "Прекратяване на импорта…";
    }
  }

  button.onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    selectFolder(currentFolder());
    summary.textContent = "Проверка на ZIP архива…";
    destination.hidden = confirm.hidden = progress.hidden = true;
    cancel.textContent = "Отказ";
    cancel.disabled = false;
    dialog.showModal();
    cancel.focus();
    try {
      worker = new Worker(new URL("./zip-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<ZipMessage>) => {
        switch (data.type) {
          case "preview": {
            const { documents, folders, size, skipped } = data.summary;
            const units = size >= 1024 * 1024 ? [1024 * 1024, "MiB"] as const
              : size >= 1024 ? [1024, "KiB"] as const : [1, "B"] as const;
            const volume = new Intl.NumberFormat("bg", { maximumFractionDigits: 2 }).format(size / units[0]);
            summary.textContent = `${documents} PDF, ${folders} папки, ${volume} ${units[1]} общ разархивиран PDF размер. Други файлове за пропускане: ${skipped}.`;
            destination.hidden = false;
            confirm.hidden = folders === 0 && documents === 0;
            break;
          }
          case "progress":
            if (cancel.disabled) break;
            progress.max = data.size || 1;
            progress.value = data.size ? data.bytes : Number(data.done === data.total);
            summary.textContent = data.done === data.total
              ? "Запис в библиотеката…"
              : `Проверени PDF файлове: ${data.done} от ${data.total}.`;
            break;
          case "complete": {
            const result = `Импортирани PDF файлове: ${data.imported}. Пропуснати файлове: ${data.skipped}. Създадени папки: ${data.foldersCreated}.`;
            finish(result);
            void refresh().catch(() => {
              if (dialog.open && summary.textContent === result) {
                summary.textContent += " Презаредете страницата, за да обновите списъка.";
              }
            });
            break;
          }
          case "cancelled":
            finish("Импортът е прекратен. Библиотеката е запазена в предишното си състояние.");
            break;
          case "error":
            finish(data.message);
            break;
        }
      };
      worker.onerror = () => finish("Обработката на ZIP архива прекъсна.");
      worker.postMessage({ type: "inspect", file });
    } catch {
      finish("Обработката на ZIP архива не може да стартира в този браузър.");
    }
  };
  confirm.onclick = () => {
    if (!worker || running) return;
    running = true;
    confirm.hidden = destination.hidden = true;
    progress.removeAttribute("value");
    progress.hidden = false;
    cancel.textContent = "Прекрати";
    summary.textContent = "Разархивиране и проверка…";
    cancel.focus();
    worker.postMessage({ type: "import", target });
  };
  cancel.onclick = stop;
  dialog.addEventListener("cancel", event => {
    if (running) {
      event.preventDefault();
      stop();
    }
  });
  dialog.addEventListener("close", () => {
    worker?.terminate();
    worker = undefined;
    running = false;
  });
}
