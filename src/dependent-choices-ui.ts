import { parseDecimal } from "./calculator-display.js";
import { validateChoiceRules, orderedChoiceFields, resolveChoiceRules } from "./dependent-choices.js";
import type { Calculator, Parameter } from "./calculator.js";

export function dependentChoicesEditor(
  model: Calculator, report: (error: unknown) => void,
): HTMLElement {
  const panel = document.createElement("details");
  const title = document.createElement("summary");
  title.textContent = "Падащи менюта";
  panel.append(title);
  const target = document.createElement("select");
  target.setAttribute("aria-label", "Поле за падащо меню");
  const body = document.createElement("div");
  panel.append(target, body);
  panel.addEventListener("toggle", () => {
    if (!panel.open) return;
    const previous = target.value;
    target.replaceChildren(...model.parameters.filter(field =>
      !model.linkedInputs?.some(group => group.base === field.id || Object.hasOwn(group.offsets, field.id))
    ).map(field => new Option(field.label, field.id)));
    if (Array.from(target.options).some(option => option.value === previous)) target.value = previous;
    render();
  });
  function button(label: string, handler: () => void): HTMLButtonElement {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "button";
    control.textContent = label;
    control.onclick = handler;
    return control;
  }
  function labeled(text: string, control: HTMLElement): HTMLLabelElement {
    const label = document.createElement("label");
    control.setAttribute("aria-label", text);
    label.append(text, control);
    return label;
  }
  function apply(field: Parameter, edit: (copy: Parameter) => void): boolean {
    const candidate = structuredClone(model);
    const copy = candidate.parameters.find(item => item.id === field.id)!;
    try {
      edit(copy);
      const defaults = new Map(candidate.parameters.map(item => [item.id, item.default]));
      for (const [id, row] of resolveChoiceRules(orderedChoiceFields(candidate), defaults)) {
        candidate.parameters.find(item => item.id === id)!.default = row.value;
      }
      validateChoiceRules(candidate);
      Object.assign(field, copy);
      for (const key of ["choices", "choiceLabels", "choiceRules"] as const) if (!(key in copy)) delete field[key];
      for (const item of model.parameters) item.default = candidate.parameters.find(source => source.id === item.id)!.default;
      return true;
    } catch (error) { report(error); return false; }
  }

  function render(): void {
    body.replaceChildren();
    const field = model.parameters.find(item => item.id === target.value);
    if (!field) return;
    const values = document.createElement("div");
    function listed(value: number): void {
      const row = document.createElement("div");
      const caption = document.createElement("input");
      caption.setAttribute("aria-label", `Етикет за ${value}`);
      const labels = field!.choiceLabels;
      caption.value = Array.isArray(labels) ? labels[field!.choices!.indexOf(value)] : labels?.[String(value)] ?? "";
      caption.onchange = () => {
        const typed = caption.value.trim();
        const previous = field!.choiceLabels;
        const next = Object.fromEntries(field!.choices!.flatMap((key, index) => {
          const text = key === value ? typed : Array.isArray(previous) ? previous[index] : previous?.[String(key)];
          return text ? [[String(key), text]] : [];
        }));
        field!.choiceLabels = next;
      };
      row.append(document.createTextNode(String(value)), caption, button(`Премахни ${value}`, () => {
        if (apply(field!, copy => {
          const index = copy.choices!.indexOf(value);
          copy.choices = copy.choices!.filter(item => item !== value);
          if (Array.isArray(copy.choiceLabels)) copy.choiceLabels.splice(index, 1);
          else if (copy.choiceLabels) delete copy.choiceLabels[String(value)];
          if (!copy.choices.length) delete copy.choiceLabels;
          if (!copy.choices.length) delete copy.choices;
          else if (!copy.choices.includes(copy.default)) copy.default = copy.choices[0];
        })) render();
      }));
      values.append(row);
    }
    for (const value of field.choices ?? []) listed(value);
    const next = document.createElement("input");
    next.inputMode = "decimal";
    next.setAttribute("aria-label", "Нова числова опция");
    body.append(values, next, button("Добави опция", () => {
      const value = parseDecimal(next.value);
      if (!Number.isFinite(value) || field.choices?.includes(value) ||
        value < (field.min ?? -Infinity) || value > (field.max ?? Infinity) || (field.choices?.length ?? 0) >= 32) return;
      if (apply(field, copy => {
        if (!copy.choices) copy.default = value;
        (copy.choices ??= []).push(value);
        if (Array.isArray(copy.choiceLabels)) copy.choiceLabels.push(String(value));
      })) render();
    }));
    if (!field.choices?.length) return;
    const sources = model.parameters.filter(item => item !== field && item.choices && !item.activeWhen);
    const sourceList = document.createElement("fieldset");
    const present = field.choiceRules?.dependsOn ?? [];
    const checkedSources = new Map<string, HTMLInputElement>();
    for (const source of sources) {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = present.includes(source.id);
      checkedSources.set(source.id, check);
      sourceList.append(labeled(source.label, check));
    }
    const grid = document.createElement("div");
    const rowControls: { selectors: HTMLSelectElement[]; allowed: Map<number, HTMLInputElement>; order: number[]; row: HTMLElement }[] = [];
    function rebuildRows(): void {
      grid.replaceChildren();
      rowControls.length = 0;
      const controllers = selected();
      if (!controllers.length) return;
      function addRow(existing?: { when: number[]; choices: number[] }): void {
        const row = document.createElement("fieldset");
        const selectors = controllers.map((source, index) => {
          const menu = document.createElement("select");
          for (const choice of source.choices!) menu.add(new Option(String(choice), String(choice)));
          menu.value = String(existing?.when[index] ?? source.default);
          row.append(labeled(source.label, menu));
          return menu;
        });
        const allowed = new Map<number, HTMLInputElement>();
        for (const choice of field!.choices!) {
          const check = document.createElement("input");
          check.type = "checkbox";
          check.checked = existing?.choices.includes(choice) ?? false;
          allowed.set(choice, check);
          row.append(labeled(`Разреши ${choice}`, check));
        }
        const item = { selectors, allowed, order: [...new Set([...(existing?.choices ?? []), ...field!.choices!])], row };
        row.append(button("Премахни комбинацията", () => {
          rowControls.splice(rowControls.indexOf(item), 1);
          row.remove();
        }));
        rowControls.push(item);
        grid.insertBefore(row, add);
      }
      const add = button("Добави комбинация", () => addRow());
      grid.append(add);
      if (controllers.map(item => item.id).join(",") === present.join(",")) {
        for (const entry of field!.choiceRules?.rows ?? []) addRow(entry);
      }
    }
    function selected(): Parameter[] {
      const order = [...present, ...sources.map(item => item.id).filter(id => !present.includes(id))];
      return order.flatMap(id => checkedSources.get(id)?.checked ? [sources.find(item => item.id === id)!] : []);
    }
    for (const check of checkedSources.values()) check.onchange = rebuildRows;
    rebuildRows();
    body.append(document.createTextNode("Определящи менюта"), sourceList, grid, button("Приложи правилата", () => {
      const controllers = selected();
      if (apply(field, copy => {
        if (!controllers.length) delete copy.choiceRules;
        else copy.choiceRules = {
          dependsOn: controllers.map(item => item.id),
          rows: rowControls.map(({ selectors, allowed, order }) => ({
            when: selectors.map(control => Number(control.value)),
            choices: order.filter(choice => allowed.get(choice)?.checked),
          })),
        };
      })) render();
    }));
  }
  target.onchange = render;
  return panel;
}
