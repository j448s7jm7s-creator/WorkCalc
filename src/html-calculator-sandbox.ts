import { parse, parseFragment, serialize } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { HTMLCalculatorError, validateHTMLSource } from "./html-calculator-format.js";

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
      node.attrs = node.attrs.filter(({ name, value }) =>
        !name.startsWith("on") && !discardedAttributes.has(name) &&
        (!urlAttributes.has(name) || /^(?:#|data:)/iu.test(value.trim())));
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
    const onMessage = event => {
      if (event.source !== parent || event.origin !== host || event.data?.type !== namespace + ":state") return;
      window.removeEventListener("message", onMessage);
      enabled = event.data.saved === true;
      receive(event.data.values);
    };
    window.addEventListener("message", onMessage);
    Object.defineProperty(window, "WorkCalc", { value: Object.freeze({
      load: () => saved.then(values => structuredClone(values)),
      save: async values => {
        await saved;
        if (!enabled) return false;
        parent.postMessage({ type: namespace + ":save", values }, host);
        return true;
      }
    }) });
    parent.postMessage({ type: namespace + ":ready" }, host);
    document.addEventListener("DOMContentLoaded", () => {
      for (const drawing of document.querySelectorAll("svg[data-workcalc-zoom], canvas[data-workcalc-zoom]")) {
        const panel = document.createElement("section");
        const actions = document.createElement("div");
        const viewport = document.createElement("div");
        const stage = document.createElement("div");
        const originalStyle = drawing.getAttribute("style");
        viewport.tabIndex = 0;
        viewport.setAttribute("aria-label", "Мащабируем чертеж");
        viewport.style.cssText = "overflow:auto;max-height:70vh;overscroll-behavior:contain";
        drawing.before(panel);
        panel.append(actions, viewport);
        viewport.append(stage);
        stage.append(drawing);
        actions.style.cssText = "display:flex;flex-wrap:wrap;gap:.35rem;margin:.35rem 0";
        let zoom = 1;
        for (const [label, caption, delta] of [["−","Намали чертежа",-.25], ["100%","Побери чертежа",0], ["+","Увеличи чертежа",.25]]) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = label;
          button.setAttribute("aria-label", caption);
          button.style.cssText = "min-width:44px;min-height:44px;font:inherit";
          button.addEventListener("click", () => {
            zoom = delta ? Math.max(.5, Math.min(4, zoom + delta)) : 1;
            stage.style.width = zoom * 100 + "%";
            if (zoom === 1) {
              if (originalStyle === null) drawing.removeAttribute("style");
              else drawing.setAttribute("style", originalStyle);
            } else {
              drawing.style.width = "100%";
              drawing.style.height = "auto";
              drawing.style.maxWidth = drawing.style.maxHeight = "none";
            }
          });
          actions.append(button);
        }
      }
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
    `<script>${bootstrap}</script>`;
  const html = tree.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "html")!;
  const head = html.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "head")!;
  const preambleNodes = parseFragment(head, preamble).childNodes;
  for (const node of preambleNodes) node.parentNode = head;
  head.childNodes.unshift(...preambleNodes);
  return { document: serialize(tree), title };
}
