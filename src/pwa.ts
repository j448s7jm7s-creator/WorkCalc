export async function registerPWA(offline: HTMLElement, update: HTMLElement): Promise<void> {
  if (!("serviceWorker" in navigator)) {
    offline.textContent = "Офлайн достъпът изисква браузър с поддръжка на Service Worker и HTTPS.";
    return;
  }

  try {
    const serviceWorker = navigator.serviceWorker;
    const registration = await serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" });
    function showUpdate(): void {
      update.hidden = !registration.waiting || !serviceWorker.controller;
    }
    function watch(worker: ServiceWorker | null): void {
      worker?.addEventListener("statechange", showUpdate);
      showUpdate();
    }
    registration.addEventListener("updatefound", () => watch(registration.installing));
    serviceWorker.addEventListener("controllerchange", showUpdate);
    watch(registration.installing);

    if (!registration.active && registration.installing) {
      const worker = registration.installing;
      await new Promise<void>((resolve, reject) => {
        function checkState(): void {
          if (worker.state === "activated") resolve();
          if (worker.state === "redundant") reject(new Error("Service Worker installation failed"));
        }
        worker.addEventListener("statechange", checkState);
        checkState();
      });
    }
    await serviceWorker.ready;
    offline.textContent = "Готово за работа офлайн";
    showUpdate();
  } catch {
    offline.textContent = "Офлайн достъпът не е подготвен. Заредете страницата отново с интернет връзка.";
  }
}
