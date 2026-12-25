export function pinch(locator, { screen = 3, client = screen, slide = 0, legacy = false } = {}) {
  return locator.evaluate((element, { screen, client, slide, legacy }) => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    function touch(type, screenSpan, clientSpan, shift = 0) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      event.touches = screenSpan ? [-1, 1].map((sign, identifier) => ({
        identifier, screenX: 200 + sign * screenSpan, screenY: 200,
        clientX: x + sign * clientSpan + shift, clientY: y + shift,
      })) : [];
      return !element.dispatchEvent(event);
    }
    function gesture(type, scale, shift = 0) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x + shift, clientY: y + shift });
      Object.defineProperty(event, "scale", { value: scale });
      return !element.dispatchEvent(event);
    }
    const nativeSuppressed = gesture("gesturestart", 1);
    if (!legacy) touch("touchstart", 20, 20);
    gesture("gesturechange", screen, slide);
    if (!legacy) touch("touchmove", 20 * screen, 20 * client, slide);
    if (!legacy) touch("touchend", 0);
    gesture("gestureend", screen);
    const single = new Event("touchmove", { bubbles: true, cancelable: true });
    single.touches = [{ identifier: 0, clientX: x, clientY: y }];
    return { nativeSuppressed, singlePrevented: !element.dispatchEvent(single) };
  }, { screen, client, slide, legacy });
}
