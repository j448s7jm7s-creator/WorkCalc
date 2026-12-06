import { LibraryError, openLibrary } from "./storage.js";
import { importZip, inspectPDFZip } from "./zip-import.js";
import type { ZipMessage } from "./zip-import.js";
import { ZipError } from "./zip.js";
import type { ZipPlan } from "./zip.js";

type Command = { type: "inspect"; file: File } | { type: "import"; target: string | null } | { type: "cancel" };
const worker = self as unknown as {
  postMessage(message: ZipMessage): void;
  onmessage: ((event: MessageEvent<Command>) => void) | null;
};
const controller = new AbortController();
let archive: File | undefined;
let plan: ZipPlan | undefined;
let running = false;

worker.onmessage = ({ data }) => {
  if (data.type === "cancel") {
    controller.abort();
    return;
  }
  if (running) return;
  running = true;
  void process(data).finally(() => { running = false; });
};

async function process(command: Exclude<Command, { type: "cancel" }>): Promise<void> {
  try {
    if (command.type === "inspect") {
      archive = command.file;
      plan = await inspectPDFZip(archive);
      worker.postMessage({ type: "preview", summary: {
        folders: plan.folders.length, documents: plan.files.length, size: plan.size, skipped: plan.skipped,
      } });
      return;
    }
    if (!archive || !plan) return;
    const database = await openLibrary();
    try {
      const result = await importZip(database, archive, plan, command.target, controller.signal, (done, total, bytes, size) => {
        worker.postMessage({ type: "progress", done, total, bytes, size });
      });
      worker.postMessage({ type: "complete", ...result });
    } finally {
      database.close();
    }
  } catch (error) {
    if (controller.signal.aborted && error === controller.signal.reason) {
      worker.postMessage({ type: "cancelled" });
    } else {
      let message = "ZIP архивът не беше импортиран. Библиотеката не е променена.";
      if (error instanceof ZipError || error instanceof LibraryError) message = error.message;
      if (error instanceof DOMException && error.name === "QuotaExceededError") {
        message = "Няма достатъчно локално място за ZIP импорта. Библиотеката не е променена.";
      }
      worker.postMessage({ type: "error", message });
    }
  }
}
