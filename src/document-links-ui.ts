import { documentLinks, LibraryError, listEntries, setDocumentLink } from "./storage.js";
import type { Entry } from "./storage.js";
import { libraryLocation } from "./search.js";

type Options = {
  source: Entry;
  quick: HTMLButtonElement;
  manage: HTMLButtonElement;
  navigate: (id: string) => Promise<void>;
  create?: () => Promise<void>;
  active: () => boolean;
};

const dialog = document.querySelector<HTMLDialogElement>("#document-links-dialog")!;
const content = document.querySelector<HTMLDivElement>("#document-links-content")!;
const status = document.querySelector<HTMLParagraphElement>("#document-links-status")!;
const close = document.querySelector<HTMLButtonElement>("#document-links-close")!;
close.onclick = () => dialog.close();
dialog.addEventListener("cancel", event => { if (close.disabled) event.preventDefault(); });

function button(text: string, handler: () => void): HTMLButtonElement {
  const result = document.createElement("button");
  result.className = "button";
  result.type = "button";
  result.textContent = text;
  result.onclick = handler;
  return result;
}

export function attachDocumentLinks(database: IDBDatabase, options: Options): void {
  const { source, quick, manage, active } = options;
  const fromPDF = source.kind === "pdf";
  quick.hidden = true;
  manage.disabled = false;
  void documentLinks(database, source.id).then(result => {
    if (active()) quick.hidden = result.linked.size === 0;
  }).catch(() => {});

  function report(error: unknown): void {
    status.textContent = error instanceof LibraryError ? error.message : "Връзките не могат да бъдат обновени.";
  }

  async function draw(managing: boolean): Promise<void> {
    const [{ candidates, linked }, entries] = await Promise.all([documentLinks(database, source.id), listEntries(database)]);
    if (!active()) return;
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    quick.hidden = linked.size === 0;
    const linkedEntries = candidates.filter(entry => linked.has(entry.id));
    if (!managing && linkedEntries.length === 1) {
      await options.navigate(linkedEntries[0].id);
      return;
    }
    if (!dialog.open) dialog.showModal();
    content.replaceChildren();
    if (!linkedEntries.length) {
      const empty = document.createElement("p");
      empty.textContent = fromPDF ? "Няма свързани калкулатори." : "Няма свързани чертежи.";
      content.append(empty);
    }
    for (const entry of linkedEntries) {
      const row = document.createElement("div");
      row.className = "document-link-row";
      const label = `${entry.name} · ${libraryLocation(byId, entry.parentId)}`;
      row.append(button(label, () => {
        dialog.close();
        void options.navigate(entry.id);
      }));
      if (managing) {
        const remove = button("Премахни връзката", () => void mutate(entry.id, false));
        remove.setAttribute("aria-label", `Премахни връзката с ${entry.name}`);
        row.append(remove);
      }
      content.append(row);
    }
    if (managing) {
      const available = candidates.filter(entry => !linked.has(entry.id));
      if (available.length) {
        const label = document.createElement("label");
        label.textContent = fromPDF ? "Съществуващ калкулатор" : "Съществуващ чертеж";
        const selection = document.createElement("select");
        for (const entry of available) {
          selection.add(new Option(`${entry.name} · ${libraryLocation(byId, entry.parentId)}`, entry.id));
        }
        label.append(selection);
        content.append(label, button("Свържи", () => void mutate(selection.value, true)));
      }
      if (options.create) content.append(button("Създай свързан калкулатор", () => {
        dialog.close();
        void options.create?.();
      }));
    }
  }

  async function mutate(other: string, linked: boolean): Promise<void> {
    if (close.disabled) return;
    close.disabled = content.inert = true;
    try {
      await setDocumentLink(database, fromPDF ? source.id : other, fromPDF ? other : source.id, linked);
      await draw(true);
      status.textContent = linked ? "Връзката е добавена." : "Връзката е премахната.";
    } catch (error) { report(error); }
    finally { close.disabled = content.inert = false; }
  }

  function open(managing: boolean): void {
    if (manage.disabled) return;
    manage.disabled = quick.disabled = true;
    status.textContent = "";
    void draw(managing).catch(error => {
      if (!active()) return;
      content.replaceChildren();
      if (!dialog.open) dialog.showModal();
      report(error);
    }).finally(() => { if (active()) manage.disabled = quick.disabled = false; });
  }
  quick.disabled = false;
  quick.onclick = () => open(false);
  manage.onclick = () => open(true);
}
