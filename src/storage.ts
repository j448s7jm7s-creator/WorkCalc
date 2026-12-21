import { htmlCalculatorStore, validateHTMLSource, validateHTMLValues } from "./html-calculator-format.js";
import type { HTMLCalculator, HTMLValues } from "./html-calculator-format.js";
import { inputActive } from "./input-activation.js";
import { assignImportedTags, attachPresentation, emptyTags, presentationKey, splitPresentation, tagsKey } from "./library-tags.js";
import type { LibraryTags } from "./library-tags.js";
import { libraryDatabaseName } from "./runtime-config.js";
import { calculatorImageKey, calculatorImageStore, detachCalculatorAssets, assetReferences, calculatorAssetBlob, maxCalculatorPDFTotal, readStoredCalculatorAsset, storedCalculatorAsset } from "./calculator-images.js";
import { emptyNote, noteText, validateNote } from "./note-format.js";
import type { Note } from "./note-format.js";
import { CalculatorError, validateCalculator, withCalculatorValues } from "./calculator.js";
import type { Calculator } from "./calculator.js";

export type PDFPosition = { pageNumber: number; left: number; top: number; scale: number | "page-width" };
export type Entry = {
  id: string;
  parentId: string | null;
  name: string;
  kind: "folder" | "pdf" | "calculator" | "note" | "html";
  lastPage?: number;
  pdfPosition?: PDFPosition;
  noteText?: string;
};

export class LibraryError extends Error {}

const alphabet = new Intl.Collator("bg", { sensitivity: "base" });
const nameKey = (name: string) => name.normalize("NFC").toLocaleLowerCase("bg");

export function children(entries: Entry[], parentId: string | null): Entry[] {
  return entries.filter(entry => entry.parentId === parentId)
    .sort((a, b) => alphabet.compare(a.name, b.name));
}

function entryById(entries: Entry[], id: string): Entry {
  const entry = entries.find(item => item.id === id);
  if (!entry) throw new LibraryError("Елементът вече не съществува.");
  return entry;
}

function checkParent(entries: Entry[], parentId: string | null, movingId?: string): void {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const visited = new Set<string>();
  while (parentId !== null) {
    if (parentId === movingId || visited.has(parentId)) {
      throw new LibraryError("Папка не може да се премести в себе си или в своя подпапка.");
    }
    const parent = byId.get(parentId);
    if (parent?.kind !== "folder") throw new LibraryError("Избраната папка вече не съществува.");
    visited.add(parentId);
    parentId = parent.parentId;
  }
}

function cleanName(value: string): string {
  const name = value.trim().normalize("NFC");
  if (!name || name === "." || name === ".." || /[/\\\u0000-\u001f]/u.test(name)) {
    throw new LibraryError("Въведете име без наклонени черти или контролни знаци.");
  }
  return name;
}

function requireAvailable(entries: Entry[], parentId: string | null, name: string, except?: string): void {
  if (entries.some(item => item.parentId === parentId && item.id !== except && nameKey(item.name) === nameKey(name))) {
    throw new LibraryError("В тази папка вече има елемент със същото име.");
  }
}

export function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(libraryDatabaseName, 9);
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) request.result.createObjectStore("entries", { keyPath: "id" });
      if (event.oldVersion < 2) request.result.createObjectStore("pdfs");
      if (event.oldVersion < 3) request.result.createObjectStore("thumbnails");
      if (event.oldVersion < 4) request.result.createObjectStore("calculators", { keyPath: "id" });
      if (event.oldVersion < 5) request.result.createObjectStore("documentLinks", { keyPath: "id" });
      if (event.oldVersion < 6) request.result.createObjectStore("notes");
      if (event.oldVersion < 7) request.result.createObjectStore("backupState");
      if (event.oldVersion < 8) request.result.createObjectStore(calculatorImageStore);
      if (event.oldVersion < 9) request.result.createObjectStore(htmlCalculatorStore);
      const tx = request.transaction!;
      if (event.oldVersion === 4) migrateCalculators(tx);
      else if (event.oldVersion >= 5 && event.oldVersion < 8) migrateCalculatorImages(tx);
    };
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new LibraryError("Затворете другите отворени прозорци на WorkCalc и презаредете страницата."));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  });
}

type Operation<T> = (entries: Entry[], metadata: IDBObjectStore, pdfs: IDBObjectStore, thumbnails: IDBObjectStore, tx: IDBTransaction) => T;

