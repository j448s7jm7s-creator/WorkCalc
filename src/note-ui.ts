import { appendNote, cleanPastedHTML, ink, marks, readNoteDOM } from "./note-dom.js";
import { noteColors } from "./note-format.js";
import type { Note } from "./note-format.js";
import { readNote, saveNote } from "./storage.js";
import type { Entry } from "./storage.js";

const dialog = document.querySelector<HTMLDialogElement>("#note-dialog")!;
const editor = document.querySelector<HTMLDivElement>("#note-editor")!;
const tools = document.querySelector<HTMLDivElement>("#note-tools")!;
const title = document.querySelector<HTMLHeadingElement>("#note-title")!;
const status = document.querySelector<HTMLParagraphElement>("#note-status")!;
const back = document.querySelector<HTMLButtonElement>("#note-close")!;

export async function openNote(database: IDBDatabase, entry: Entry, refresh: () => Promise<void>): Promise<void> {
  const note = await readNote(database, entry.id);
  if (!note || dialog.open) return;
  const controller = new AbortController();
  const { signal } = controller;
  let remembered: Range | undefined;
  let pending: Note | undefined;
  let saving: Promise<boolean> | undefined;
  let invalid = false;

  function flush(): Promise<boolean> {
    if (saving) return saving;
    saving = (async () => {
      while (pending) {
        const snapshot = pending;
        pending = undefined;
        try {
          await saveNote(database, entry.id, snapshot);
        } catch {
          pending ??= snapshot;
          if (!invalid) status.textContent = "Бележката не е запазена. Проверете свободното място и опитайте отново.";
          return false;
        }
      }
      if (!invalid) status.textContent = "Запазено";
      return !invalid;
    })().finally(() => { saving = undefined; });
    return saving;
  }

  function changed(): void {
    try {
      pending = readNoteDOM(editor);
      invalid = false;
      status.textContent = "Запаметяване…";
      void flush();
    } catch (error) {
      invalid = true;
      status.textContent = (error as Error).message;
    }
  }

  async function close(): Promise<void> {
    back.disabled = true;
    try {
      const saved = await flush();
      if (!saved && !window.confirm("Има незапазен текст. Да се затвори ли бележката?")) return;
      dialog.close();
      await refresh().catch(() => {});
    } finally { back.disabled = false; }
  }

  function selection(): Range | undefined {
    const current = window.getSelection();
    const range = current?.rangeCount ? current.getRangeAt(0) : undefined;
    return range && editor.contains(range.commonAncestorContainer) ? range : undefined;
  }

  function restore(): void {
    editor.focus({ preventScroll: true });
    if (remembered && editor.contains(remembered.commonAncestorContainer)) {
      const current = window.getSelection();
      current?.removeAllRanges();
      current?.addRange(remembered);
    }
  }

  function command(name: string, value?: string): void {
    restore();
    document.execCommand(name, false, value);
    remembered = selection()?.cloneRange();
    changed();
  }

  function control(label: string, text: string, run: () => void): void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.title = label;
    button.onpointerdown = event => { event.preventDefault(); };
    button.onclick = run;
    tools.append(button);
  }

  function palette(label: string, choices: [string, string][], apply: (choice: string) => void): void {
    const select = document.createElement("select");
    select.setAttribute("aria-label", label);
    select.add(new Option(label, ""));
    for (const [name, value] of choices) select.add(new Option(name, value));
    select.onchange = () => {
      if (select.value) apply(select.value);
      select.value = "";
    };
    tools.append(select);
  }

  function listAtSelection(): HTMLLIElement | null {
    const range = selection() ?? remembered;
    const node = range?.startContainer;
    const element = node instanceof Element ? node : node?.parentElement;
    const item = element?.closest("li");
    return item && editor.contains(item) ? item : null;
  }

  function toggleChecklist(): void {
    restore();
    let item = listAtSelection();
    if (!item || item.parentElement?.tagName !== "UL") {
      document.execCommand("insertUnorderedList");
      item = listAtSelection();
    }
    const list = item?.parentElement;
    if (list?.tagName !== "UL") return;
    const copy = list.cloneNode(true) as HTMLUListElement;
    if (copy.hasAttribute("data-checklist")) {
      delete copy.dataset.checklist;
      for (const row of copy.children) if (row instanceof HTMLElement) delete row.dataset.checked;
    } else {
      copy.dataset.checklist = "";
      for (const row of copy.children) if (row instanceof HTMLElement) row.dataset.checked = "false";
    }
    const range = document.createRange();
    range.selectNode(list);
    remembered = range;
    command("insertHTML", copy.outerHTML);
  }

  function toggleItem(item: HTMLLIElement): void {
    if (!item.parentElement?.hasAttribute("data-checklist")) return;
    const copy = item.parentElement.cloneNode(true) as HTMLUListElement;
    const index = Array.from(item.parentElement.children).indexOf(item);
    const copyItem = copy.children[index] as HTMLLIElement;
    copyItem.dataset.checked = String(item.dataset.checked !== "true");
    const range = document.createRange();
    range.selectNode(item.parentElement);
    remembered = range;
    command("insertHTML", copy.outerHTML);
  }

  function fitViewport(): void {
    const viewport = window.visualViewport;
    dialog.style.setProperty("--note-viewport", viewport ? `${viewport.height}px` : "100dvh");
    dialog.style.setProperty("--note-top", viewport ? `${viewport.offsetTop}px` : "0px");
  }
  document.addEventListener("selectionchange", () => {
    const current = selection();
    if (current) remembered = current.cloneRange();
  }, { signal });
  window.visualViewport?.addEventListener("resize", fitViewport, { signal });
  window.visualViewport?.addEventListener("scroll", fitViewport, { signal });
  editor.addEventListener("input", changed, { signal });
  editor.addEventListener("paste", event => {
    event.preventDefault();
    try {
      const html = event.clipboardData?.getData("text/html");
      if (html) command("insertHTML", cleanPastedHTML(html));
      else command("insertText", event.clipboardData?.getData("text/plain") ?? "");
    } catch (error) { status.textContent = (error as Error).message; }
  }, { signal });
  editor.addEventListener("drop", event => event.preventDefault(), { signal });
  editor.addEventListener("click", event => {
    const item = (event.target as Element).closest("ul[data-checklist] > li") as HTMLLIElement | null;
    if (item && event.clientX <= item.getBoundingClientRect().left + 24) toggleItem(item);
  }, { signal });
  dialog.addEventListener("cancel", event => { event.preventDefault(); void close(); }, { signal });
  dialog.addEventListener("close", () => controller.abort(), { once: true });
  back.onclick = () => void close();
  tools.replaceChildren();
  editor.replaceChildren();
  appendNote(editor, note);
  title.textContent = entry.name;
  status.textContent = "";
  control("Удебеляване", "B", () => command("bold"));
  control("Наклонен текст", "I", () => command("italic"));
  control("Подчертаване", "U", () => command("underline"));
  control("Зачертаване", "S", () => command("strikeThrough"));
  const names = ["Системен", "Червен", "Зелен", "Син", "Оранжев", "Жълт"];
  palette("Цвят", noteColors.map((key, index) => [names[index], ink[key]]), value => command("foreColor", value));
  palette("Маркер", noteColors.slice(1).map((key, index) => [names[index + 1], marks[key as keyof typeof marks]]),
    value => command("hiliteColor", value));
  palette("Размер", [["Малък", "2"], ["Обичаен", "3"], ["Голям", "4"], ["Много голям", "5"]], value => command("fontSize", value));
  palette("Заглавие", [["Абзац", "p"], ["Заглавие 1", "h1"], ["Заглавие 2", "h2"], ["Заглавие 3", "h3"]], value => command("formatBlock", value));
  control("Списък с водещи символи", "• Списък", () => command("insertUnorderedList"));
  control("Номериран списък", "1. Списък", () => command("insertOrderedList"));
  control("Списък с отметки", "☑ Списък", toggleChecklist);
  control("Отметни задача", "✓", () => { const item = listAtSelection(); if (item) toggleItem(item); });
  control("Отмени", "↶", () => command("undo"));
  control("Повтори", "↷", () => command("redo"));
  control("Премахни форматирането", "Aa", () => command("removeFormat"));
  fitViewport();
  dialog.showModal();
}
