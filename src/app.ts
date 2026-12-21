import { setupHTMLCalculators } from "./html-calculator-ui.js";
import { paintTag, tagEditor, withLabel } from "./tag-ui.js";
import { emptyTags, matchesTags, tagKey } from "./library-tags.js";
import { registerPWA } from "./pwa.js";
import { setupBackups } from "./backup-ui.js";
import { openNote } from "./note-ui.js";
import { setupCalculators } from "./calculator-ui.js";
import type { LibraryPosition } from "./calculator-ui.js";
import {
  children, editLibraryTags, readLibraryTags, createFolder, createNote, deleteEntry, duplicateNote, importPDFs, LibraryError, listEntries, moveEntries, openLibrary, readPDF, readThumbnail, renameEntry, saveThumbnail,
} from "./storage.js";
import type { Entry } from "./storage.js";
import { searchLibrary } from "./search.js";
import { bindZipImport } from "./zip-dialog.js";

const offlineStatus = document.querySelector<HTMLParagraphElement>("#offline-status")!;
const storageStatus = document.querySelector<HTMLParagraphElement>("#storage-status")!;

if (matchMedia("(display-mode: standalone)").matches) {
  document.querySelector<HTMLDetailsElement>("#install")!.hidden = true;
}


const library = document.querySelector<HTMLElement>("#library")!;
const folderTitle = document.querySelector<HTMLHeadingElement>("#folder-title")!;
const pdfCount = document.querySelector<HTMLSpanElement>("#pdf-count")!;
const list = document.querySelector<HTMLUListElement>("#entries")!;
const empty = document.querySelector<HTMLElement>("#empty")!;
const emptyTitle = document.querySelector<HTMLHeadingElement>("#empty-title")!;
const back = document.querySelector<HTMLButtonElement>("#back")!;
const newFolder = document.querySelector<HTMLButtonElement>("#new-folder")!;
const importButton = document.querySelector<HTMLButtonElement>("#import-pdf")!;
const search = document.querySelector<HTMLInputElement>("#library-search")!;
const zipButton = document.querySelector<HTMLButtonElement>("#zip-import")!;
const addMenu = document.querySelector<HTMLDetailsElement>("#library-add")!;
const newNote = document.querySelector<HTMLButtonElement>("#new-note")!;
const newCalculator = document.querySelector<HTMLButtonElement>("#new-calculator")!;
const picker = document.querySelector<HTMLInputElement>("#pdf-picker")!;
const dialog = document.querySelector<HTMLDialogElement>("#entry-dialog")!;
const form = document.querySelector<HTMLFormElement>("#entry-form")!;
const dialogTitle = document.querySelector<HTMLHeadingElement>("#dialog-title")!;
const content = document.querySelector<HTMLDivElement>("#dialog-content")!;
const dialogError = document.querySelector<HTMLParagraphElement>("#dialog-error")!;
const confirmButton = document.querySelector<HTMLButtonElement>("#confirm")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;

let database: IDBDatabase;
let updateBackupReminder: (() => void) | undefined;
let entries: Entry[] = [];
let tagState = emptyTags();
const tagFilter = new Set<string>();
const filterPanel = document.createElement("details");
filterPanel.id = "library-tags";
const filterTitle = document.createElement("summary");
filterTitle.textContent = "Тагове";
const filters = document.createElement("div");
filterPanel.append(filterTitle, filters);
search.insertAdjacentElement("afterend", filterPanel);
function openTagEditor(id?: string): void {
  content.replaceChildren();
  const original = tagState;
  const collect = tagEditor(content, original, id);
  showDialog("Тагове", "Запази", () => {
    let candidate;
    try { candidate = collect(); }
    catch (error) { throw new LibraryError((error as Error).message); }
    return editLibraryTags(database, latest => {
      Object.assign(latest, candidate);
    }, original);
  });
}
function renderTagFilters(): void {
  for (const key of tagFilter) if (!tagState.tags.some(tag => tagKey(tag.name) === key)) tagFilter.delete(key);
  filterTitle.textContent = tagFilter.size ? `Тагове (${tagFilter.size})` : "Тагове";
  filters.replaceChildren(button("Управление на таговете", () => openTagEditor()));
  for (const tag of tagState.tags) {
    const key = tagKey(tag.name);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = tagFilter.has(key);
    input.onchange = () => {
      if (input.checked) tagFilter.add(key);
      else tagFilter.delete(key);
      render();
      Array.from(filters.querySelectorAll("input")).find(field => field.value === key)?.focus();
    };
    input.value = key;
    filters.append(withLabel(tag.name, input));
  }
}