function transaction<T>(database: IDBDatabase, mode: IDBTransactionMode, operation: Operation<T>, signal?: AbortSignal, extraStores: string[] = [], track = true): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const tracked = mode === "readwrite" && track;
    const stores = new Set(["entries", "pdfs", "thumbnails", ...extraStores]);
    if (tracked) stores.add("backupState");
    const tx = database.transaction([...stores], mode);
    const metadata = tx.objectStore("entries");
    const pdfs = tx.objectStore("pdfs");
    const request = metadata.getAll();
    let result: T;
    let failure: unknown;
    const cancel = () => {
      try {
        tx.abort();
        failure = signal?.reason;
      } catch {
        // A transaction that has already committed reports its successful result.
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    tx.oncomplete = () => {
      signal?.removeEventListener("abort", cancel);
      resolve(result);
    };
    tx.onerror = event => {
      failure ??= (event.target as IDBRequest).error;
    };
    tx.onabort = () => {
      signal?.removeEventListener("abort", cancel);
      reject(failure ?? tx.error ?? new DOMException("Transaction aborted", "AbortError"));
    };
    request.onsuccess = () => {
      try {
        result = operation(request.result, metadata, pdfs, tx.objectStore("thumbnails"), tx);
        if (tracked) markLibraryChanged(tx);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

export function markLibraryChanged(tx: IDBTransaction): void {
  tx.objectStore("backupState").put(crypto.randomUUID(), "revision");
  if (typeof window !== "undefined") {
    tx.addEventListener("complete", () => window.dispatchEvent(new Event("shopdraw-library-change")), { once: true });
  }
}

export function listEntries(database: IDBDatabase): Promise<Entry[]> {
  return transaction(database, "readonly", entries => entries);
}

export function createFolder(database: IDBDatabase, parentId: string | null, value: string): Promise<void> {
  return transaction(database, "readwrite", (entries, metadata) => {
    const name = cleanName(value);
    checkParent(entries, parentId);
    requireAvailable(entries, parentId, name);
    metadata.add({ id: crypto.randomUUID(), parentId, name, kind: "folder" } satisfies Entry);
  });
}

function pdfName(value: string): string {
  const name = cleanName(value);
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

export async function importPDFs(database: IDBDatabase, parentId: string | null, files: File[]): Promise<number> {
  const documents = await Promise.all(files.map(async file => {
    const signature = await file.slice(0, 5).text();
    if (signature !== "%PDF-") throw new LibraryError(`„${file.name}“ не е разпознат като PDF файл.`);
    return { blob: file, name: pdfName(file.name) };
  }));

  return transaction(database, "readwrite", (entries, metadata, pdfs) => {
    checkParent(entries, parentId);
    const used = new Set(children(entries, parentId).map(entry => nameKey(entry.name)));
    for (const document of documents) {
      let name = document.name;
      for (let suffix = 2; used.has(nameKey(name)); suffix++) {
        name = `${document.name.slice(0, -4)} (${suffix}).pdf`;
      }
      used.add(nameKey(name));
      const id = crypto.randomUUID();
      metadata.add({ id, parentId, name, kind: "pdf" } satisfies Entry);
      pdfs.add(document.blob, id);
    }
    return documents.length;
  });
}

export function renameEntry(database: IDBDatabase, id: string, value: string): Promise<void> {
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const entry = entryById(entries, id);
    const name = entry.kind === "pdf" ? pdfName(value) : cleanName(value);
    if ((entry.kind === "calculator" || entry.kind === "html") && name.length > 120) throw new LibraryError("Името може да съдържа до 120 знака.");
    requireAvailable(entries, entry.parentId, name, id);
    metadata.put({ ...entry, name });
    if (entry.kind === "calculator") {
      const calculators = tx.objectStore("calculators");
      const request = calculators.get(id);
      request.onsuccess = () => {
        const record = request.result as SavedCalculator | undefined;
        if (!record) { tx.abort(); return; }
        calculators.put({ ...record, definition: { ...record.definition, name } });
      };
    }
  }, undefined, ["calculators"]);
}

export function moveEntry(database: IDBDatabase, id: string, parentId: string | null): Promise<void> {
  return moveEntries(database, [id], parentId);
}

export function moveEntries(database: IDBDatabase, ids: readonly string[], parentId: string | null): Promise<void> {
  const selected = new Set(ids);
  if (!selected.size) return Promise.resolve();
  return transaction(database, "readwrite", (entries, metadata) => {
    const names = new Set(entries.filter(entry => entry.parentId === parentId && !selected.has(entry.id))
      .map(entry => nameKey(entry.name)));
    const moving = [...selected].map(id => entryById(entries, id));
    for (const entry of moving) {
      checkParent(entries, parentId, entry.id);
      const name = nameKey(entry.name);
      if (names.has(name)) throw new LibraryError("В тази папка вече има елемент със същото име.");
      names.add(name);
    }
    for (const entry of moving) {
      if (entry.parentId !== parentId) metadata.put({ ...entry, parentId });
    }
  });
}

export function deleteEntry(database: IDBDatabase, id: string): Promise<void> {
  return transaction(database, "readwrite", (entries, metadata, pdfs, thumbnails, tx) => {
    const descendants = new Map<string | null, Entry[]>();
    for (const entry of entries) {
      const siblings = descendants.get(entry.parentId);
      if (siblings) siblings.push(entry);
      else descendants.set(entry.parentId, [entry]);
    }
    const removed = new Set<string>();
    const pending = [entryById(entries, id)];
    while (pending.length) {
      const entry = pending.pop()!;
      metadata.delete(entry.id);
      if (entry.kind !== "folder") removed.add(entry.id);
      if (entry.kind === "calculator") {
        const calculators = tx.objectStore("calculators");
        const previous = calculators.get(entry.id);
        previous.onsuccess = () => {
          if (previous.result) for (const assetId of assetReferences(previous.result.definition).keys()) {
            tx.objectStore(calculatorImageStore).delete(calculatorImageKey(entry.id, assetId));
          }
        };
        calculators.delete(entry.id);
      }
      if (entry.kind === "note") tx.objectStore("notes").delete(entry.id);
      if (entry.kind === "html") tx.objectStore(htmlCalculatorStore).delete(entry.id);
      if (entry.kind === "pdf") {
        pdfs.delete(entry.id);
        thumbnails.delete(entry.id);
      }
      for (const child of descendants.get(entry.id) ?? []) pending.push(child);
    }
    if (removed.size) {
      for (const id of removed) tx.objectStore("backupState").delete(presentationKey(id));
      mutateTags(tx, state => { for (const id of removed) delete state.assignments[id]; });
      const links = tx.objectStore("documentLinks");
      const request = links.getAll();
      request.onsuccess = () => {
        for (const link of request.result as DocumentLink[]) {
          if (removed.has(link.pdfId) || removed.has(link.calculatorId)) links.delete(link.id);
        }
      };
    }
  }, undefined, ["calculators", "documentLinks", "notes", calculatorImageStore, htmlCalculatorStore]);
}

function readBlob(database: IDBDatabase, store: "pdfs" | "thumbnails", id: string): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const readPDF = (database: IDBDatabase, id: string) => readBlob(database, "pdfs", id);
export const readThumbnail = (database: IDBDatabase, id: string) => readBlob(database, "thumbnails", id);

export function saveThumbnail(database: IDBDatabase, id: string, thumbnail: Blob): Promise<void> {
  return transaction(database, "readwrite", (entries, _metadata, _pdfs, thumbnails) => {
    if (entries.some(entry => entry.id === id && entry.kind === "pdf")) thumbnails.put(thumbnail, id);
  }, undefined, [], false);
}

export function saveLastPage(database: IDBDatabase, id: string, page: number): Promise<void> {
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const entry = entries.find(item => item.id === id && item.kind === "pdf");
    if (entry && entry.lastPage !== page) {
      const updated = { ...entry, lastPage: page };
      delete updated.pdfPosition;
      metadata.put(updated);
      markLibraryChanged(tx);
    }
  }, undefined, ["backupState"], false);
}

export function savePDFPosition(database: IDBDatabase, id: string, page: number, position: PDFPosition): Promise<void> {
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const entry = entries.find(item => item.id === id && item.kind === "pdf");
    const previous = entry?.pdfPosition;
    if (entry && (entry.lastPage !== page || previous?.pageNumber !== position.pageNumber ||
      previous.left !== position.left || previous.top !== position.top || previous.scale !== position.scale)) {
      metadata.put({ ...entry, lastPage: page, pdfPosition: position });
      markLibraryChanged(tx);
    }
  }, undefined, ["backupState"], false);
}

