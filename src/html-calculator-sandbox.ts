import { parse, parseFragment, serialize } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { externalHTMLLink, HTMLCalculatorError, validateHTMLSource } from "./html-calculator-format.js";

type Parent = DefaultTreeAdapterTypes.ParentNode;
type Element = DefaultTreeAdapterTypes.Element;
const omitted = new Set(["base", "link", "iframe", "frame", "frameset", "fencedframe", "portal", "object", "embed", "applet"]);
const urlAttributes = new Set(["src", "href", "poster", "background", "action", "formaction", "cite", "longdesc"]);
const discardedAttributes = new Set(["ping", "srcdoc", "srcset", "imagesrcset", "attributionsrc", "autofocus", "nonce"]);
const htmlNamespace = "http://www.w3.org/1999/xhtml";

// Construction of these peer transports is independent of ordinary CSP fetch
// directives in some browsers. Every executable script includes this guard,
// including if it is copied to another document inheriting our hash policy.
const transportGuard = `(() => {
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection",
    "RTCIceTransport", "RTCDtlsTransport", "RTCSctpTransport", "RTCIceGatherer", "RTCQuicTransport",
    "WebTransport"]) {
    if (typeof globalThis[name] !== "undefined") Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
  }
})();`;

function guardedScript(code: string): string {
  const strict = /^\s*["']use strict["']\s*;/u.test(code) ? '"use strict";\n' : "";
  return strict + transportGuard + "\n" + code;
}

function sanitize(root: Parent): { scripts: string[]; title: string } {
  const scripts: string[] = [];
  let title = "";
  let size = 0;
  const pending: [Parent, number][] = [[root, 0]];
  while (pending.length) {
    const [parent, depth] = pending.pop()!;
    const safe: Parent["childNodes"] = [];
    for (const node of parent.childNodes) {
      if (++size > 16_000 || depth > 80) throw new HTMLCalculatorError("HTML документът има прекалено сложна структура.");
      if (!("tagName" in node)) {
        safe.push(node);
        continue;
      }
      const tag = node.tagName.toLowerCase();
      if (omitted.has(tag) || (tag === "meta" && node.attrs.some(attr => attr.name === "http-equiv"))) continue;
      const scriptType = node.attrs.find(attr => attr.name === "type")?.value.trim().toLowerCase();
      if (tag === "script") {
        if (node.namespaceURI !== htmlNamespace || node.attrs.some(attr => attr.name === "src")) continue;
        if (scriptType === "importmap" || scriptType === "speculationrules") continue;
        if (!scriptType || ["module", "text/javascript", "application/javascript"].includes(scriptType)) {
          const code = node.childNodes.map(child => "value" in child ? child.value : "").join("");
          if (scripts.length >= 128) throw new HTMLCalculatorError("Разрешени са до 128 скрипта в HTML документ.");
          const source = guardedScript(code);
          scripts.push(source);
          node.childNodes = [{ nodeName:"#text", value:source, parentNode:node }];
        }
      }
      node.attrs = node.attrs.filter(({ name, value }) => {
        if (name.startsWith("on") || discardedAttributes.has(name)) return false;
        if (tag === "a" && name === "href") return value.trim().startsWith("#") || !!externalHTMLLink(value);
        return !urlAttributes.has(name) || /^(?:#|data:)/iu.test(value.trim());
      });
      if (tag === "title" && !title && node.namespaceURI === htmlNamespace) {
        title = node.childNodes.map(child => "value" in child ? child.value : "").join("").trim().slice(0,120);
      }
      safe.push(node);
      if (tag === "template" && "content" in node) pending.push([(node as DefaultTreeAdapterTypes.Template).content, depth + 1]);
      pending.push([node as Element, depth + 1]);
    }
    parent.childNodes = safe;
  }
  return { scripts, title };
}

function bridgeScript(parentOrigin: string): string {
  return `(() => {
    const namespace = "workcalc-html-v1";
    const host = ${JSON.stringify(parentOrigin)};
    let enabled = false;
    let receive;
    const saved = new Promise(resolve => { receive = resolve; });
    // The bootstrap runs first. Imported scripts cannot read its capability
    // or the outgoing message sent to the cross-origin host.
    const linkKey = Array.from(crypto.getRandomValues(new Uint32Array(4)), word =>
      word.toString(16).padStart(8, "0")).join("");
    const post = parent.postMessage.bind(parent);
    const onMessage = event => {
      if (event.source !== parent || event.origin !== host || !event.data) return;
      if (event.data.type === namespace + ":viewport") {
        const { width, height } = event.data;
        if (typeof width === "number" && Number.isFinite(width) && width > 0 &&
            typeof height === "number" && Number.isFinite(height) && height > 0) {
          document.documentElement.style.setProperty("--workcalc-fit-width", Math.floor(width * .9) + "px");
          document.documentElement.style.setProperty("--workcalc-fit-height", Math.floor(height * .4) + "px");
        }
      } else if (receive && event.data.type === namespace + ":state") {
        enabled = event.data.saved === true;
        receive(event.data.values);
        receive = undefined;
      }
    };
    window.addEventListener("message", onMessage);
    Object.defineProperty(window, "WorkCalc", { value: Object.freeze({
      load: () => saved.then(values => structuredClone(values)),
      save: async values => {
        await saved;
        if (!enabled) return false;
        post({ type: namespace + ":save", values }, host);
        return true;
      }
    }) });
    post({ type: namespace + ":ready", linkKey }, host);
    function linkAddress(event) {
      const anchor = event.composedPath().find(node => node instanceof Element && node.matches("a[href]"));
      return anchor?.getAttribute("href")?.trim() ?? "";
    }
    for (const type of ["click", "auxclick"]) document.addEventListener(type, event => {
      const href = linkAddress(event);
      if (!href || href.startsWith("#")) return;
      event.preventDefault();
      if (/^https?[:][/][/]/i.test(href)) {
        event.stopImmediatePropagation();
        const primary = type === "click" && (event.button === 0 || event.button === -1);
        const middle = type === "auxclick" && event.button === 1;
        if (event.isTrusted && (primary || middle)) post({ type: namespace + ":link", linkKey, href }, host);
      }
    }, { capture: true });
    document.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0) return;
      const href = linkAddress(event);
      if (!href.startsWith("#")) return;
      // Keep local anchors out of the parent tab's joint session history.
      event.preventDefault();
      if (href === "#") window.scrollTo(0, 0);
      else {
        let id = href.slice(1);
        try { id = decodeURIComponent(id); } catch {}
        document.getElementById(id)?.scrollIntoView();
      }
    });
    document.addEventListener("DOMContentLoaded", () => {
      const enhanced = new WeakSet();
      const drawings = "img, svg, canvas";
      const minimumZoom = .5;
      const maximumZoom = 4;
      function enhance(drawing) {
        if (enhanced.has(drawing) || drawing.parentElement?.closest("svg")) return;
        enhanced.add(drawing);
        const vector = drawing.localName === "svg";
        if (vector && !drawing.hasAttribute("viewBox")) {
          const width = drawing.getAttribute("width")?.replace(/px$/i, "");
          const height = drawing.getAttribute("height")?.replace(/px$/i, "");
          if (Number(width) > 0 && Number(height) > 0) drawing.setAttribute("viewBox", "0 0 " + width + " " + height);
          else {
            try {
              const bounds = drawing.getBBox();
              if (bounds.width && bounds.height) drawing.setAttribute("viewBox", [bounds.x,bounds.y,bounds.width,bounds.height].join(" "));
            } catch {}
          }
        }
        let zoom = minimumZoom;
        let viewport;
        let fit;
        let originalStyle;
        let decrease;
        let resetZoom;
        let increase;
        const media = drawing.closest("picture") ?? drawing;
        const preferred = drawing.getBoundingClientRect();
        const marked = drawing.hasAttribute("data-workcalc-zoom");
        const initialWidth = preferred.width;
        function fitDrawing() {
          if (zoom !== minimumZoom) return;
          const source = vector ? drawing.viewBox.baseVal : drawing;
          const width = drawing.localName === "img" ? drawing.naturalWidth : source.width;
          const height = drawing.localName === "img" ? drawing.naturalHeight : source.height;
          if (!width || !height || !Number.isFinite(width / height)) return;
          if (!marked && preferred.width > 0 && preferred.width <= 44 && preferred.height <= 44) return;
          const maximum = vector ? initialWidth || width : Math.min(width, initialWidth || width);
          const ratio = width / height;
          const style = drawing.style;
          style.setProperty("display", "block", "important");
          style.setProperty("box-sizing", "border-box", "important");
          style.setProperty("margin-inline", "auto", "important");
          // Start at the same minimum scale as the zoom-out control.
          style.setProperty("width", "min(" + 90 * minimumZoom + "%, calc(var(--workcalc-fit-width, 90vw) * " + minimumZoom +
            "), " + maximum * minimumZoom + "px, calc(var(--workcalc-fit-height, 40dvh) * " + ratio * minimumZoom + "))", "important");
          style.setProperty("height", "auto", "important");
          style.setProperty("aspect-ratio", String(ratio), "important");
          style.setProperty("min-inline-size", "0", "important");
          style.setProperty("min-block-size", "0", "important");
          style.setProperty("max-inline-size", "90%", "important");
          style.setProperty("max-block-size", "calc(var(--workcalc-fit-height, 40dvh) * " + minimumZoom + ")", "important");
          if (!vector) style.setProperty("object-fit", "contain", "important");
        }
        fitDrawing();
        if (drawing.localName === "img") drawing.addEventListener("load", fitDrawing);
        if (vector || drawing.localName === "canvas") {
          new MutationObserver(fitDrawing).observe(drawing, { attributes: true, attributeFilter: ["viewBox", "width", "height"] });
        }
        function makeViewport() {
          const view = document.createElement("div");
          view.className = "workcalc-html-drawing-viewport";
          view.tabIndex = 0;
          view.setAttribute("aria-label", "Мащабируем чертеж");
          media.before(view);
          view.append(media);
          return view;
        }
        function scale(by) {
          const next = Math.max(minimumZoom, Math.min(maximumZoom, by));
          if (next === zoom) return;
          if (next === minimumZoom) {
            if (originalStyle === undefined) return;
            if (originalStyle === null) drawing.removeAttribute("style");
            else drawing.setAttribute("style", originalStyle);
            originalStyle = undefined;
            fit = undefined;
            viewport.scrollLeft = 0;
            zoom = minimumZoom;
            fitDrawing();
          } else {
            if (!fit) {
              const { width, height } = drawing.getBoundingClientRect();
              if (!width || !height) return;
              fit = { width, height };
              originalStyle = drawing.getAttribute("style");
            }
            viewport ??= makeViewport();
            const relative = next / minimumZoom;
            drawing.style.setProperty("width", fit.width * relative + "px", "important");
            drawing.style.setProperty("height", fit.height * relative + "px", "important");
            drawing.style.setProperty("max-inline-size", "none", "important");
            drawing.style.setProperty("max-block-size", "none", "important");
          }
          zoom = next;
          updateZoomControls();
        }
        function updateZoomControls() {
          if (!resetZoom) return;
          decrease.disabled = zoom === minimumZoom;
          increase.disabled = zoom === maximumZoom;
          resetZoom.textContent = Math.round(100 * zoom) + "%";
        }
        if (marked) {
          viewport = makeViewport();
          const actions = document.createElement("div");
          actions.style.cssText = "display:flex;flex-wrap:wrap;gap:.35rem;margin:.35rem 0";
          viewport.before(actions);
          function zoomButton(label, caption, onClick) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.setAttribute("aria-label", caption);
            button.style.cssText = "min-width:44px;min-height:44px;font:inherit";
            button.addEventListener("click", onClick);
            actions.append(button);
            return button;
          }
          decrease = zoomButton("−", "Намали чертежа", () => scale(zoom - .25));
          resetZoom = zoomButton("", "Побери чертежа", () => scale(minimumZoom));
          increase = zoomButton("+", "Увеличи чертежа", () => scale(zoom + .25));
          updateZoomControls();
        }
        let gesture;
        function distance(event) {
          const a = event.touches[0], b = event.touches[1];
          return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        }
        drawing.addEventListener("touchstart", event => {
          if (event.touches.length !== 2) return;
          const start = distance(event);
          if (!start) return;
          gesture = { start, zoom };
          if (event.cancelable) event.preventDefault();
        }, { passive: false });
        drawing.addEventListener("touchmove", event => {
          if (!gesture || event.touches.length !== 2) return;
          if (event.cancelable) event.preventDefault();
          scale(gesture.zoom * distance(event) / gesture.start);
        }, { passive: false });
        drawing.addEventListener("touchend", () => { gesture = undefined; }, { passive: true });
        drawing.addEventListener("touchcancel", () => { gesture = undefined; }, { passive: true });
        // WebKit can deliver a separate gesture event before the touchmove.
        for (const name of ["gesturestart", "gesturechange"]) drawing.addEventListener(name, event => {
          if (gesture && event.cancelable) event.preventDefault();
        }, { passive: false });
      }
      document.querySelectorAll(drawings).forEach(enhance);
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (!(node instanceof Element) || node.parentElement?.closest("svg")) continue;
          if (node.matches(drawings)) enhance(node);
          else node.querySelectorAll(drawings).forEach(enhance);
        }
      }).observe(document.body, { childList: true, subtree: true });
    }, { once: true });
  })();`;
}

async function scriptHash(source: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(bytes)))}'`;
}

