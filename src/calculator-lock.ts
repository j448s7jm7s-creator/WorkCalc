export type LockControl = { button: HTMLButtonElement; set: (locked: boolean) => void };

export function calculatorLock(
  input: HTMLInputElement | HTMLSelectElement, label: string, initial: boolean,
  change: (locked: boolean) => void,
): LockControl {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "calculator-lock";
  let locked = initial;
  function set(value: boolean): void {
    locked = value;
    if (input instanceof HTMLInputElement) input.readOnly = value;
    else input.disabled = value;
    button.setAttribute("aria-label", `${value ? "Отключи" : "Заключи"} ${label}`);
    button.setAttribute("aria-pressed", String(value));
    button.title = button.getAttribute("aria-label")!;
  }
  button.onclick = () => change(!locked);
  set(initial);
  return { button, set };
}