export function commitZip(
  database: IDBDatabase,
  target: string | null,
  folders: string[][],
  documents: { path: string[]; blob: Blob }[],
  signal?: AbortSignal,
): Promise<{ imported: number; skipped: number; foldersCreated: number }> {
  return transaction(database, "readwrite", (entries, metadata, pdfs) => {
    checkParent(entries, target);
    const siblings = new Map<string | null, Map<string, Entry>>();
    function contents(parent: string | null): Map<string, Entry> {
      let items = siblings.get(parent);
      if (!items) siblings.set(parent, items = new Map());
      return items;
    }
    for (const entry of entries) contents(entry.parentId).set(nameKey(entry.name), entry);
    let foldersCreated = 0;
    function folderPath(path: string[]): string | null {
      let parentId = target;
      for (const name of path) {
        const items = contents(parentId);
        const key = nameKey(name);
        let folder = items.get(key);
        if (folder?.kind === "pdf") {
          throw new LibraryError(`„${name}“ вече съществува като документ в целевата структура.`);
        }
        if (!folder) {
          folder = { id: crypto.randomUUID(), parentId, name, kind: "folder" };
          metadata.add(folder);
          foldersCreated++;
          items.set(key, folder);
        }
        parentId = folder.id;
      }
      return parentId;
    }

    for (const path of folders) folderPath(path);
    let imported = 0;
    for (const { path, blob } of documents) {
      const parentId = folderPath(path.slice(0, -1));
      const name = path[path.length - 1];
      const items = contents(parentId);
      const key = nameKey(name);
      if (items.has(key)) continue;
      const id = crypto.randomUUID();
      const entry: Entry = { id, parentId, name, kind: "pdf" };
      metadata.add(entry);
      pdfs.add(blob, id);
      items.set(key, entry);
      imported++;
    }
    return { imported, skipped: documents.length - imported, foldersCreated };
  }, signal);
}

