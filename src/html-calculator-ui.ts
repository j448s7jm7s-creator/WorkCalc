import { externalHTMLLink, HTMLCalculatorError, readHTMLSource, validateHTMLValues } from "./html-calculator-format.js";
import type { HTMLValues } from "./html-calculator-format.js";
import { LibraryError, listEntries, readHTMLCalculator, saveHTMLCalculator, saveHTMLCalculatorValues } from "./storage.js";
import type { Entry } from "./storage.js";
import type { LibraryPosition } from "./calculator-ui.js";

type Session = {
  source: string;
  prepare: { document: string; title: string };
  parentId: string | null;
  id?: string;
  values: HTMLValues;
};

type HTMLNavigation = {
  folder: () => string | null;
  refresh: () => Promise<void>;
  position: () => LibraryPosition;
  restore: (position: LibraryPosition) => void;
};

export function setupHTMLCalculators(database: IDBDatabase, navigation: HTMLNavigation): (entry: Entry) => Promise<void> {
  const panel = document.querySelector<HTMLDialogElement>("#html-dialog")!;
  const title = document.querySelector<HTMLHeadingElement>("#html-title")!;
  const box = document.querySelector<HTMLDivElement>("#html-content")!;
  const status = document.querySelector<HTMLParagraphElement>("#html-status")!;
  const back = document.querySelector<HTMLButtonElement>("#html-close")!;
  const external = document.querySelector<HTMLAnchorElement>("#html-external")!;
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
  let linkKey: string | undefined;
  let initializing: Promise<unknown> | undefined;
  let libraryPosition: LibraryPosition | undefined;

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

  function openExternalLink(address: unknown): void {
    const url = externalHTMLLink(address);
    if (!url || !panel.open || !current) return;
    // WebKit forwards the user gesture with Window.postMessage. Use it
    // here before doing any asynchronous work or checking userActivation.
    const tab = window.open("about:blank", "_blank");
    if (tab) {
      try {
        tab.opener = null;
        tab.location.replace(url.href);
        external.hidden = true;
        flush();
        return;
      } catch { tab.close(); }
    }
    flush();
    external.href = url.href;
    external.textContent = `Отвори ${url.host} в браузър`;
    external.hidden = false;
    external.focus({ preventScroll: true });
  }
  external.addEventListener("click", () => { flush(); });
  const namespace = "workcalc-html-v1";
  function sendViewport(): void {
    if (!frame || !ready) return;
    const box = frame.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth);
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const width = Math.min(box.right, right) - Math.max(box.left, left);
    const height = Math.min(box.bottom, bottom) - Math.max(box.top, top);
    if (width > 0 && height > 0) {
      frame.contentWindow?.postMessage({ type: namespace + ":viewport", width, height }, "*");
    }
  }
  new ResizeObserver(sendViewport).observe(box);
  window.visualViewport?.addEventListener("resize", sendViewport);
  window.visualViewport?.addEventListener("scroll", sendViewport);
  window.addEventListener("message", event => {
    if (!frame || !current || event.source !== frame.contentWindow || event.origin !== "null" ||
      !event.data || typeof event.data !== "object") return;
    if (event.data.type === namespace + ":ready" && !ready &&
        typeof event.data.linkKey === "string" && /^[a-f0-9]{32}$/u.test(event.data.linkKey)) {
      ready = true;
      linkKey = event.data.linkKey;
      frame.contentWindow!.postMessage({ type: namespace + ":state", values: current.values, saved: !!current.id }, "*");
      sendViewport();
    } else if (event.data.type === namespace + ":link" && linkKey && event.data.linkKey === linkKey) {
      openExternalLink(event.data.href);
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
    linkKey = undefined;
    external.hidden = true;
    external.removeAttribute("href");
    current = undefined;
    libraryPosition = undefined;
    frame = undefined;
    box.replaceChildren();
    footer.hidden = true;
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
      const position = libraryPosition;
      reset();
      panel.close();
      busy = false;
      if (position) navigation.restore(position);
      else focus?.focus({ preventScroll: true });
    }
  }

  function routeId(): string | undefined {
    const route = history.state;
    return route?.workcalcHTML === true && typeof route.id === "string" ? route.id : undefined;
  }
  function backToLibrary(): void {
    if (busy) return;
    if (routeId()) history.back();
    else void close();
  }
  back.onclick = backToLibrary;
  panel.addEventListener("cancel", event => { event.preventDefault(); backToLibrary(); });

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
        linkKey = undefined;
        external.hidden = true;
        displayed.remove();
        status.textContent = "HTML калкулаторът опита да напусне изолирания изглед.";
      }
      loaded = true;
    });
    frame.srcdoc = session.prepare.document;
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
    const parentId = navigation.folder();
    reset();
    show("Импортирай HTML");
    initializing = importPreview(input, parentId).finally(() => { initializing = undefined; });
  };

  paste.onclick = () => {
    if (panel.open || initializing) return;
    reset();
    show("Постави HTML");
    const parentId = navigation.folder();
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
      await navigation.refresh();
      libraryStatus.textContent = "HTML калкулаторът е запазен.";
    } catch (error) { report(error); }
    finally { save.disabled = busy = false; }
  };

  async function openEntry(entry: Entry, push: boolean): Promise<void> {
    if (panel.open || initializing) return;
    reset();
    if (push) {
      const url = new URL(location.href);
      url.hash = `html=${encodeURIComponent(entry.id)}`;
      libraryPosition = navigation.position();
      history.pushState({ workcalcHTML: true, id: entry.id, position: libraryPosition }, "", url);
    } else libraryPosition = history.state?.position;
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
  }
  async function restoreRoute(): Promise<void> {
    const id = routeId();
    if (!id) { if (panel.open) await close(); return; }
    if (current?.id === id || panel.open) return;
    try {
      await initializing?.catch(() => undefined);
      if (routeId() !== id) return;
      const entry = (await listEntries(database)).find(row => row.id === id && row.kind === "html");
      if (routeId() !== id) return;
      if (entry) await openEntry(entry, false);
      else {
        const url = new URL(location.href);
        url.hash = "";
        history.replaceState(null, "", url);
      }
    } catch (error) { report(error); }
  }
  window.addEventListener("popstate", () => { void restoreRoute(); });
  if (routeId()) void restoreRoute();
  pick.disabled = paste.disabled = false;
  return entry => openEntry(entry, true);
}
