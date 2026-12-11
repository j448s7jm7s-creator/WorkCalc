import { styleEditor, showStyle } from "./document-style-ui.js";
import { parseDecimal } from "./calculator-display.js";
import type { CalculatorResult } from "./calculator.js";

export function editCombinedResult(
  result: CalculatorResult, choices: [string, string][], button: (label: string, handler: () => void) => HTMLButtonElement,
): HTMLElement {
  const block = document.createElement("div");
  block.className = "combined-editor";
  const combined = result.combined!;
  function field(label: string, value: string, change: (value: string) => void): HTMLInputElement {
    const input = document.createElement("input");
    input.setAttribute("aria-label", label);
    input.placeholder = label;
    input.value = value;
    input.oninput = () => change(input.value);
    return input;
  }
  function select(label: string, value: string, list: [string, string][], change: (value: string) => void) {
    const control = document.createElement("select");
    control.setAttribute("aria-label", label);
    for (const [id, title] of list) control.add(new Option(title, id));
    if (value && !list.some(([id]) => id === value)) control.add(new Option(`Липсва: ${value}`, value));
    control.value = value;
    control.onchange = () => change(control.value);
    return control;
  }
  const name = field("Име на детайла", result.label, value => { result.label = value; });
  showStyle(name, result.labelStyle);
  const unit = field("Мерна единица", result.unit ?? "", value => {
    if (value.trim()) result.unit = value.trim(); else delete result.unit;
  });
  const separator = field("Разделител", combined.separator, value => { combined.separator = value; });
  showStyle(separator, result.valueStyle);
  const presets: [string, string][] = [[" / ", "/"], [" × ", "×"], [" — ", "—"], ["custom", "Собствен"]];
  const choice = select("Вид разделител", presets.some(([value]) => value === combined.separator) ? combined.separator : "custom",
    presets, value => { if (value !== "custom") { combined.separator = separator.value = value; } else separator.focus(); });
  const values = document.createElement("div");
  function render(): void {
    values.replaceChildren();
    const refs = [result.ref, ...combined.parts];
    function set(next: string[]): void {
      [result.ref, ...combined.parts] = next;
      render();
    }
    refs.forEach((ref, index) => {
      const row = document.createElement("div");
      row.className = "calculator-layout-controls";
      row.append(select(`Стойност ${index + 1}`, ref, choices, value => {
        refs[index] = value;
        if (index === 0) result.ref = value;
        else combined.parts[index - 1] = value;
      }));
      for (const [shift, label] of [[-1, "Нагоре"], [1, "Надолу"]] as const) {
        const target = index + shift;
        const move = button(`Стойност ${index + 1} · ${label}`, () => {
          [refs[index], refs[target]] = [refs[target], refs[index]];
          set(refs);
        });
        move.textContent = shift < 0 ? "↑" : "↓";
        move.setAttribute("aria-label", `Стойност ${index + 1} · ${label}`);
        move.disabled = target < 0 || target >= refs.length;
        row.append(move);
      }
      const remove = button(`Премахни стойност ${index + 1}`, () => set(refs.filter((_, position) => position !== index)));
      remove.disabled = refs.length === 2;
      row.append(remove);
      values.append(row);
    });
    const add = button("Добави стойност", () => set([...refs, choices[0][0]]));
    add.disabled = refs.length >= 16;
    values.append(add);
  }
  render();
  const amount = field("Постоянно количество", typeof combined.quantity === "number" ? String(combined.quantity) : "", value => {
    if (value.trim()) combined.quantity = parseDecimal(value);
    else delete combined.quantity;
  });
  const quantitySource = select("Източник на количеството", typeof combined.quantity === "object" ? combined.quantity.ref : "",
    [["", "Постоянно количество"], ...choices], value => {
      amount.disabled = !!value;
      if (value) combined.quantity = { ref: value };
      else amount.oninput?.(new Event("input"));
    });
  amount.disabled = !!quantitySource.value;
  const noteText = field("Пояснение", combined.note?.text ?? "", updateNote);
  const equals = field("Равно на", String(combined.note?.when?.equals ?? ""), updateNote);
  const condition = select("Покажи пояснението при", combined.note?.when?.ref ?? "", [["", "Винаги"], ...choices], updateNote);
  equals.disabled = !condition.value;
  function updateNote(): void {
    const text = noteText.value.trim();
    equals.disabled = !condition.value;
    if (!text) delete combined.note;
    else combined.note = { text, ...(condition.value ? { when: { ref: condition.value, equals: parseDecimal(equals.value) } } : {}) };
  }
  block.append(name, unit, values, choice, separator, quantitySource, amount, noteText, condition, equals,
    styleEditor("Форматиране на името", result.labelStyle, style => {
      if (style) result.labelStyle = style; else delete result.labelStyle;
      showStyle(name, style);
    }),
    styleEditor("Форматиране на стойностите", result.valueStyle, style => {
      if (style) result.valueStyle = style; else delete result.valueStyle;
      showStyle(separator, style);
    }));
  return block;
}