export type SavedCalculator = { id: string; definition: Calculator };

export function readLibraryTags(database: IDBDatabase): Promise<LibraryTags> {
  return new Promise((resolve, reject) => {
    const request = database.transaction("backupState").objectStore("backupState").get(tagsKey);
    request.onsuccess = () => resolve(request.result ?? emptyTags());
    request.onerror = () => reject(request.error);
  });
}

function mutateTags(tx: IDBTransaction, edit: (state: LibraryTags) => void, expected?: LibraryTags): void {
  const store = tx.objectStore("backupState");
  const request = store.get(tagsKey);
  request.onsuccess = () => {
    const state = request.result ?? emptyTags();
    if (expected && JSON.stringify(state) !== JSON.stringify(expected)) {
      tx.abort();
      return;
    }
    edit(state);
    store.put(state, tagsKey);
  };
}

export async function editLibraryTags(database: IDBDatabase, edit: (state: LibraryTags) => void, expected?: LibraryTags): Promise<void> {
  try {
    await transaction(database, "readwrite", (_entries, _metadata, _pdfs, _thumbnails, tx) => mutateTags(tx, edit, expected));
  } catch (error) {
    if (expected && error instanceof DOMException && error.name === "AbortError") {
      throw new LibraryError("Таговете са променени. Отворете менюто отново след презареждане.");
    }
    throw error;
  }
}

export async function listCalculators(database: IDBDatabase): Promise<SavedCalculator[]> {
  const records = await rawCalculators(database);
  const loaded = await Promise.all(records.map(record => readCalculator(database, record.id)));
  return loaded.filter(record => record !== undefined);
}

