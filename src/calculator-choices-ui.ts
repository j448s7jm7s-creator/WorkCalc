import type { ChoiceControl } from "./calculator-layout.js";

export function calculatorChoiceControl(
  caption: string,
  initial: readonly number[],
  label: (value: number) => string,
  mode?: ChoiceControl,
) {
  const wrapper = document.createElement("div");
  wrapper.className = "calculator-choice-control";
  const select = document.createElement("select");
  select.setAttribute("aria-label", caption);
  const segments = document.createElement("div");
  segments.className = "calculator-segments";
  if (mode === "segmented") segments.classList.add("calculator-segments-explicit");
  segments.setAttribute("role", "radiogroup");
  segments.setAttribute("aria-label", caption);
  wrapper.append(select, segments);

  let options: readonly number[] = [];
  let buttons: HTMLButtonElement[] = [];

  function update(): void {
    const segmented = buttons.length > 0 && (mode === "segmented" || select.value !== "");
    select.hidden = segmented;
    segments.hidden = !segmented;
    for (const button of buttons) {
      const selected = button.value === select.value;
      button.setAttribute("aria-checked", String(selected));
      button.tabIndex = selected ? 0 : -1;
      button.disabled = select.disabled;
    }
  }

  function showOptions(values: readonly number[]): void {
    if (values.length === options.length && values.every((value, index) => value === options[index])) return;
    options = values;
    select.replaceChildren(...values.map(value => new Option(label(value), String(value))));
    const useButtons = mode === "segmented" || (mode !== "select" && values.length >= 2 && values.length <= 4);
    buttons = useButtons ? values.map((value, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "radio");
      button.textContent = label(value);
      button.value = String(value);
      button.onclick = () => {
        select.value = button.value;
        select.dispatchEvent(new Event("change"));
        update();
      };
      button.onkeydown = event => {
        const offset = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 :
          ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : 0;
        if (!offset) return;
        event.preventDefault();
        const next = buttons[(index + offset + buttons.length) % buttons.length];
        next.click();
        (buttons.find(option => option.value === select.value) ?? next).focus();
      };
      return button;
    }) : [];
    segments.replaceChildren(...buttons);
  }
  showOptions(initial);
  return { wrapper, select, update, showOptions };
}
