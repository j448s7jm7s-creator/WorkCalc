type Point = { x: number; y: number };
type PinchMove = (factor: number, from: Point, to: Point) => void;

// Keep this function self-contained. The HTML viewer embeds it in its trusted
// sandbox bootstrap, where imports are unavailable.
export function watchPinch(surface: Element, move: PinchMove, signal?: AbortSignal): void {
  let pair: { ids: number[]; distance: number; center: Point } | undefined;
  let legacy: { scale: number; center: Point } | undefined;
  const active = { passive: false, signal };
  const cancel = (event: Event) => { if (event.cancelable) event.preventDefault(); };
  const sample = (a: Touch, b: Touch) => ({
    ids: [a.identifier, b.identifier],
    // Viewport CSS coordinates can move or rescale during a WebKit gesture.
    // Use screen-space separation for scale and client coordinates for panning.
    distance: Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY) ||
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    center: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
  });
  surface.addEventListener("touchstart", event => {
    const { touches } = event as TouchEvent;
    if (touches.length < 2) return;
    cancel(event);
    legacy = undefined;
    if (touches.length === 2) pair = sample(touches[0], touches[1]);
  }, active);
  surface.addEventListener("touchmove", event => {
    if (!pair) return;
    const { touches } = event as TouchEvent;
    if (touches.length !== 2) return;
    const [a, b] = Array.from(touches);
    if (!pair.ids.includes(a.identifier) || !pair.ids.includes(b.identifier)) return;
    cancel(event);
    const next = sample(a, b);
    if (pair.distance > 0 && next.distance > 0) move(next.distance / pair.distance, pair.center, next.center);
    pair = next;
  }, active);
  for (const type of ["touchend", "touchcancel"]) surface.addEventListener(type, event => {
    if (type === "touchcancel" || (event as TouchEvent).touches.length < 2) pair = undefined;
  }, { passive: true, signal });

  // Safari can send its GestureEvents before the second TouchEvent. Always
  // suppress native zoom here, and use only one source to drive our zoom.
  surface.addEventListener("gesturestart", event => {
    cancel(event);
    if (pair) return;
    const { clientX: x, clientY: y } = event as MouseEvent;
    legacy = { scale: 1, center: { x, y } };
  }, active);
  surface.addEventListener("gesturechange", event => {
    cancel(event);
    if (!legacy || pair) return;
    const { scale, clientX: x, clientY: y } = event as MouseEvent & { scale: number };
    if (!Number.isFinite(scale) || scale <= 0) return;
    const center = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : legacy.center;
    move(scale / legacy.scale, legacy.center, center);
    legacy = { scale, center };
  }, active);
  surface.addEventListener("gestureend", event => { cancel(event); legacy = undefined; }, active);
}