function rawCalculators(database: IDBDatabase): Promise<SavedCalculator[]> {
  return new Promise((resolve, reject) => {
    const request = database.transaction("calculators").objectStore("calculators").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function uniqueDocumentName(name: string, used: Set<string>): string {
  let candidate = name;
  for (let index = 2; used.has(nameKey(candidate)); index++) {
    const suffix = ` (${index})`;
    candidate = name.slice(0, 120 - suffix.length) + suffix;
  }
  used.add(nameKey(candidate));
  return candidate;
}

function migrateCalculatorImages(tx: IDBTransaction): void {
  const calculators = tx.objectStore("calculators");
  const images = tx.objectStore(calculatorImageStore);
  const request = calculators.getAll();
  request.onsuccess = () => {
    for (const record of request.result as SavedCalculator[]) {
      const definition = detachCalculatorAssets(record.definition, (assetId, blob) => {
        images.add(blob, calculatorImageKey(record.id, assetId));
      });
      if (definition !== record.definition) calculators.put({ ...record, definition });
    }
  };
}

function migrateCalculators(tx: IDBTransaction): void {
  const metadata = tx.objectStore("entries");
  const calculators = tx.objectStore("calculators");
  const root = metadata.getAll();
  root.onsuccess = () => {
    const used = new Set(children(root.result, null).map(row => nameKey(row.name)));
    const request = calculators.getAll();
    request.onsuccess = () => {
      for (const record of request.result as SavedCalculator[]) {
        const name = uniqueDocumentName(record.definition.name.trim(), used);
        metadata.add({ id: record.id, parentId: null, name, kind: "calculator" } satisfies Entry);
        if (name !== record.definition.name) calculators.put({ ...record, definition: { ...record.definition, name } });
      }
      migrateCalculatorImages(tx);
    };
  };
}

export async function saveCalculators(
  database: IDBDatabase, definitions: Calculator[], editedId?: string,
  destination: { parentId?: string | null; pdfId?: string } = {},
  suppliedImages: ReadonlyMap<string, Blob> = new Map(),
): Promise<string[]> {
  if (!definitions.length || definitions.length > 32 || (editedId !== undefined && definitions.length !== 1)) {
    throw new CalculatorError("Невалиден брой калкулатори за запис.");
  }
  definitions.forEach(validateCalculator);
  const images = new Map<string, Blob>();
  for (const definition of definitions) for (const [assetId, kind] of assetReferences(definition)) {
    const blob = suppliedImages.get(assetId);
    const asset = blob && await calculatorAssetBlob(kind, blob);
    if (!asset) throw new CalculatorError("Файл на калкулатора липсва или е невалиден.");
    images.set(assetId, asset);
  }
  definitions = definitions.map(definition => detachCalculatorAssets(definition, (id, blob) => images.set(id, blob)));
  for (const definition of definitions) {
    let pdfBytes = 0;
    for (const [id, kind] of assetReferences(definition)) if (kind === "pdf") pdfBytes += images.get(id)!.size;
    if (pdfBytes > maxCalculatorPDFTotal) throw new CalculatorError("Вградените PDF файлове надхвърлят общо 128 MiB.");
  }
  const assetData = new Map(await Promise.all([...images].map(async ([id, blob]) =>
    [id, await storedCalculatorAsset(blob)] as const)));
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const calculators = tx.objectStore("calculators");
    const imageStore = tx.objectStore(calculatorImageStore);
    function saveImages(id: string, definition: Calculator): void {
      const next = assetReferences(definition);
      if (editedId !== undefined) {
        const previous = calculators.get(id);
        previous.onsuccess = () => {
          if (previous.result) for (const assetId of assetReferences(previous.result.definition).keys()) {
            if (!next.has(assetId)) imageStore.delete(calculatorImageKey(id, assetId));
          }
        };
      }
      for (const assetId of next.keys()) imageStore.put(assetData.get(assetId)!, calculatorImageKey(id, assetId));
    }
    const importedTags = new Map<string, NonNullable<Calculator["tags"]>>();
    function saveDefinition(id: string, definition: Calculator): void {
      const { plain, presentation, tags } = splitPresentation(definition);
      const state = tx.objectStore("backupState");
      if (presentation) state.put(presentation, presentationKey(id));
      else state.delete(presentationKey(id));
      if (tags?.length) importedTags.set(id, tags);
      calculators.put({ id, definition: plain } satisfies SavedCalculator);
    }
    function saveTags(): void {
      if (importedTags.size) mutateTags(tx, state => {
        for (const [id, tags] of importedTags) assignImportedTags(state, id, tags);
      });
    }
    if (editedId !== undefined) {
      const entry = requireKind(entries, editedId, "calculator");
      const name = definitions[0].name.trim();
      requireAvailable(entries, entry.parentId, name, entry.id);
      metadata.put({ ...entry, name });
      saveImages(entry.id, definitions[0]);
      saveDefinition(entry.id, { ...definitions[0], name });
      saveTags();
      return [entry.id];
    }
    const pdf = destination.pdfId === undefined ? undefined : requireKind(entries, destination.pdfId, "pdf");
    const parentId = pdf ? pdf.parentId : destination.parentId ?? null;
    checkParent(entries, parentId);
    const used = new Set(children(entries, parentId).map(row => nameKey(row.name)));
    const ids = definitions.map(definition => {
      const id = crypto.randomUUID();
      const name = uniqueDocumentName(definition.name.trim(), used);
      metadata.add({ id, parentId, name, kind: "calculator" } satisfies Entry);
      saveImages(id, definition);
      saveDefinition(id, { ...definition, name });
      if (pdf) {
        const link = documentLink(pdf.id, id);
        tx.objectStore("documentLinks").add(link);
      }
      return id;
    });
    saveTags();
    return ids;
  }, undefined, destination.pdfId === undefined ? ["calculators", calculatorImageStore] : ["calculators", "documentLinks", calculatorImageStore]);
}

export function readCalculator(database: IDBDatabase, id: string): Promise<SavedCalculator | undefined> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["calculators", "backupState"]);
    const request = tx.objectStore("calculators").get(id);
    const presentation = tx.objectStore("backupState").get(presentationKey(id));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(request.result && {
      id, definition: attachPresentation(request.result.definition, presentation.result),
    });
  });
}

