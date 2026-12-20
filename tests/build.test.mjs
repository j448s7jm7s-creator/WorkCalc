import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const dist = new URL("../dist/", import.meta.url);

test("manifest and installation icons", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.webmanifest", dist), "utf8"));
  assert.equal(manifest.lang, "bg");
  assert.equal(manifest.name, "WorkCalc");
  assert.equal(manifest.short_name, "WorkCalc");
  assert.equal(manifest.id, "./");
  assert.deepEqual(JSON.parse(await readFile(new URL("version.json", dist), "utf8")), { version: "2.6.2" });
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  for (const icon of [...manifest.icons, { src: "icons/apple-touch-icon.png", sizes: "180x180" }]) {
    const png = await readFile(new URL(icon.src, dist));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
  const html = await readFile(new URL("index.html", dist), "utf8");
  assert.match(html, /<html lang="bg">/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /apple-mobile-web-app-title" content="WorkCalc"/);
});

test("worker precaches app resources, isolates cache, and handles offline navigation", async () => {
  const scope = "https://example.test/shopdraw/";
  const handlers = new Map();
  const previous = `shopdraw:${scope}:old`;
  const other = "shopdraw:https://example.test/other/:old";
  const cachesByName = new Map([[previous, new Map()], [other, new Map()]]);
  let claimed = false;
  let offline = false;
  let badDeployment = true;
  let activationRequests = 0;
  let windows = [{ id: "requester", url: scope }];
  async function fetchAsset(request) {
    if (offline) throw new Error("Offline");
    assert.ok(request.url.startsWith(scope));
    const path = request.url.slice(scope.length);
    const bytes = badDeployment && path === "index.html"
      ? Buffer.from("old release from an edge cache") : await readFile(new URL(path, dist));
    const integrity = `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
    if (request.integrity !== integrity) throw new Error("Release integrity mismatch");
    return new Response(bytes);
  }

  runInNewContext(await readFile(new URL("sw.js", dist), "utf8"), {
    URL, Request,
    fetch: fetchAsset,
    self: {
      registration: { scope },
      clients: { claim() { claimed = true; }, async matchAll() { return windows; } },
      skipWaiting() { activationRequests++; return new Promise(() => {}); },
      addEventListener: (type, handler) => handlers.set(type, handler),
    },
    caches: {
      keys: async () => [...cachesByName.keys()],
      delete: async key => cachesByName.delete(key),
      async open(key) {
        if (!cachesByName.has(key)) cachesByName.set(key, new Map());
        const cache = cachesByName.get(key);
        return {
          async addAll(requests) {
            for (const request of requests) cache.set(request.url, await fetchAsset(request));
          },
          match: async url => cache.get(url)?.clone(),
        };
      },
    },
  });

  const dispatch = event => new Promise(resolve => handlers.get(event)({ waitUntil: resolve }));
  assert.equal(handlers.has("message"), true);
  await assert.rejects(dispatch("install"), /integrity mismatch/u);
  assert.deepEqual([...cachesByName.keys()], [previous, other]);
  assert.equal(claimed, false);

  badDeployment = false;
  await dispatch("install");
  assert.equal(cachesByName.has(previous), true);
  assert.equal(claimed, false);
  const responses = [];
  const requestActivation = () => new Promise(resolve => handlers.get("message")({
    data: "activate-update", source: windows[0],
    ports: [{ postMessage: value => responses.push(value) }],
    waitUntil: resolve,
  }));
  windows.push({ id: "second-window", url: scope });
  await requestActivation();
  assert.equal(responses.pop(), "other-windows");
  assert.equal(activationRequests, 0);
  windows.pop();
  await requestActivation();
  assert.equal(responses.pop(), "activating");
  assert.equal(activationRequests, 1);
  await dispatch("activate");
  assert.ok(claimed);
  assert.ok(!cachesByName.has(previous));
  assert.ok(cachesByName.has(other));
  offline = true;

  function intercepted(path, mode = "same-origin", method = "GET") {
    let result;
    handlers.get("fetch")({
      request: { url: new URL(path, scope).href, mode, method },
      respondWith: response => { result = response; },
    });
    return result;
  }

  for (const path of ["", "?offline=1", "index.html", "#calculator=test"]) {
    assert.match(await (await intercepted(path, "navigate")).text(), /Библиотеката е празна/);
  }
  for (const path of ["app.js", "storage.js", "styles.css", "pwa.js", "version.json", "icons/apple-touch-icon.png"]) {
    assert.ok((await intercepted(path)).ok);
  }
  const pdfAssets = await readdir(new URL("pdfjs/", dist), { recursive: true, withFileTypes: true });
  const pdfRoot = new URL("pdfjs/", dist).pathname;
  for (const asset of pdfAssets.filter(entry => entry.isFile())) {
    const path = `pdfjs/${`${asset.parentPath}/${asset.name}`.slice(pdfRoot.length).replace(/^\/+/u, "")}`;
    assert.ok((await intercepted(path))?.ok, path);
  }
  for (const path of ["pdf.js", "viewer.js", "search.js", "zip.js", "zip-worker.js", "zip-dialog.js", "zip-import.js"]) assert.ok((await intercepted(path)).ok);
  for (const path of ["calculator.js", "calculator-ui.js", "document-links-ui.js", "note-ui.js", "note-dom.js", "note-format.js", "calculator-display.js", "formula-builder.js", "formula-ui.js", "formats/calculator-v1.schema.json"]) {
    assert.ok((await intercepted(path)).ok);
  }
  for (const path of ["backup-ui.js", "backup-worker.js", "backup-format.js", "backup-storage.js", "backup-zip.js", "sha256.js"]) {
    assert.ok((await intercepted(path)).ok);
  }
  assert.equal(intercepted("unrelated.pdf"), undefined);
  assert.equal(intercepted("app.js", "same-origin", "POST"), undefined);
});
