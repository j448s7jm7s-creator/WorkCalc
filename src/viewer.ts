import { attachDocumentLinks } from "./document-links-ui.js";
import { loadPDF } from "./pdf.js";
// @ts-expect-error The vendored browser viewer has no adjacent TypeScript declaration.
import { EventBus, PDFViewer } from "./pdfjs/pdf_viewer.mjs";
import { readPDF, saveLastPage, savePDFPosition } from "./storage.js";
import type { Entry, PDFPosition } from "./storage.js";

const dialog = document.querySelector<HTMLDialogElement>("#pdf-dialog")!;
const container = document.querySelector<HTMLDivElement>("#pdf-scroll")!;
const title = document.querySelector<HTMLHeadingElement>("#pdf-title")!;
const page = document.querySelector<HTMLOutputElement>("#pdf-page")!;
const status = document.querySelector<HTMLParagraphElement>("#pdf-status")!;
const smaller = document.querySelector<HTMLButtonElement>("#pdf-smaller")!;
const larger = document.querySelector<HTMLButtonElement>("#pdf-larger")!;
const share = document.querySelector<HTMLButtonElement>("#pdf-share")!;
const exportButton = document.querySelector<HTMLButtonElement>("#pdf-export")!;

const close = document.querySelector<HTMLButtonElement>("#pdf-close")!;
close.onclick = () => dialog.close();

type LibraryPDF = {
  database: IDBDatabase;
  entry: Entry;
  openCalculator: (id: string) => Promise<void>;
  createCalculator: () => void;
};

export function showPDF(
  database: IDBDatabase, entry: Entry,
  openCalculator: LibraryPDF["openCalculator"], createCalculator: LibraryPDF["createCalculator"],
): Promise<void> {
  return viewPDF(entry.name, () => readPDF(database, entry.id), { database, entry, openCalculator, createCalculator });
}

export function showEmbeddedPDF(name: string, blob: Blob): Promise<void> {
  return viewPDF(name, async () => blob);
}