export function readCalculatorAssets(database: IDBDatabase, record: SavedCalculator): Promise<Map<string, Blob>> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(calculatorImageStore);
    const store = tx.objectStore(calculatorImageStore);
    const images = new Map<string, Blob>();
    for (const id of assetReferences(record.definition).keys()) {
      const request = store.get(calculatorImageKey(record.id, id));
      request.onsuccess = () => {
        const asset = readStoredCalculatorAsset(request.result);
        if (!asset) {
          reject(new CalculatorError("Липсва файл на калкулатора."));
          tx.abort();
          return;
        }
        images.set(id, asset);
      };
    }
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(images);
  });
}

// Keep the existing entry point for callers that read an image-only calculator.
export const readCalculatorImages = readCalculatorAssets;

export function updateCalculatorValues(
  database: IDBDatabase, id: string, values: ReadonlyMap<string, number>,
): Promise<Calculator> {
  const changes = new Map(values);
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["calculators", "backupState"], "readwrite");
    const store = tx.objectStore("calculators");
    const request = store.get(id);
    let definition: Calculator;
    let failure: unknown;
    tx.oncomplete = () => resolve(definition);
    tx.onerror = event => { failure ??= (event.target as IDBRequest).error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new DOMException("Записът бе прекратен.", "AbortError"));
    request.onsuccess = () => {
      try {
        const record = request.result as SavedCalculator | undefined;
        if (!record) throw new CalculatorError("Калкулаторът не е намерен.");
        const stored = new Map(record.definition.parameters.map(field => [field.id, field.default]));
        for (const field of record.definition.parameters) {
          if (!inputActive(field, id => changes.get(id) ?? stored.get(id) ?? NaN)) changes.delete(field.id);
        }
        definition = withCalculatorValues(record.definition, changes);
        store.put({ id, definition } satisfies SavedCalculator);
        const presentation = tx.objectStore("backupState").get(presentationKey(id));
        presentation.onsuccess = () => { definition = attachPresentation(definition, presentation.result); };
        markLibraryChanged(tx);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

export type DocumentLink = { id: string; pdfId: string; calculatorId: string };

function documentLink(pdfId: string, calculatorId: string): DocumentLink {
  return { id: `${pdfId}:${calculatorId}`, pdfId, calculatorId };
}

function requireKind(entries: Entry[], id: string, kind: Entry["kind"]): Entry {
  const entry = entryById(entries, id);
  if (entry.kind !== kind) throw new LibraryError("Невалиден вид документ.");
  return entry;
}

export function setDocumentLink(database: IDBDatabase, pdfId: string, calculatorId: string, linked: boolean): Promise<void> {
  return transaction(database, "readwrite", (entries, _metadata, _pdfs, _thumbnails, tx) => {
    requireKind(entries, pdfId, "pdf");
    requireKind(entries, calculatorId, "calculator");
    const link = documentLink(pdfId, calculatorId);
    const store = tx.objectStore("documentLinks");
    if (linked) store.put(link);
    else store.delete(link.id);
  }, undefined, ["documentLinks"]);
}

export async function documentLinks(database: IDBDatabase, id: string): Promise<{ source: Entry; candidates: Entry[]; linked: Set<string> }> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["entries", "documentLinks"]);
    const metadata = tx.objectStore("entries").getAll();
    const links = tx.objectStore("documentLinks").getAll();
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => {
      try {
        const entries: Entry[] = metadata.result;
        const source = entryById(entries, id);
        if (source.kind !== "calculator" && source.kind !== "pdf") throw new LibraryError("Невалиден вид документ.");
        const fromPDF = source.kind === "pdf";
        const candidates = entries.filter(row => row.kind === (fromPDF ? "calculator" : "pdf"))
          .sort((a, b) => alphabet.compare(a.name, b.name));
        const linked = new Set<string>();
        for (const row of links.result as DocumentLink[]) {
          if (fromPDF && row.pdfId === id) linked.add(row.calculatorId);
          if (!fromPDF && row.calculatorId === id) linked.add(row.pdfId);
        }
        resolve({ source, candidates, linked });
      } catch (error) { reject(error); }
    };
  });
}

