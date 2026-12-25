import { autoDiagramBox, diagramScene, shown, svgNode } from "./diagram-svg.js";
import type { DiagramLookup, ViewBox } from "./diagram-svg.js";
import { validDiagram } from "./diagram-format.js";
import type { Diagram } from "./diagram-format.js";
import { watchPinch } from "./pinch-zoom.js";

function button(title: string, action: () => void, text = title): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button";
  button.setAttribute("aria-label", title);
  button.textContent = text;
  button.addEventListener("click", action);
  return button;
}

function chart(diagram: Diagram) {
  const element = document.createElement("div");
  element.className = "diagram-canvas";
  const svg = svgNode("svg", { role: "img", "aria-label": diagram.title, preserveAspectRatio: "xMidYMid meet" });
  const notice = document.createElement("p");
  notice.className = "diagram-notice";
  notice.hidden = true;
  element.append(svg, notice);
  let frame: ViewBox | undefined;
  let scene: ReturnType<typeof diagramScene> | undefined;
  let zoom = 1, x = 0, y = 0;
  let pending = 0;

  function viewport(): void {
    if (!frame || !scene) return;
    const width = frame.width / zoom, height = frame.height / zoom;
    element.classList.toggle("diagram-magnified", zoom > 1);
    const limitX = (frame.width - width) / 2, limitY = (frame.height - height) / 2;
    x = Math.max(-limitX, Math.min(limitX, x));
    y = Math.max(-limitY, Math.min(limitY, y));
    svg.setAttribute("viewBox", [frame.x + (frame.width - width) / 2 + x, frame.y + (frame.height - height) / 2 + y, width, height].join(" "));
    const pixelsPerUnit = Math.min(svg.clientWidth / width, svg.clientHeight / height);
    if (pixelsPerUnit > 0) for (const { label, px } of scene.texts) {
      // Keep fit-to-screen labels readable. Zoom also enlarges them, within a readable range.
      label.setAttribute("font-size", String(px * Math.min(1.7, Math.sqrt(zoom)) / pixelsPerUnit));
    }
  }
  const resize = new ResizeObserver(viewport);
  resize.observe(element);

  const view = {
    element, svg,
    update(read: DiagramLookup): void {
      cancelAnimationFrame(pending);
      scene = diagramScene(diagram, read);
      frame = scene.box;
      const title = svgNode("title");
      title.textContent = diagram.title;
      svg.replaceChildren(title, ...(scene.defs ? [scene.defs] : []), scene.body);
      if (diagram.description) {
        const description = svgNode("desc");
        description.textContent = diagram.description;
        title.after(description);
      }
      notice.hidden = !scene.warning;
      notice.textContent = scene.warning;
      // Measure once after attachment, then keep the viewport geometry separate
      // from form layout and focus. No scrolling is triggered by rendering.
      pending = requestAnimationFrame(() => {
        if (!element.isConnected || !scene) return;
        frame ??= autoDiagramBox(scene.body);
        viewport();
      });
    },
    setZoom(factor: number): void {
      zoom = Math.min(8, Math.max(1, zoom * factor));
      if (zoom === 1) { x = 0; y = 0; }
      viewport();
    },
    fit(): void { zoom = 1; x = 0; y = 0; viewport(); },
    pan(dx: number, dy: number): void {
      if (!frame || zoom === 1) return;
      const scale = svg.getScreenCTM()?.a;
      if (!scale || scale <= 0) return;
      x -= dx / scale;
      y -= dy / scale;
      viewport();
    },
    dispose(): void { cancelAnimationFrame(pending); resize.disconnect(); },
  };
  const pointers = new Map<number, { x: number; y: number }>();
  element.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    element.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  element.addEventListener("pointermove", event => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    if (pointers.size === 1) view.pan(event.clientX - pointer.x, event.clientY - pointer.y);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  });
  element.addEventListener("lostpointercapture", event => { pointers.delete(event.pointerId); });
  watchPinch(element, (factor, from, to) => {
    view.setZoom(factor);
    view.pan(to.x - from.x, to.y - from.y);
  });
  return view;
}

function fullscreen(diagram: Diagram, read: DiagramLookup): HTMLDialogElement {
  const viewer = document.createElement("dialog");
  viewer.className = "diagram-fullscreen";
  viewer.setAttribute("aria-label", diagram.title);
  const title = document.createElement("h2");
  title.textContent = diagram.title;
  const toolbar = document.createElement("header");
  const view = chart(diagram);
  const close = button("Затвори чертежа", () => viewer.close(), "Затвори");
  toolbar.append(close, title, button("Намали чертежа", () => view.setZoom(.8), "−"),
    button("Увеличи чертежа", () => view.setZoom(1.25), "+"), button("Побери чертежа", view.fit, "Побери"));
  view.element.tabIndex = 0;
  view.element.setAttribute("aria-label", "Поле на чертежа");
  view.element.addEventListener("keydown", event => {
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40],
    };
    const delta = offsets[event.key];
    if (delta) { event.preventDefault(); view.pan(...delta); }
  });
  viewer.append(toolbar, view.element);
  document.body.append(viewer);
  viewer.addEventListener("close", () => { view.dispose(); viewer.remove(); }, { once: true });
  viewer.showModal();
  view.update(read);
  return viewer;
}

export function diagramView(item: Diagram, sources: ReadonlySet<string>, read: DiagramLookup) {
  const element = document.createElement("figure");
  element.className = "calculator-layout-diagram";
  // A record might have been imported on another device or restored from ZIP.
  // Never send an unchecked layout value to the SVG renderer.
  if (!validDiagram(item, sources)) {
    element.textContent = "Чертежът съдържа невалидни данни.";
    return { element, refresh() {}, dispose() {} };
  }
  const view = chart(item);
  const caption = document.createElement("figcaption");
  const title = document.createElement("strong");
  title.textContent = item.title;
  let viewer: HTMLDialogElement | undefined;
  caption.append(title, button(`Отвори чертежа · ${item.title}`, () => {
    if (!viewer?.open) viewer = fullscreen(item, read);
  }, "Цял екран"));
  if (item.description) {
    const description = document.createElement("small");
    description.textContent = item.description;
    caption.append(description);
  }
  element.append(caption, view.element);
  let previous: Map<string, number> | undefined;
  return {
    element,
    refresh(): void {
      element.hidden = !shown(item.when, read);
      if (element.hidden) { previous = undefined; return; }
      if (previous && [...previous].every(([id, value]) => Object.is(value, read(id)))) return;
      const measured = new Map<string, number>();
      view.update(id => {
        if (!measured.has(id)) measured.set(id, read(id));
        return measured.get(id)!;
      });
      previous = measured;
    },
    dispose(): void {
      view.dispose();
      if (viewer?.open) viewer.close();
    },
  };
}
