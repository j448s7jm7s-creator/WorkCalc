import { readBackupState } from "./backup-storage.js";
import type { BackupMessage } from "./backup-worker.js";

export function setupBackups(database: IDBDatabase, hasEntries: () => boolean, refresh: () => Promise<void>): () => void {
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = byId<HTMLDialogElement>("backup-dialog");
  const opener = byId<HTMLButtonElement>("backup-open");
  const create = byId<HTMLButtonElement>("backup-create");
  const choose = byId<HTMLButtonElement>("backup-pick");
  const picker = byId<HTMLInputElement>("backup-file");
  const preview = byId<HTMLParagraphElement>("backup-preview");
  const confirmation = byId<HTMLDivElement>("backup-confirmation");
  const replaceLabel = byId<HTMLLabelElement>("backup-replace-label");
  const replace = byId<HTMLInputElement>("backup-replace");
  const before = byId<HTMLButtonElement>("backup-before");
  const restore = byId<HTMLButtonElement>("backup-restore");
  const progress = byId<HTMLProgressElement>("backup-progress");
  const status = byId<HTMLParagraphElement>("backup-status");
  const date = byId<HTMLParagraphElement>("backup-date");
  const reminder = byId<HTMLParagraphElement>("backup-reminder");
  const downloads = byId<HTMLDivElement>("backup-downloads");
  const download = byId<HTMLAnchorElement>("backup-download");
  const share = byId<HTMLButtonElement>("backup-share");
  const cancel = byId<HTMLButtonElement>("backup-cancel");
  const close = byId<HTMLButtonElement>("backup-close");
  let restoreWorker: Worker | undefined;
  let active: Worker | undefined;
  let archiveURL: string | undefined;
  let ready = false;
  let replaces = false;
  let timer: number | undefined;
  const formatDate = new Intl.DateTimeFormat("bg", { dateStyle: "medium", timeStyle: "short" });

  async function updateDate(): Promise<void> {
    try {
      const { latest, revision } = await readBackupState(database);
      date.textContent = latest ? `Последно генериран архив: ${formatDate.format(new Date(latest.date))}.`
        : "Все още няма генериран резервен архив.";
      reminder.textContent = (latest ? latest.revision !== revision : hasEntries())
        ? "Има промени за резервно копие." : "";
    } catch { reminder.textContent = ""; }
  }

  function schedule(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void updateDate(), 150);
  }

  function updateButtons(): void {
    const busy = !!active;
    create.disabled = choose.disabled = close.disabled = before.disabled = replace.disabled = busy;
    restore.disabled = busy || !ready || (replaces && !replace.checked);
    cancel.hidden = !busy;
    if (!busy) cancel.disabled = false;
    progress.hidden = !busy;
  }

  function clearArchive(): void {
    const previous = archiveURL;
    if (previous) window.setTimeout(() => URL.revokeObjectURL(previous), 30_000);
    archiveURL = undefined;
    downloads.hidden = true;
    download.removeAttribute("href");
    share.onclick = null;
  }

  function reset(): void {
    restoreWorker?.terminate();
    restoreWorker = undefined;
    ready = replaces = false;
    preview.textContent = "";
    confirmation.hidden = true;
    replace.checked = false;
    status.textContent = "";
    updateButtons();
  }

  function deliver(blob: Blob, isoDate: string, recorded: boolean): void {
    clearArchive();
    const [day, time] = isoDate.split("T");
    const name = `WorkCalc_Backup_${day}_${time.slice(0, 5).replace(":", "")}.zip`;
    const file = new File([blob], name, { type: "application/zip" });
    const data = { files: [file] };
    archiveURL = URL.createObjectURL(blob);
    download.href = archiveURL;
    download.download = name;
    downloads.hidden = false;
    share.hidden = !navigator.canShare?.(data);
    share.onclick = async () => {
      try { await navigator.share(data); }
      catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) status.textContent = "Споделянето не успя. Използвайте изтеглянето на ZIP.";
      }
    };
    status.textContent = recorded ? "Архивът е генериран и готов за изтегляне или споделяне."
      : "Архивът е готов. Датата на генериране не можа да се запише.";
    schedule();
  }

  function begin(command: { type: "export" } | { type: "inspect"; file: File } | { type: "restore" }): void {
    if (active) return;
    if (command.type === "inspect") { reset(); clearArchive(); }
    let worker: Worker | undefined;
    try {
      worker = command.type === "restore" ? restoreWorker
        : new Worker(new URL("./backup-worker.js", import.meta.url), { type: "module" });
    } catch {
      status.textContent = "Обработката на резервния архив не може да стартира в този браузър.";
      return;
    }
    if (!worker) return;
    if (command.type === "inspect") restoreWorker = worker;
    active = worker;
    progress.removeAttribute("value");
    status.textContent = command.type === "export" ? "Генериране на архив…"
      : command.type === "inspect" ? "Преглед на архива…" : "Проверка и възстановяване…";
    updateButtons();
    function finish(keep = false): void {
      if (!keep) {
        worker?.terminate();
        if (worker === restoreWorker) restoreWorker = undefined;
      }
      active = undefined;
      updateButtons();
    }
    worker.onmessage = ({ data }: MessageEvent<BackupMessage>) => {
      if (data.type === "progress") {
        progress.max = data.total || 1;
        progress.value = data.done;
      } else if (data.type === "preview") {
        const { summary } = data;
        replaces = data.replaces;
        preview.textContent = `${formatDate.format(new Date(summary.date))} · ${summary.folders} папки · ${summary.pdfs} PDF · ${summary.calculators} калк.${summary.html ? ` · ${summary.html} HTML` : ""} · ${summary.notes} бел. · ${new Intl.NumberFormat("bg").format(summary.size)} B`;
        confirmation.hidden = false;
        replaceLabel.hidden = before.hidden = !replaces;
        ready = true;
        status.textContent = "";
        finish(true);
      } else if (data.type === "archive") {
        finish();
        deliver(data.blob, data.date, data.recorded);
      } else if (data.type === "restored") {
        finish();
        reset();
        status.textContent = "Библиотеката е възстановена.";
        void refresh().catch(() => { status.textContent = "Библиотеката е възстановена. Презаредете списъка."; });
        schedule();
      } else {
        const retry = command.type === "restore" && data.type === "cancelled";
        if (!retry && command.type === "restore") { ready = false; confirmation.hidden = true; }
        finish(retry);
        status.textContent = data.type === "cancelled" ? "Операцията е прекратена." : data.message;
      }
    };
    worker.onerror = () => {
      if (command.type === "restore") { ready = false; confirmation.hidden = true; }
      finish();
      status.textContent = "Обработката на резервния архив прекъсна.";
    };
    worker.postMessage(command);
  }

  opener.disabled = false;
  opener.onclick = () => { dialog.showModal(); void updateDate(); };
  create.onclick = before.onclick = () => begin({ type: "export" });
  choose.onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) begin({ type: "inspect", file });
  };
  replace.onchange = updateButtons;
  restore.onclick = () => { if (!restore.disabled) begin({ type: "restore" }); };
  cancel.onclick = () => { cancel.disabled = true; active?.postMessage({ type: "cancel" }); };
  close.onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (active) event.preventDefault(); });
  dialog.addEventListener("close", () => { reset(); clearArchive(); });
  window.addEventListener("focus", schedule);
  window.addEventListener("shopdraw-library-change", schedule);
  schedule();
  return schedule;
}
