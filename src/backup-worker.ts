import { exportBackup, inspectBackup, unpackBackup } from "./backup-format.js";
import type { BackupSummary } from "./backup-format.js";
import { readBackupState, readLibrarySnapshot, recordGeneratedBackup, replaceLibrary } from "./backup-storage.js";
import { listEntries, openLibrary } from "./storage.js";

type Command = { type: "export" } | { type: "inspect"; file: File } | { type: "restore" } | { type: "cancel" };
export type BackupMessage =
  | { type: "progress"; done: number; total: number }
  | { type: "preview"; summary: BackupSummary; replaces: boolean }
  | { type: "archive"; blob: Blob; date: string; recorded: boolean }
  | { type: "restored" }
  | { type: "cancelled" }
  | { type: "error"; message: string };

const app = self as unknown as {
  postMessage(message: BackupMessage): void;
  onmessage: ((event: MessageEvent<Command>) => void) | null;
};
let controller: AbortController | undefined;
let selected: { file: File; verified: Awaited<ReturnType<typeof inspectBackup>>; revision: string | null } | undefined;

app.onmessage = ({ data }) => {
  if (data.type === "cancel") {
    controller?.abort();
    return;
  }
  if (controller) return;
  controller = new AbortController();
  void work(data, controller.signal).finally(() => { controller = undefined; });
};

function progress(done: number, total: number): void { app.postMessage({ type: "progress", done, total }); }

async function work(command: Exclude<Command, { type: "cancel" }>, signal: AbortSignal): Promise<void> {
  let database: IDBDatabase | undefined;
  try {
    database = await openLibrary();
    signal.throwIfAborted();
    if (command.type === "export") {
      const snapshot = await readLibrarySnapshot(database);
      const date = new Date().toISOString();
      const blob = await exportBackup(snapshot, date, signal, progress);
      signal.throwIfAborted();
      let recorded = true;
      await recordGeneratedBackup(database, date, snapshot.revision).catch(() => { recorded = false; });
      app.postMessage({ type: "archive", blob, date, recorded });
    } else if (command.type === "inspect") {
      const verified = await inspectBackup(command.file, signal);
      const { revision } = await readBackupState(database);
      const current = await listEntries(database);
      signal.throwIfAborted();
      selected = { file: command.file, verified, revision };
      app.postMessage({ type: "preview", summary: verified.summary, replaces: current.length > 0 });
    } else {
      if (!selected) throw new Error("Първо изберете резервен архив.");
      const snapshot = await unpackBackup(selected.file, selected.verified, signal, progress);
      await replaceLibrary(database, snapshot, selected.revision, signal);
      app.postMessage({ type: "restored" });
    }
  } catch (error) {
    if (signal.aborted && error === signal.reason) app.postMessage({ type: "cancelled" });
    else if (error instanceof DOMException && error.name === "QuotaExceededError") {
      app.postMessage({ type: "error", message: "Недостатъчно локално място. Библиотеката е запазена." });
    } else {
      app.postMessage({ type: "error", message: error instanceof Error ? error.message : "Операцията с резервния архив не завърши." });
    }
  } finally { database?.close(); }
}
