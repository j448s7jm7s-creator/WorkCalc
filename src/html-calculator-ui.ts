import { HTMLCalculatorError, readHTMLSource, validateHTMLValues } from "./html-calculator-format.js";
import type { HTMLValues } from "./html-calculator-format.js";
import { LibraryError, readHTMLCalculator, saveHTMLCalculator, saveHTMLCalculatorValues } from "./storage.js";
import type { Entry } from "./storage.js";

type Session = {
  source: string;
  prepare: { document: string; title: string };
  parentId: string | null;
  id?: string;
  values: HTMLValues;
};

export function setupHTMLCalculators(
  database: IDBDatabase, folder: () => string | null, refresh: () => Promise<void>,
): (entry: Entry) => Promise<void> {
  const panel = document.querySelector<HTMLDialogElement>("#html-dialog")!;
  const title = document.querySelector<HTMLHeadingElement>("#html-title")!;
  const box = document.querySelector<HTMLDivElement>("#html-content")!;
  const status = document.querySelector<HTMLParagraphElement>("#html-status")!;
  const back = document.querySelector<HTMLButtonElement>("#html-close")!;
  const full = document.querySelector<HTMLButtonElement>("#html-full")!;
  const footer = document.querySelector<HTMLFormElement>("#html-preview-actions")!;
  const name = document.querySelector<HTMLInputElement>("#html-name")!;
  const save = document.querySelector<HTMLButtonElement>("#html-save")!;
  const file = document.querySelector<HTMLInputElement>("#html-picker")!;
  const pick = document.querySelector<HTMLButtonElement>("#import-html")!;
  const paste = document.querySelector<HTMLButtonElement>("#paste-html")!;
  const libraryStatus = document.querySelector<HTMLParagraphElement>("#storage-status")!;

  let current: Session | undefined;
  let frame: HTMLIFrameElement | undefined;
  let pending: HTMLValues | undefined;
  let writing: Promise<void> | undefined;
  let busy = false;
  let generation = 0;
  let focus: HTMLElement | null = null;
  let ready = false;
  let initializing: Promise<unknown> | undefined;

  function report(error: unknown): void {
    const target = panel.open ? status : libraryStatus;
    target.textContent = error instanceof HTMLCalculatorError || error instanceof LibraryError
      ? error.message : "HTML калкулаторът не може да бъде зареден или записан.";
  }

  function flush(): void {
    if (!current?.id || !pending || writing) return;
    const id = current.id;
    const values = pending;
    pending = undefined;
    writing = saveHTMLCalculatorValues(database, id, values).catch(report).finally(() => {
      writing = undefined;
      flush();
    });
  }

  const namespace = "workcalc-html-v1";
  window.addEventListener("message", event => {
    if (!frame || !current || event.source !== frame.contentWindow || event.origin !== "null" ||
      !event.data || typeof event.data !== "object") return;
    if (event.data.type === namespace + ":ready" && !ready) {
      ready = true;
      frame.contentWindow!.postMessage({ type: namespace + ":state", values: current.values, saved: !!current.id }, "*");
    } else if (event.data.type === namespace + ":save" && ready && current.id) {
      try {
        pending = validateHTMLValues(event.data.values);
        current.values = pending;
        flush();
      } catch {
        status.textContent = "HTML калкулаторът изпрати невалидни входни стойности.";
      }
    }
  });

  function reset(): void {
    generation++;
    ready = false;
    current = undefined;
    frame = undefined;
    box.replaceChildren();
    footer.hidden = full.hidden = true;
    panel.classList.remove("html-fullscreen");
    full.setAttribute("aria-pressed", "false");
    status.textContent = "";
  }

  function show(heading: string): void {
    title.textContent = heading;
    if (!panel.open) {
      focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      panel.showModal();
    }
  }

  async function close(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      frame?.remove();
      frame = undefined;
      while (writing || pending) { flush(); await writing; }
    } finally {
      reset();
      panel.close();
      busy = false;
      focus?.focus({ preventScroll: true });
    }
  }

  back.onclick = () => { void close(); };
  panel.addEventListener("cancel", event => { event.preventDefault(); void close(); });
  full.onclick = () => {
    const showing = panel.classList.toggle("html-fullscreen");
    full.textContent = showing ? "Нормален изглед" : "Цял екран";
    full.setAttribute("aria-pressed", String(showing));
  };

  function preview(session: Session, heading: string): void {
    current = session;
    ready = false;
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.allow = "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; fullscreen 'none'";
    frame.title = heading;
    let loaded = false;
    const displayed = frame;
    displayed.addEventListener("load", () => {
      if (frame !== displayed) return;
      if (loaded) {
        frame = undefined;
        displayed.remove();
        status.textContent = "HTML калкулаторът опита да напусне изолирания изглед.";
      }
      loaded = true;
    });
    frame.srcdoc = session.prepare.document;
    full.textContent = "Цял екран";
    full.hidden = false;
    footer.hidden = !!session.id;
    show(heading);
    box.replaceChildren(frame);
  }

  async function prepare(source: string): Promise<Session["prepare"]> {
    const module = await import("./html-calculator-sandbox.js");
    return module.prepareHTMLCalculator(source, location.origin);
  }

  function initialName(text: string): string {
    return text.replace(/[/\\\u0000-\u001f]/gu, " ").trim().slice(0,120) || "HTML калкулатор";
  }

  async function importPreview(input: string | File, parentId: string | null): Promise<void> {
    const attempt = ++generation;
    status.textContent = "";
    try {
      if (typeof input !== "string" && !/\.html?$/iu.test(input.name)) {
        throw new HTMLCalculatorError("Изберете файл с разширение .html или .htm.");
      }
      const source = typeof input === "string" ? input : await readHTMLSource(input);
      const prepared = await prepare(source);
      if (attempt !== generation) return;
      name.value = initialName(prepared.title || (typeof input === "string" ? "" : input.name.replace(/\.html?$/iu, "")));
      preview({ source, prepare: prepared, parentId, values: {} }, "Преглед на HTML калкулатор");
    } catch (error) { if (attempt === generation) report(error); }
  }

  pick.onclick = () => file.click();
  file.onchange = () => {
    const input = file.files?.[0];
    file.value = "";
    if (!input || panel.open || initializing) return;
    const parentId = folder();
    reset();
    show("Импортирай HTML");
    initializing = importPreview(input, parentId).finally(() => { initializing = undefined; });
  };

  paste.onclick = () => {
    if (panel.open || initializing) return;
    reset();
    show("Постави HTML");
    const parentId = folder();
    const label = document.createElement("label");
    label.textContent = "HTML код";
    const source = document.createElement("textarea");
    source.rows = 10;
    source.spellcheck = false;
    source.autocapitalize = "off";
    label.append(source);
    const check = document.createElement("button");
    check.type = "button";
    check.className = "button primary";
    check.textContent = "Преглед";
    check.onclick = () => { void importPreview(source.value, parentId); };
    box.replaceChildren(label, check);
    source.focus();
  };

  footer.onsubmit = async event => {
    event.preventDefault();
    if (!current || current.id || busy) return;
    busy = true;
    save.disabled = true;
    try {
      await saveHTMLCalculator(database, current.parentId, name.value, current.source);
      reset();
      panel.close();
      focus?.focus({ preventScroll: true });
      await refresh();
      libraryStatus.textContent = "HTML калкулаторът е запазен.";
    } catch (error) { report(error); }
    finally { save.disabled = busy = false; }
  };

  pick.disabled = paste.disabled = false;
  return async entry => {
    if (panel.open || initializing) return;
    reset();
    show(entry.name);
    const attempt = generation;
    initializing = (async () => {
      const row = await readHTMLCalculator(database, entry.id);
      const ready = await prepare(row.source);
      if (attempt === generation) preview({
        id: entry.id, source: row.source, prepare: ready, parentId: entry.parentId, values: row.values,
      }, entry.name);
    })();
    try { await initializing; }
    catch (error) { if (attempt === generation) report(error); }
    finally { initializing = undefined; }
  };
}