let current: string | null = null;
let busy = false;
let selecting = false;
const selected = new Set<string>();
const selectEntries = document.querySelector<HTMLButtonElement>("#select-entries")!;
const moveSelected = document.querySelector<HTMLButtonElement>("#move-selected")!;
selectEntries.onclick = () => {
  selecting = !selecting;
  selected.clear();
  render();
};
moveSelected.onclick = () => moveDialog([...selected], true);

function showSelection(): void {
  selectEntries.textContent = selecting ? "Готово с избора" : "Избери";
  selectEntries.setAttribute("aria-pressed", String(selecting));
  moveSelected.hidden = !selecting;
  moveSelected.disabled = !selected.size;
}
let submit: (() => Promise<void>) | undefined;

async function settleLibraryWrites(): Promise<boolean> {
  if (!database || busy || document.body.classList.contains("calculator-screen-open") || document.querySelector("dialog[open]")) return false;
  const transaction = database.transaction(Array.from(database.objectStoreNames), "readwrite");
  return new Promise(resolve => {
    transaction.oncomplete = () => resolve(true);
    transaction.onabort = () => resolve(false);
  });
}

void registerPWA(offlineStatus, {
  status: document.querySelector("#update-status")!,
  details: document.querySelector("#release")!,
  check: document.querySelector("#check-update")!,
  apply: document.querySelector("#apply-update")!,
  settle: settleLibraryWrites,
});

const folderScroll = new Map<string | null, number>();
function showFolder(id: string | null, goingBack = false): void {
  if (!goingBack && !search.value && !tagFilter.size) folderScroll.set(current, window.scrollY);
  search.value = "";
  current = id;
  render();
  folderTitle.focus({ preventScroll: true });
  const position = goingBack ? folderScroll.get(id) : undefined;
  if (position === undefined) library.scrollIntoView();
  else window.scrollTo(0, position);
}

function render(): void {
  updateBackupReminder?.();
  showSelection();
  const folder = entries.find(entry => entry.id === current && entry.kind === "folder");
  current = folder?.id ?? null;
  const query = search.value.trim();
  renderTagFilters();
  const filtering = tagFilter.size > 0;
  const results = query || filtering ? searchLibrary(entries, query, filtering)
    .filter(({ entry }) => matchesTags(tagState, entry.id, tagFilter))
    : children(entries, current).map(entry => ({ entry, location: "" }));
  folderTitle.textContent = (query || filtering) ? "Резултати" : folder?.name ?? "Документи";
  const pdfs = results.filter(({ entry }) => entry.kind === "pdf").length;
  const count = results.filter(({ entry }) => entry.kind === "calculator").length;
  const html = results.filter(({ entry }) => entry.kind === "html").length;
  pdfCount.textContent = `${pdfs} PDF${count ? ` · ${count} калк.` : ""}${html ? ` · ${html} HTML` : ""}`;
  back.hidden = !folder;
  addMenu.hidden = !!query;
  thumbnailObserver.disconnect();
  for (const url of thumbnailURLs) URL.revokeObjectURL(url);
  thumbnailURLs.clear();
  list.replaceChildren();
  for (const { entry, location } of results) list.append(renderEntry(entry, location));
  list.hidden = results.length === 0;
  empty.hidden = results.length > 0;
  emptyTitle.textContent = (query || filtering) ? "Няма съвпадения" : folder ? "Папката е празна" : "Библиотеката е празна";
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "button";
  element.textContent = label;
  element.onclick = action;
  return element;
}

let opening = false;
let calculators: ReturnType<typeof setupCalculators>;
let openHTMLCalculator: ReturnType<typeof setupHTMLCalculators>;
async function openDocument(id: string): Promise<void> {
  if (opening) return;
  opening = true;
  try {
    const entry = (await listEntries(database)).find(row => row.id === id && row.kind === "pdf");
    if (!entry) throw new LibraryError("Чертежът вече не съществува.");
    const { showPDF } = await import("./viewer.js");
    void showPDF(database, entry, calculatorId => calculators.open(calculatorId), () => calculators.createForPDF(id))
      .catch(() => { storageStatus.textContent = "PDF прегледът не може да бъде зареден."; });
  } catch (error) {
    storageStatus.textContent = error instanceof LibraryError ? error.message : "PDF прегледът не може да бъде зареден.";
  } finally {
    opening = false;
  }
}

const thumbnailURLs = new Set<string>();
const failedThumbnails = new Set<string>();
const thumbnailQueue: HTMLElement[] = [];
let generating = false;
const thumbnailObserver = new IntersectionObserver(records => {
  for (const record of records) {
    if (!record.isIntersecting) continue;
    thumbnailObserver.unobserve(record.target);
    thumbnailQueue.push(record.target as HTMLElement);
  }
  void processThumbnails();
});