async function viewPDF(name: string, getBlob: () => Promise<Blob | undefined>, library?: LibraryPDF): Promise<void> {
  const entry = library?.entry;
  if (dialog.open) return;
  const controller = new AbortController();
  const { signal } = controller;
  const eventBus = new EventBus();
  let task: ReturnType<typeof loadPDF> | undefined;
  let viewer: InstanceType<typeof PDFViewer> | undefined;
  let initialized = false;
  let lastPage = entry?.lastPage ?? 1;
  let position: PDFPosition | undefined;
  let positionTimer: number | undefined;
  function persistPosition(): void {
    window.clearTimeout(positionTimer);
    positionTimer = undefined;
    if (!position || !library) return;
    void savePDFPosition(library.database, library.entry.id, lastPage, position).catch(() => {
      if (!signal.aborted) status.textContent = "Позицията не беше запазена.";
    });
  }

  dialog.addEventListener("close", () => {
    persistPosition();
    viewer?.setDocument(null);
    controller.abort();
    void task?.destroy().catch(() => {});
    smaller.onclick = larger.onclick = share.onclick = exportButton.onclick = null;
  }, { once: true });

  title.textContent = name;
  close.setAttribute("aria-label", library ? "Назад към библиотеката" : "Назад към калкулатора");
  page.textContent = "";
  status.textContent = "Зареждане на PDF…";
  exportButton.disabled = smaller.disabled = larger.disabled = true;
  share.hidden = true;
  dialog.showModal();
  const navigate = (next: () => void | Promise<void>) => new Promise<void>((resolve, reject) => {
    dialog.addEventListener("close", () => { Promise.resolve().then(next).then(resolve, reject); }, { once: true });
    dialog.close();
  });
  const quick = document.querySelector<HTMLButtonElement>("#pdf-calculator")!;
  const manage = document.querySelector<HTMLButtonElement>("#pdf-links")!;
  quick.hidden = true;
  manage.hidden = !library;
  if (library) attachDocumentLinks(library.database, {
    source: library.entry, quick, manage,
    active: () => dialog.open && !signal.aborted,
    navigate: id => navigate(() => library.openCalculator(id)),
    create: () => navigate(library.createCalculator),
  });
  try {
    const blob = await getBlob();
    if (signal.aborted || !dialog.open) return;
    if (!blob) throw new Error("Missing PDF");

    const original = new File([blob], name, { type: "application/pdf" });
    exportButton.disabled = false;
    exportButton.onclick = () => {
      const url = URL.createObjectURL(original);
      const link = document.createElement("a");
      link.href = url;
      link.download = original.name;
      dialog.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };
    const shareData = { files: [original] };
    share.hidden = !navigator.canShare?.(shareData);
    share.onclick = async () => {
      try {
        await navigator.share(shareData);
      } catch (error) {
        if (!signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
          status.textContent = "Споделянето не успя. Можете да изтеглите оригиналния PDF.";
        }
      }
    };

    task = loadPDF(blob);
    const pdf = await task.promise;
    const saved = entry?.pdfPosition;
    const anchor = saved && saved.pageNumber >= 1 && saved.pageNumber <= pdf.numPages
      ? await pdf.getPage(saved.pageNumber).catch(() => undefined) : undefined;
    if (signal.aborted || !dialog.open) return;
    viewer = new PDFViewer({
      container,
      eventBus,
      abortSignal: signal,
      annotationMode: 0,
      textLayerMode: 0,
      maxCanvasPixels: 2_500_000,
      maxCanvasDim: 4096,
      enableDetailCanvas: false,
      enableAutoLinking: false,
      removePageBorders: true,
    });
    eventBus.on("pagesinit", () => {
      if (!viewer || signal.aborted) return;
      status.textContent = "";
      viewer.currentScaleValue = "page-width";
      lastPage = Math.max(1, Math.min(lastPage, pdf.numPages));
      viewer.currentPageNumber = lastPage;
      if (saved && anchor) {
        const pageView = viewer.getPageView(saved.pageNumber - 1);
        if (!pageView.pdfPage) pageView.setPdfPage(anchor);
        viewer.currentScaleValue = saved.scale;
        viewer.scrollPageIntoView({
          pageNumber: saved.pageNumber,
          destArray: [null, { name: "XYZ" }, saved.left, saved.top, null],
          ignoreDestinationZoom: true,
        });
      }
      page.textContent = `${lastPage} / ${pdf.numPages}`;
      smaller.disabled = larger.disabled = false;
      initialized = true;
    }, { signal });
    eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      if (!initialized || pageNumber === lastPage) return;
      page.textContent = `${pageNumber} / ${pdf.numPages}`;
      lastPage = pageNumber;
      if (!library) return;
      library.entry.lastPage = pageNumber;
      void saveLastPage(library.database, library.entry.id, pageNumber).catch(() => {
        if (!signal.aborted) status.textContent = "Последната страница не беше запазена.";
      });
    }, { signal });
    eventBus.on("updateviewarea", ({ location }: { location: PDFPosition }) => {
      if (!initialized || !viewer || signal.aborted) return;
      position = {
        pageNumber: location.pageNumber,
        left: location.left,
        top: location.top,
        scale: typeof location.scale === "number" ? viewer.currentScale : "page-width",
      };
      window.clearTimeout(positionTimer);
      positionTimer = window.setTimeout(persistPosition, 250);
    }, { signal });
    eventBus.on("pagerendered", ({ error }: { error?: Error }) => {
      if (error && !signal.aborted) status.textContent = "Страницата не може да бъде показана.";
    }, { signal });
    viewer.setDocument(pdf);
    void viewer.pagesPromise?.catch(() => {
      if (!signal.aborted) status.textContent = "Страниците не могат да бъдат заредени.";
    });
    smaller.onclick = () => viewer?.updateScale({ steps: -1 });
    larger.onclick = () => viewer?.updateScale({ steps: 1 });
    installPinch(container, signal, (factor, origin) => {
      viewer?.updateScale({ scaleFactor: factor, drawingDelay: 100, origin });
    });
  } catch {
    void task?.destroy().catch(() => {});
    if (!signal.aborted) status.textContent = "PDF файлът не може да бъде отворен. Възможно е да е повреден или защитен с парола.";
  }
}

function installPinch(element: HTMLElement, signal: AbortSignal, zoom: (factor: number, origin: number[]) => void): void {
  let previous = 0;
  let frame = 0;
  let factor = 1;
  let origin = [0, 0];
  const distance = (touches: TouchList) =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  element.addEventListener("touchstart", event => {
    if (event.touches.length !== 2) return;
    previous = distance(event.touches);
    if (event.cancelable) event.preventDefault();
  }, { passive: false, signal });
  element.addEventListener("touchmove", event => {
    if (event.touches.length !== 2) return;
    if (event.cancelable) event.preventDefault();
    const next = distance(event.touches);
    if (previous > 0 && next > 0) {
      factor *= next / previous;
      const [a, b] = [event.touches[0], event.touches[1]];
      origin = [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2];
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        zoom(factor, origin);
        factor = 1;
      });
    }
    previous = next;
  }, { passive: false, signal });
  for (const type of ["touchend", "touchcancel"]) {
    element.addEventListener(type, () => { previous = 0; }, { signal });
  }
  signal.addEventListener("abort", () => cancelAnimationFrame(frame), { once: true });
}