export async function prepareHTMLCalculator(input: string, origin: string): Promise<{ document: string; title: string }> {
  const source = validateHTMLSource(input);
  const tree = parse("<!doctype html>" + source.replace(/^\uFEFF/u, ""));
  const { scripts, title } = sanitize(tree);
  const bootstrap = guardedScript(bridgeScript(origin));
  const hashes = await Promise.all([...new Set([bootstrap, ...scripts])].map(scriptHash));
  const policy = [
    "default-src 'none'", `script-src ${hashes.join(" ")}`, "script-src-attr 'none'",
    "style-src 'unsafe-inline'", "img-src data:", "font-src data:", "media-src data:",
    "connect-src 'none'", "frame-src 'none'", "child-src 'none'", "worker-src 'none'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join("; ");
  // The trusted policy and bootstrap precede all original nodes in the head.
  const preamble = `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
    '<meta http-equiv="X-DNS-Prefetch-Control" content="off"><meta name="color-scheme" content="light dark">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>a[href]{touch-action:manipulation}' +
    'img,canvas,svg:not(svg svg){max-inline-size:90%!important;max-block-size:var(--workcalc-fit-height,40dvh)!important;' +
    'min-inline-size:0!important;min-block-size:0!important;touch-action:pan-x pan-y}' +
    'img,canvas{object-fit:contain!important}' +
    '.workcalc-html-drawing-viewport{display:block;max-inline-size:100%;overflow-x:auto;overflow-y:hidden}</style>' +
    `<script>${bootstrap}</script>`;
  const html = tree.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "html")!;
  const head = html.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "head")!;
  const preambleNodes = parseFragment(head, preamble).childNodes;
  for (const node of preambleNodes) node.parentNode = head;
  head.childNodes.unshift(...preambleNodes);
  return { document: serialize(tree), title };
}
