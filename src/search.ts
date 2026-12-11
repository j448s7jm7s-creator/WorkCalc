import type { Entry } from "./storage.js";

const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase("bg");
const collator = new Intl.Collator("bg", { sensitivity: "base" });

export function libraryLocation(byId: ReadonlyMap<string, Entry>, parentId: string | null): string {
  const path = [];
  let id = parentId;
  while (id !== null) {
    const parent = byId.get(id);
    if (!parent) break;
    path.push(parent.name);
    id = parent.parentId;
  }
  return ["Библиотека", ...path.reverse()].join(" / ");
}

export function searchLibrary(entries: Entry[], query: string, allowEmpty = false): { entry: Entry; location: string }[] {
  const term = fold(query.trim());
  if (!term && !allowEmpty) return [];
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return entries.filter(entry => fold(entry.name).includes(term) ||
    (entry.kind === "note" && fold(entry.noteText ?? "").replace(/\s+/gu, " ").includes(term.replace(/\s+/gu, " "))))
    .sort((a, b) => collator.compare(a.name, b.name))
    .map(entry => ({ entry, location: libraryLocation(byId, entry.parentId) }));
}