export function createNote(database: IDBDatabase, parentId: string | null): Promise<string> {
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    checkParent(entries, parentId);
    const used = new Set(children(entries, parentId).map(row => nameKey(row.name)));
    const id = crypto.randomUUID();
    const name = uniqueDocumentName("Нова бележка", used);
    metadata.add({ id, parentId, name, kind: "note", noteText: "" } satisfies Entry);
    tx.objectStore("notes").add(emptyNote, id);
    return id;
  }, undefined, ["notes"]);
}

export function readNote(database: IDBDatabase, id: string): Promise<Note | undefined> {
  return new Promise((resolve, reject) => {
    const request = database.transaction("notes").objectStore("notes").get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveNote(database: IDBDatabase, id: string, content: Note): Promise<void> {
  validateNote(content);
  const text = noteText(content);
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const entry = requireKind(entries, id, "note");
    tx.objectStore("notes").put(content, id);
    if (entry.noteText !== text) metadata.put({ ...entry, noteText: text });
  }, undefined, ["notes"]);
}

export function duplicateNote(database: IDBDatabase, id: string): Promise<string> {
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const entry = requireKind(entries, id, "note");
    const used = new Set(children(entries, entry.parentId).map(row => nameKey(row.name)));
    const name = uniqueDocumentName(entry.name.slice(0, 110) + " — копие", used);
    const copy = crypto.randomUUID();
    const notes = tx.objectStore("notes");
    const request = notes.get(id);
    request.onsuccess = () => {
      if (!request.result) { tx.abort(); return; }
      metadata.add({ ...entry, id: copy, name });
      notes.add(request.result, copy);
      mutateTags(tx, state => {
        if (state.assignments[id]) state.assignments[copy] = [...state.assignments[id]];
      });
    };
    return copy;
  }, undefined, ["notes"]);
}

export function saveHTMLCalculator(database: IDBDatabase, parentId: string | null, title: string, input: string): Promise<string> {
  const source = validateHTMLSource(input);
  return transaction(database, "readwrite", (entries, metadata, _pdfs, _thumbnails, tx) => {
    const name = cleanName(title);
    if (name.length > 120) throw new LibraryError("Името може да съдържа до 120 знака.");
    checkParent(entries, parentId);
    requireAvailable(entries, parentId, name);
    const id = crypto.randomUUID();
    metadata.add({ id, parentId, name, kind: "html" } satisfies Entry);
    tx.objectStore(htmlCalculatorStore).add({ source, values: {} } satisfies HTMLCalculator, id);
    return id;
  }, undefined, [htmlCalculatorStore]);
}

export function readHTMLCalculator(database: IDBDatabase, id: string): Promise<HTMLCalculator> {
  return new Promise((resolve, reject) => {
    const request = database.transaction(htmlCalculatorStore).objectStore(htmlCalculatorStore).get(id);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => request.result ? resolve(request.result) : reject(new LibraryError("HTML калкулаторът не съществува."));
  });
}

export function saveHTMLCalculatorValues(database: IDBDatabase, id: string, input: HTMLValues): Promise<void> {
  const values = validateHTMLValues(input);
  return new Promise((resolve, reject) => {
    const tx = database.transaction([htmlCalculatorStore, "backupState"], "readwrite");
    const store = tx.objectStore(htmlCalculatorStore);
    const request = store.get(id);
    let missing = false;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(missing ? new LibraryError("HTML калкулаторът не съществува.") : tx.error);
    request.onsuccess = () => {
      const current: HTMLCalculator | undefined = request.result;
      if (!current) { missing = true; tx.abort(); return; }
      store.put({ source: current.source, values } satisfies HTMLCalculator, id);
      markLibraryChanged(tx);
    };
  });
}