async function processThumbnails(): Promise<void> {
  if (generating) return;
  generating = true;
  try {
    while (thumbnailQueue.length) {
      const element = thumbnailQueue.shift()!;
      const id = element.dataset.id!;
      if (!element.isConnected || failedThumbnails.has(id)) continue;
      try {
        let thumbnail = await readThumbnail(database, id);
        if (!thumbnail && element.isConnected) {
          const blob = await readPDF(database, id);
          if (!blob) continue;
          const { makeThumbnail } = await import("./pdf.js");
          thumbnail = await makeThumbnail(blob) ?? undefined;
          if (thumbnail) await saveThumbnail(database, id, thumbnail).catch(() => {});
        }
        if (!thumbnail || !element.isConnected) continue;
        const url = URL.createObjectURL(thumbnail);
        thumbnailURLs.add(url);
        const image = new Image();
        image.src = url;
        image.alt = "";
        element.replaceChildren(image);
      } catch {
        failedThumbnails.add(id);
      }
    }
  } finally {
    generating = false;
  }
}

function renderEntry(entry: Entry, location: string): HTMLLIElement {
  const row = document.createElement("li");
  const name = button(entry.name, () => {
    if (entry.kind === "folder") showFolder(entry.id);
    else if (entry.kind === "calculator") void calculators.open(entry.id);
    else if (entry.kind === "note") void openLibraryNote(entry);
    else if (entry.kind === "html") void openHTMLCalculator(entry);
    else void openDocument(entry.id);
  });
  name.className = "entry-name";
  const label = document.createElement("div");
  label.className = "entry-label";
  label.append(name);
  for (const tag of tagState.tags) if (tagState.assignments[entry.id]?.includes(tagKey(tag.name))) {
    const chip = document.createElement("small");
    chip.className = "document-tag";
    paintTag(chip, tag.color);
    chip.textContent = tag.name;
    label.append(chip);
  }
  if (location) {
    const path = document.createElement("small");
    path.textContent = location;
    label.append(path);
  }
  const kind = document.createElement("span");
  kind.className = "entry-kind";
  kind.textContent = entry.kind === "folder" ? "Папка" : entry.kind === "calculator" ? "Калк." : entry.kind === "note" ? "Бел." : entry.kind === "html" ? "HTML" : "PDF";
  if (entry.kind === "pdf") {
    kind.dataset.id = entry.id;
    thumbnailObserver.observe(kind);
  }
  const actions = document.createElement("details");
  actions.className = "entry-actions";
  const summary = document.createElement("summary");
  summary.textContent = "⋯";
  summary.setAttribute("aria-label", `Действия за ${entry.name}`);
  const menu = document.createElement("div");
  menu.append(
    button("Преименувай", () => nameDialog(entry)),
    button("Премести", () => moveDialog([entry.id])),
    button("Изтрий", () => deleteDialog(entry)),
  );
  if (entry.kind !== "folder") menu.prepend(button("Тагове", () => openTagEditor(entry.id)));
  if (entry.kind === "note") menu.prepend(button("Дублирай", () => void change(() => duplicateNote(database, entry.id))));
  for (const action of menu.querySelectorAll("button")) {
    action.addEventListener("click", () => { actions.open = false; });
  }
  actions.append(summary, menu);
  if (selecting) {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(entry.id);
    checkbox.setAttribute("aria-label", `Избери ${entry.name}`);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(entry.id);
      else selected.delete(entry.id);
      showSelection();
    };
    label.prepend(checkbox);
  }
  row.append(kind, label, actions);
  return row;
}

function showDialog(title: string, confirmLabel: string, action: () => Promise<void>): void {
  dialogTitle.textContent = title;
  dialogError.textContent = "";
  confirmButton.textContent = confirmLabel;
  submit = action;
  dialog.showModal();
}

function nameDialog(entry?: Entry): void {
  const label = document.createElement("label");
  label.textContent = "Име";
  const input = document.createElement("input");
  input.type = "text";
  input.required = true;
  input.autofocus = true;
  input.value = entry?.name ?? "";
  label.append(input);
  content.replaceChildren(label);
  const parent = current;
  showDialog(entry ? "Преименуване" : "Нова папка", "Запази", () =>
    entry ? renameEntry(database, entry.id, input.value) : createFolder(database, parent, input.value),
  );
  input.select();
}

function moveDialog(ids: string[], batch = false): void {
  let target: string | null = null;
  const caption = document.createElement("p");
  const navigation = document.createElement("div");
  navigation.className = "move-folders";

  function choose(folderId: string | null): void {
    target = folderId;
    const folder = entries.find(item => item.id === target);
    caption.textContent = `Местоназначение: ${folder?.name ?? "Библиотека"}`;
    navigation.replaceChildren();
    if (folder) navigation.append(button("← Нагоре", () => choose(folder.parentId)));
    for (const item of children(entries, target)) {
      if (item.kind === "folder" && !ids.includes(item.id)) {
        navigation.append(button(item.name, () => choose(item.id)));
      }
    }
  }

  choose(null);
  content.replaceChildren(caption, navigation);
  showDialog("Преместване", "Премести тук", async () => {
    await moveEntries(database, ids, target);
    if (batch) {
      selecting = false;
      selected.clear();
    }
  });
}

