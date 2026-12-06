import assert from "node:assert/strict";
import { test } from "node:test";
import { registerPWA } from "../dist/pwa.js";

test("the app reports a waiting release without requesting activation or reloading", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const registration = new EventTarget();
  registration.active = {};
  registration.installing = null;
  registration.waiting = null;
  const serviceWorker = new EventTarget();
  serviceWorker.controller = {};
  serviceWorker.ready = Promise.resolve(registration);
  serviceWorker.register = async (path, options) => {
    assert.equal(path, "./sw.js");
    assert.deepEqual(options, { scope: "./", updateViaCache: "none" });
    return registration;
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker } });
  try {
    const offline = { textContent: "" };
    const update = { hidden: true };
    const apply = { hidden: true };
    await registerPWA(offline, {status: update, apply, check: {}, details: {}});
    assert.equal(offline.textContent, "Готово за работа офлайн");
    assert.equal(apply.hidden, true);
    const newcomer = new EventTarget();
    registration.installing = newcomer;
    registration.dispatchEvent(new Event("updatefound"));
    assert.equal(apply.hidden, true);
    registration.waiting = newcomer;
    registration.installing = null;
    newcomer.dispatchEvent(new Event("statechange"));
    assert.equal(apply.hidden, false);
    registration.waiting = null;
    serviceWorker.dispatchEvent(new Event("controllerchange"));
    assert.equal(apply.hidden, true);
  } finally { Object.defineProperty(globalThis, "navigator", descriptor); }
});
