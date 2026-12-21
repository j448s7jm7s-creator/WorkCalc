import { htmlCalculatorStore } from "./html-calculator-format.js";
import type { HTMLCalculator } from "./html-calculator-format.js";
import { attachPresentation, presentationKey, presentationPrefix, splitPresentation, tagsKey } from "./library-tags.js";
import type { LibraryTags } from "./library-tags.js";
import { calculatorImageStore, readStoredCalculatorAsset, storedCalculatorAsset } from "./calculator-images.js";
import { LibraryError, markLibraryChanged } from "./storage.js";
import type { DocumentLink, Entry, SavedCalculator } from "./storage.js";
import type { Note } from "./note-format.js";

export type LibrarySnapshot = {
  entries: Entry[];
  pdfs: Map<string, Blob>;
  calculators: SavedCalculator[];
  htmlCalculators?: Map<string, HTMLCalculator>;
  calculatorImages?: Map<string, Blob>;
  notes: Map<string, Note>;
  links: DocumentLink[];
  tags?: LibraryTags;
};
export type BackupState = {
  revision: string | null;
  latest?: { date: string; revision: string | null };
};
const dataStores = ["entries", "pdfs", "calculators", "notes", "documentLinks", calculatorImageStore, htmlCalculatorStore] as const;

export function readLibrarySnapshot(database: IDBDatabase): Promise<LibrarySnapshot & { revision: string | null }> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction([...dataStores, "backupState"]);
    const entries = tx.objectStore("entries").getAll();
    const pdfs = tx.objectStore("pdfs");
    const pdfBlobs = pdfs.getAll();
    const pdfKeys = pdfs.getAllKeys();
    const calculators = tx.objectStore("calculators").getAll();
    const html = tx.objectStore(htmlCalculatorStore);
    const htmlKeys = html.getAllKeys();
    const htmlValues = html.getAll();
    const images = tx.objectStore(calculatorImageStore);
    const imageKeys = images.getAllKeys();
    const imageValues = images.getAll();
    const notes = tx.objectStore("notes");
    const noteValues = notes.getAll();
    const noteKeys = notes.getAllKeys();
    const links = tx.objectStore("documentLinks").getAll();
    const settings = tx.objectStore("backupState");
    const revision = settings.get("revision");
    const tags = settings.get(tagsKey);
    const presentations = new Map<string, IDBRequest>();
    calculators.onsuccess = () => {
      for (const { id } of calculators.result) presentations.set(id, settings.get(presentationKey(id)));
    };
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve({
      entries: entries.result,
      pdfs: new Map(pdfKeys.result.map((key, index) => [String(key), pdfBlobs.result[index]])),
      calculators: calculators.result.map((record: SavedCalculator) => ({
        ...record, definition: attachPresentation(record.definition, presentations.get(record.id)?.result),
      })),
      ...(tags.result?.tags.length ? { tags: {
        tags: tags.result.tags,
        assignments: Object.fromEntries(entries.result.flatMap((entry: Entry) =>
          entry.kind !== "folder" && tags.result.assignments[entry.id]?.length ? [[entry.id, tags.result.assignments[entry.id]]] : [])),
      } } : {}),
      ...(htmlKeys.result.length ? { htmlCalculators: new Map(htmlKeys.result.map((key, index) =>
        [String(key), htmlValues.result[index]])) } : {}),
      calculatorImages: new Map(imageKeys.result.map((key, index) => [String(key), readStoredCalculatorAsset(imageValues.result[index])!])),
      notes: new Map(noteKeys.result.map((key, index) => [String(key), noteValues.result[index]])),
      links: links.result,
      revision: revision.result ?? null,
    });
  });
}

export function readBackupState(database: IDBDatabase): Promise<BackupState> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction("backupState");
    const store = tx.objectStore("backupState");
    const revision = store.get("revision");
    const latest = store.get("latest");
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve({ revision: revision.result ?? null, latest: latest.result });
  });
}

export function recordGeneratedBackup(database: IDBDatabase, date: string, revision: string | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction("backupState", "readwrite");
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve();
    const store = tx.objectStore("backupState");
    const request = store.get("latest");
    request.onsuccess = () => {
      if (!request.result || request.result.date <= date) store.put({ date, revision }, "latest");
    };
  });
}

export async function replaceLibrary(
  database: IDBDatabase, snapshot: LibrarySnapshot, expectedRevision: string | null, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const assets = await Promise.all([...(snapshot.calculatorImages ?? [])].map(async ([key, file]) =>
    [key, await storedCalculatorAsset(file)] as const));
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const tx = database.transaction([...dataStores, "thumbnails", "backupState"], "readwrite");
    let failure: unknown;
    const abort = () => {
      try {
        tx.abort();
        failure = signal?.reason;
      } catch {
        // A completed commit wins over cancellation.
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    tx.onabort = () => {
      signal?.removeEventListener("abort", abort);
      reject(failure ?? tx.error ?? new DOMException("Възстановяването е прекратено.", "AbortError"));
    };
    tx.onerror = event => { failure ??= (event.target as IDBRequest).error; };
    tx.oncomplete = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const revision = tx.objectStore("backupState").get("revision");
    revision.onsuccess = () => {
      try {
        if ((revision.result ?? null) !== expectedRevision) {
          throw new LibraryError("Библиотеката е променена след прегледа. Изберете архива отново.");
        }
        for (const name of [...dataStores, "thumbnails"]) tx.objectStore(name).clear();
        for (const entry of snapshot.entries) tx.objectStore("entries").add(entry);
        for (const [id, file] of snapshot.pdfs) tx.objectStore("pdfs").add(file, id);
        const settings = tx.objectStore("backupState");
        settings.delete(tagsKey);
        const keys = settings.getAllKeys();
        keys.onsuccess = () => {
          for (const key of keys.result) if (typeof key === "string" && key.startsWith(presentationPrefix)) settings.delete(key);
          for (const record of snapshot.calculators) {
            const { plain, presentation } = splitPresentation(record.definition);
            if (presentation) settings.put(presentation, presentationKey(record.id));
            tx.objectStore("calculators").add({ ...record, definition: plain });
          }
          if (snapshot.tags) settings.put(snapshot.tags, tagsKey);
        };
        for (const [key, file] of assets) tx.objectStore(calculatorImageStore).add(file, key);
        for (const [id, html] of snapshot.htmlCalculators ?? []) tx.objectStore(htmlCalculatorStore).add(html, id);
        for (const [id, note] of snapshot.notes) tx.objectStore("notes").add(note, id);
        for (const link of snapshot.links) tx.objectStore("documentLinks").add(link);
        markLibraryChanged(tx);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}