function deleteDialog(entry: Entry): void {
  const message = document.createElement("p");
  message.textContent = entry.kind === "folder"
    ? `Да се изтрие ли „${entry.name}“ с цялото ѝ съдържание?`
    : `Да се изтрие ли „${entry.name}“?`;
  content.replaceChildren(message);
  showDialog("Потвърди изтриването", "Изтрий", () => deleteEntry(database, entry.id));
  cancel.focus();
}

function errorMessage(error: unknown): string {
  if (error instanceof LibraryError) return error.message;
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    return "Няма достатъчно локално място. Освободете място и опитайте отново.";
  }
  return "Промяната не беше записана. Опитайте отново.";
}

async function change(action: () => Promise<unknown>, inDialog = false): Promise<void> {
  if (busy) return;
  busy = true;
  library.inert = true;
  confirmButton.disabled = true;
  cancel.disabled = true;
  storageStatus.textContent = "";
  dialogError.textContent = "";
  try {
    try {
      await action();
    } catch (error) {
      (inDialog ? dialogError : storageStatus).textContent = errorMessage(error);
      return;
    }
    if (inDialog) dialog.close();
    try {
      [entries, tagState] = await Promise.all([listEntries(database), readLibraryTags(database)]);
      render();
      storageStatus.textContent = "Промяната е запазена.";
    } catch {
      storageStatus.textContent = "Промяната е запазена. Презаредете страницата, за да обновите списъка.";
    }
  } finally {
    busy = false;
    library.inert = false;
    confirmButton.disabled = false;
    cancel.disabled = false;
    if (inDialog && !dialog.open) folderTitle.focus();
  }
}

async function openLibraryNote(entry: Entry): Promise<void> {
  const position = window.scrollY;
  try {
    await openNote(database, entry, async () => {
      await refresh();
      window.scrollTo(0, position);
    });
  }
  catch (error) { storageStatus.textContent = errorMessage(error); }
}

search.oninput = render;
back.onclick = () => showFolder(entries.find(entry => entry.id === current)?.parentId ?? null, true);
newFolder.onclick = () => nameDialog();
newCalculator.onclick = () => calculators.create();
newNote.onclick = async () => {
  let id: string | undefined;
  await change(async () => { id = await createNote(database, current); });
  const entry = entries.find(item => item.id === id);
  if (entry) await openLibraryNote(entry);
};
addMenu.addEventListener("click", event => {
  if ((event.target as Element).closest("button")) addMenu.open = false;
});
importButton.onclick = () => picker.click();
picker.onchange = () => {
  const files = Array.from(picker.files ?? []);
  picker.value = "";
  const parent = current;
  if (files.length) void change(() => importPDFs(database, parent, files));
};
cancel.onclick = () => dialog.close();
dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
form.onsubmit = event => {
  event.preventDefault();
  if (submit) void change(submit, true);
};

async function load(): Promise<void> {
  try {
    database = await openLibrary();
    [entries, tagState] = await Promise.all([listEntries(database), readLibraryTags(database)]);
    render();
    selectEntries.disabled = false;
    newFolder.disabled = false;
    importButton.disabled = false;
    search.disabled = false;
    zipButton.disabled = false;
    newNote.disabled = newCalculator.disabled = false;
    const navigation = {
      folder: () => current, refresh, openPDF: openDocument, move: (id: string) => moveDialog([id]),
      position: () => ({ folder: current, scroll: window.scrollY, query: search.value, tags: [...tagFilter] }),
      restore: ({ folder, scroll, query, tags }: LibraryPosition) => {
        current = folder;
        search.value = query;
        tagFilter.clear();
        for (const tag of tags) tagFilter.add(tag);
        render();
        folderTitle.focus({ preventScroll: true });
        window.scrollTo(0, scroll);
        // Keep the viewport after the browser finishes restoring its history entry.
        requestAnimationFrame(() => { if (!document.body.classList.contains("calculator-screen-open")) window.scrollTo(0, scroll); });
      },
    };
    calculators = setupCalculators(database, navigation);
    openHTMLCalculator = setupHTMLCalculators(database, navigation);
    updateBackupReminder = setupBackups(database, () => entries.length > 0, refresh);
  } catch (error) {
    storageStatus.textContent = error instanceof LibraryError ? error.message : "Локалното хранилище не е достъпно.";
  }
}

async function refresh(): Promise<void> {
  [entries, tagState] = await Promise.all([listEntries(database), readLibraryTags(database)]);
  render();
}
bindZipImport(zipButton, () => current, () => entries, refresh);
void load();
