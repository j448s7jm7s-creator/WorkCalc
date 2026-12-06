interface ReleaseControls {
  status: HTMLElement;
  details: HTMLDetailsElement;
  check: HTMLButtonElement;
  apply: HTMLButtonElement;
  settle: () => Promise<boolean>;
}

function installed(worker: ServiceWorker): Promise<boolean> {
  return new Promise(resolve => {
    function inspect(): void {
      if (!["installed", "activated", "redundant"].includes(worker.state)) return;
      worker.removeEventListener("statechange", inspect);
      resolve(worker.state !== "redundant");
    }
    worker.addEventListener("statechange", inspect);
    inspect();
  });
}

export async function registerPWA(offline: HTMLElement, controls: ReleaseControls): Promise<void> {
  if (!("serviceWorker" in navigator)) {
    offline.textContent = "Офлайн достъпът изисква браузър с поддръжка на Service Worker и HTTPS.";
    return;
  }
  const { status, details, check, apply, settle } = controls;
  function report(message: string): void {
    status.textContent = message;
    status.hidden = false;
  }
  try {
    const serviceWorker = navigator.serviceWorker;
    const registration = await serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" });
    let applying = false;
    let controllerTimeout: ReturnType<typeof setTimeout>;
    function showUpdate(): void {
      apply.hidden = !registration.waiting || !serviceWorker.controller;
      if (!apply.hidden && !applying) {
        details.open = true;
        report("Налична е нова версия.");
      }
    }
    function watch(): void {
      registration.installing?.addEventListener("statechange", showUpdate);
      showUpdate();
    }
    registration.addEventListener("updatefound", watch);
    serviceWorker.addEventListener("controllerchange", () => {
      if (applying) {
        clearTimeout(controllerTimeout);
        location.reload();
      }
      else showUpdate();
    });
    watch();

    check.onclick = async () => {
      check.disabled = true;
      report("Проверка за обновяване…");
      try {
        await registration.update();
        const incoming = registration.installing;
        if (incoming && !(await installed(incoming))) throw new Error("Installation failed");
        showUpdate();
        if (apply.hidden) report("Заредената версия е актуална.");
      } catch {
        report("Проверката е неуспешна. Опитайте отново с интернет връзка.");
      } finally {
        check.disabled = false;
      }
    };

    apply.onclick = async () => {
      const waiting = registration.waiting;
      if (!waiting || applying) return;
      applying = true;
      apply.disabled = true;
      check.disabled = true;
      // Block new edits while the existing IndexedDB transactions drain.
      const surfaces = document.querySelectorAll<HTMLElement>("header, main");
      const blockers = Array.from(surfaces);
      blockers.forEach(element => { element.inert = true; });
      function unlock(): void {
        applying = false;
        blockers.forEach(element => { element.inert = false; });
        apply.disabled = false;
        check.disabled = false;
      }
      try {
        if (!(await settle())) {
          report("Приключете текущата работа и опитайте отново.");
          return;
        }
        report("Обновяване…");
        const response = await new Promise<string>((resolve, reject) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => {
            channel.port1.close();
            reject(new Error("Update activation timed out"));
          }, 8000);
          channel.port1.onmessage = event => {
            clearTimeout(timer);
            channel.port1.close();
            resolve(event.data);
          };
          waiting.postMessage("activate-update", [channel.port2]);
        });
        if (response === "activating") {
          controllerTimeout = setTimeout(() => {
            unlock();
            report("Обновяването изчаква. Ако остане така, отворете WorkCalc отново.");
          }, 15000);
          return;
        }
        report("Затворете другите прозорци на WorkCalc и опитайте отново.");
      } catch {
        report("Обновяването е прекъснато. Проверете за нова версия отново.");
      } finally {
        if (status.textContent !== "Обновяване…") unlock();
      }
    };

    if (!registration.active && registration.installing && !(await installed(registration.installing))) {
      throw new Error("Service Worker installation failed");
    }
    await serviceWorker.ready;
    offline.textContent = "Готово за работа офлайн";
    check.disabled = false;
    showUpdate();
  } catch {
    offline.textContent = "Офлайн достъпът не е подготвен. Заредете страницата отново с интернет връзка.";
  }
}
