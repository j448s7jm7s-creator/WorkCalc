import { dependentChoicesEditor } from "./dependent-choices-ui.js";
import { validateLinkedInputs } from "./linked-inputs.js";
import { isDirectResult } from "./formula-builder.js";
import type { LinkedOffset } from "./linked-inputs.js";
import { CalculatorError } from "./calculator-input.js";
import { linkedFields, linkedGroup, linkedValues } from "./linked-inputs.js";
import { showStyle, styleEditor } from "./document-style-ui.js";
import { calculatorLock } from "./calculator-lock.js";
import { CalculatorSession } from "./calculator-session.js";
import { expressionText } from "./calculator-expression.js";
import type { Calculator, Parameter } from "./calculator.js";
import { parseDecimal, resultDescription } from "./calculator-display.js";
import { addFormulaRow, applyFormulaRows, assertUnused, compileFormula, dependsOn, ensureFormulaResult, formulaReferences, formulaRows, freshFormulaId, signs } from "./formula-builder.js";
import type { FormulaRow, Token } from "./formula-builder.js";

const defaultName = "Нов калкулатор";
const format = new Intl.NumberFormat("bg", { maximumSignificantDigits: 12 });
const operators = new Set<Token>(["+", "−", "×", "÷"]);
const ref = (id: string): Token => ({ expression: { ref: id } });

function button(text: string, handler: () => void, label?: string): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "button";
  item.textContent = text;
  if (label) item.setAttribute("aria-label", label);
  item.onclick = handler;
  return item;
}

function input(label: string, value: string, number = false): HTMLInputElement {
  const item = document.createElement("input");
  item.type = "text";
  item.setAttribute("aria-label", label);
  item.value = value;
  if (number) {
    item.inputMode = "decimal";
    item.autocomplete = "off";
    item.placeholder = "0";
  } else item.maxLength = 120;
  return item;
}

function tokenRef(token: Token): string | undefined {
  if (typeof token !== "object" || typeof token.expression !== "object" || !("ref" in token.expression)) return;
  return token.expression.ref;
}

export function formulaEditor(
  definition: Calculator | undefined,
  report: (error: unknown) => void,
): { element: HTMLElement; build: () => Calculator } {
  const draft: Calculator = structuredClone(definition ?? {
    name: "", parameters: [], constants: [], tables: [], formulas: [], results: [],
  });
  const rows = formulaRows(draft);
  const added = new Set<string>();
  const typed = new Map<string, string>();
  let reordered = false;
  function newNumber(): Token {
    const id = freshFormulaId("field");
    draft.parameters.push({ id, label: "Число", default: NaN });
    added.add(id);
    return ref(id);
  }
  function newRow(): FormulaRow {
    const row = addFormulaRow(rows, draft);
    row.tokens.push(newNumber());
    rows.push(row);
    return row;
  }
  if (!rows.length && !definition) newRow();

  const root = document.createElement("div");
  root.className = "formula-editor";
  const name = input("Име на калкулатора", draft.name);
  name.placeholder = "Име на калкулатора";
  name.className = "formula-name";
  const sheets = document.createElement("div");
  sheets.className = "formula-sheets";
  const links = document.createElement("details");
  const linkTitle = document.createElement("summary");
  linkTitle.textContent = "Свързани числови полета";
  const linkControls = document.createElement("div");
  links.append(linkTitle, linkControls);
  const activation = document.createElement("details");
  const activationTitle = document.createElement("summary");
  activationTitle.textContent = "Условно деактивиране";
  const activationControls = document.createElement("div");
  activation.append(activationTitle, activationControls);
  root.append(name, links, activation, dependentChoicesEditor(draft, report), sheets);

  function renderActivation(): void {
    activationControls.replaceChildren();
    for (const field of draft.parameters.filter(field => !linkedGroup(draft, field.id))) {
      const row = document.createElement("div");
      const source = document.createElement("select");
      source.setAttribute("aria-label", `Активирай · ${field.label}`);
      source.add(new Option("Винаги активно", ""));
      for (const candidate of draft.parameters) if (candidate !== field && !candidate.activeWhen && !linkedGroup(draft, candidate.id)) {
        source.add(new Option(candidate.label, candidate.id));
      }
      source.value = field.activeWhen?.ref ?? "";
      const equals = input(`Равно на · ${field.label}`, String(field.activeWhen?.equals ?? ""), true);
      equals.disabled = !source.value;
      function change(): void {
        equals.disabled = !source.value;
        if (!source.value) delete field.activeWhen;
        else field.activeWhen = { ref: source.value, equals: parseDecimal(equals.value) };
        refreshStructure();
      }
      source.onchange = equals.oninput = change;
      row.append(document.createTextNode(field.label), source, equals);
      activationControls.append(row);
    }
  }

  function changeLinked(id: string, value: number, source: HTMLInputElement): boolean {
    const group = linkedGroup(draft, id);
    if (!group) return false;
    let values: Map<string, number>;
    try { values = linkedValues({ ...draft, formulas: currentFormulas() }, group, id, value); }
    catch {
      values = new Map(linkedFields(group).map(key => [key, NaN]));
    }
    for (const [key, next] of values) {
      parameter(key)!.default = next;
      session.setInput(key, next);
      const text = key === id ? source.value : Number.isFinite(next) ? String(next).replace(".", ",") : "";
      typed.set(key, text);
      root.querySelectorAll<HTMLInputElement>(`[data-field-value="${key}"]`).forEach(control => {
        if (control !== source) control.value = text;
      });
    }
    updateResults();
    return true;
  }

  function changeLinkedLock(id: string, locked: boolean): boolean {
    const group = linkedGroup(draft, id);
    if (!group) return false;
    for (const key of linkedFields(group)) {
      if (locked) parameter(key)!.locked = true;
      else delete parameter(key)!.locked;
    }
    render();
    return true;
  }

  function renderLinkedGroups(): void {
    linkControls.replaceChildren();
    for (const group of draft.linkedInputs ?? []) {
      const row = document.createElement("p");
      row.append(linkedFields(group).map(id => parameter(id)?.label ?? id).join(" · "));
      row.append(button("Разкачи", () => {
        draft.linkedInputs = draft.linkedInputs?.filter(item => item !== group);
        render();
      }));
      linkControls.append(row);
    }
    const available = draft.parameters.filter(field => !field.choices && !field.activeWhen && !linkedGroup(draft, field.id));
    if (available.length < 2) return;
    const base = document.createElement("select");
    base.setAttribute("aria-label", "Основно поле");
    for (const field of available) base.add(new Option(field.label, field.id));
    const members = document.createElement("div");
    function chooseMembers(): void {
      members.replaceChildren();
      for (const field of available.filter(item => item.id !== base.value)) {
        const label = document.createElement("label");
        const offset = input(`Отместване · ${field.label}`, "", true);
        offset.placeholder = "Отместване в мм или друга мерна единица";
        offset.dataset.linkOffset = field.id;
        const formula = document.createElement("select");
        formula.setAttribute("aria-label", `Формула за отместване · ${field.label}`);
        formula.dataset.offsetFormula = field.id;
        formula.add(new Option("Постоянно отместване", ""));
        for (const row of rows.filter(row => !isDirectResult(row))) {
          formula.add(new Option(resultName(row) || `Формула ${rows.indexOf(row) + 1}`, row.id));
        }
        formula.onchange = () => { offset.disabled = !!formula.value; };
        label.append(field.label, offset, formula);
        members.append(label);
      }
    }
    base.onchange = chooseMembers;
    chooseMembers();
    linkControls.append(base, members, button("Свържи полетата", () => {
      const offsets: Record<string, LinkedOffset> = Object.fromEntries([...members.querySelectorAll<HTMLInputElement>("[data-link-offset]")]
        .filter(control => !control.disabled && control.value.trim()).map(control => [control.dataset.linkOffset!, parseDecimal(control.value)]));
      for (const select of members.querySelectorAll<HTMLSelectElement>("[data-offset-formula]")) {
        if (select.value) offsets[select.dataset.offsetFormula!] = { ref: select.value };
      }
      if (!Object.keys(offsets).length) return;
      const group = { base: base.value, offsets };
      const main = parameter(base.value)!;
      try {
        const model = build();
        const values = linkedValues(model, group, main.id, main.default);
        validateLinkedInputs({ ...model, linkedInputs: [...model.linkedInputs ?? [], group],
          parameters: model.parameters.map(field => values.has(field.id)
            ? { ...field, default: values.get(field.id)!, locked: main.locked === true } : field) });
        for (const [id, value] of values) {
          const field = parameter(id)!;
          field.default = value;
          if (main.locked) field.locked = true;
          else delete field.locked;
          typed.delete(id);
        }
        (draft.linkedInputs ??= []).push(group);
        render();
      } catch (error) { report(error); }
    }));
  }

  function resultName(row: FormulaRow): string {
    return row.result ? resultDescription(row.result.label) : "";
  }
  function parameter(id: string | undefined): Parameter | undefined {
    return draft.parameters.find(value => value.id === id);
  }
  function fieldName(id: string): string {
    const field = parameter(id);
    const constant = draft.constants.find(value => value.id === id);
    return field && field.label !== "Число" ? field.label : format.format(field?.default ?? constant?.value ?? NaN);
  }
  function build(): Calculator {
    const used = new Set(rows.flatMap(row => [...formulaReferences(row.tokens)]));
    const parameters = draft.parameters.filter(field => !added.has(field.id) || used.has(field.id) || !!linkedGroup(draft, field.id));
    return applyFormulaRows({ ...draft, parameters, name: name.value.trim() || defaultName }, rows, reordered);
  }

  const outputs = new Map<string, { output: HTMLOutputElement; expression: HTMLElement }>();
  const session = new CalculatorSession(draft);
  function currentFormulas(): Calculator["formulas"] {
    return rows.flatMap(row => {
      try { return [{ id: row.id, expression: compileFormula(row.tokens) }]; }
      catch { return []; }
    });
  }
  function refreshStructure(): void {
    session.replaceStructure({ ...draft, formulas: currentFormulas() });
    updateResults();
  }
  function updateResults(): void {
    for (const row of rows) {
      const current = outputs.get(row.id);
      if (!current) continue;
      const result = session.outcome(row.id);
      const value = "value" in result ? format.format(result.value) : "—";
      if (current.output.value !== value) current.output.value = value;
      const text = row.tokens.map(token => typeof token === "string" ? token :
        expressionText(token.expression, id => {
          const field = parameter(id);
          if (field) return Number.isFinite(field.default) ? format.format(field.default) : "—";
          const constant = draft.constants.find(item => item.id === id);
          if (constant) return format.format(constant.value);
          const formula = rows.find(item => item.id === id);
          return formula ? resultName(formula) || `Резултат ${rows.indexOf(formula) + 1}` : "—";
        })).join(" ");
      if (current.expression.textContent !== text) current.expression.textContent = text;
    }
  }

  const otherFields = document.createElement("details");
  const otherHeading = document.createElement("summary");
  otherHeading.textContent = "Други числови полета";
  const otherRows = document.createElement("div");
  otherFields.append(otherHeading, otherRows);
  root.append(otherFields);

  function renderOtherFields(): void {
    const shown = new Set(rows.flatMap(row => row.tokens.flatMap(token => tokenRef(token) ?? [])));
    const fields = [...draft.parameters.filter(field => !added.has(field.id) || !!linkedGroup(draft, field.id)), ...draft.constants]
      .filter(field => !shown.has(field.id));
    otherFields.hidden = !fields.length;
    otherRows.replaceChildren();
    for (const field of fields) {
      const row = document.createElement("div");
      row.className = "formula-operand";
      const caption = "label" in field ? field.label : field.id;
      const label = input(`Пояснение · ${caption}`, caption);
      const initial = "default" in field ? field.default : field.value;
      const number = input(`Число · ${caption}`, typed.get(field.id) ?? String(initial).replace(".", ","), true);
      label.oninput = () => {
        if ("label" in field) field.label = label.value.trim() || "Число";
      };
      if (!("label" in field)) label.readOnly = true;
      number.dataset.fieldValue = field.id;
      number.oninput = () => {
        if (changeLinked(field.id, parseDecimal(number.value), number)) return;
        typed.set(field.id, number.value);
        const value = parseDecimal(number.value);
        if ("default" in field) field.default = value;
        else field.value = value;
        session.setInput(field.id, value);
        updateResults();
      };
      const lock = calculatorLock(number, caption, field.locked === true, locked => {
        if (changeLinkedLock(field.id, locked)) return;
        if (locked) field.locked = true;
        else delete field.locked;
        lock.set(locked);
      });
      const remove = button("×", () => {
        try {
          if (linkedGroup(draft, field.id)) throw new CalculatorError("Първо разкачете полетата от групата.");
          assertUnused(rows, field.id);
          draft.parameters = draft.parameters.filter(item => item.id !== field.id);
          draft.constants = draft.constants.filter(item => item.id !== field.id);
          typed.delete(field.id);
          render();
        } catch (error) { report(error); }
      }, `Премахни поле · ${caption}`);
      row.append(label, number, lock.button, remove);
      if ("label" in field) {
        showStyle(label, field.style);
        row.append(styleEditor("Форматиране на полето", field.style, style => {
          if (style) field.style = style;
          else delete field.style;
          showStyle(label, style);
        }));
      }
      otherRows.append(row);
    }
  }

  function render(): void {
    sheets.replaceChildren();
    outputs.clear();
    for (const [index, row] of rows.entries()) {
      const section = document.createElement("section");
      section.className = "formula-sheet";
      section.setAttribute("aria-label", `Формула ${index + 1}`);
      const tokens = document.createElement("div");
      tokens.className = "formula-tokens";
      const toolbar = document.createElement("div");
      toolbar.className = "formula-keypad";
      let selected: number | undefined;
      let focusedOperand: number | undefined;


      function modify(next: Token, useSelection = false): void {
        const items = row.tokens;
        const chosen = useSelection ? selected : undefined;
        const last = items.at(-1);
        let focus: number | undefined;
        const blank = (item: Token | undefined) => {
          const id = item && tokenRef(item);
          return !!id && added.has(id) && !Number.isFinite(parameter(id)?.default);
        };
        if (chosen !== undefined) {
          items[chosen] = next;
        } else if (operators.has(next)) {
          const after = focusedOperand === undefined ? items.length : focusedOperand + 1;
          if (after < items.length && typeof items[after] === "object") {
            items.splice(after, 0, next);
            focus = after + 1;
          } else if (blank(last) && operators.has(items[items.length - 2])) {
            items[items.length - 2] = next;
            focus = items.length - 1;
          } else if (last && !blank(last) && last !== "(") {
            items.push(next, newNumber());
            focus = items.length - 1;
          }
        } else if (next === "(") {
          if (blank(last)) items.splice(items.length - 1, 0, "(");
          else if (!last || last === "(") items.push("(", newNumber());
          else items.push("×", "(", newNumber());
          focus = items.length - 1;
        } else if (next === ")") {
          const balance = items.reduce((total, item) => total + Number(item === "(") - Number(item === ")"), 0);
          if (balance > 0 && last && !blank(last) && !operators.has(last) && last !== "(") items.push(")");
        } else if (!last || last === "(" || operators.has(last)) {
          items.push(next);
        } else if (blank(last)) {
          items[items.length - 1] = next;
        } else {
          items.push("+", next);
        }
        selected = focusedOperand = undefined;
        renderTokens(focus);
      }

      function renderTokens(focus?: number): void {
        tokens.replaceChildren();
        row.tokens.forEach((token, tokenIndex) => {
          const line = document.createElement("div");
          const remove = button("×", () => {
            row.tokens.splice(tokenIndex, 1);
            // Deleting an operand also removes an adjacent binary operator.
            if (typeof token === "object") {
              if (operators.has(row.tokens[tokenIndex - 1])) row.tokens.splice(tokenIndex - 1, 1);
              else if (operators.has(row.tokens[tokenIndex])) row.tokens.splice(tokenIndex, 1);
            }
            if (!row.tokens.length) row.tokens.push(newNumber());
            selected = focusedOperand = undefined;
            renderTokens();
          }, `Премахни елемент ${tokenIndex + 1}`);
          remove.className = "formula-remove";
          if (typeof token === "string") {
            line.className = "formula-sign";
            const change = button(token, () => {
              selected = selected === tokenIndex ? undefined : tokenIndex;
              renderTokens();
              tokens.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
            }, `Смени знак ${token}`);
            change.setAttribute("aria-pressed", String(selected === tokenIndex));
            line.append(change, remove);
          } else {
            line.className = "formula-operand";
            let id = tokenRef(token);
            const field = parameter(id);
            const constant = draft.constants.find(value => value.id === id);
            const literal = typeof token.expression === "number" ? token.expression : undefined;
            if (field || constant || literal !== undefined) {
              const explanation = input(`Пояснение ${tokenIndex + 1}`, field?.label === "Число" ? "" : field?.label ?? constant?.id ?? "");
              explanation.placeholder = "Пояснение";
              explanation.onfocus = () => { focusedOperand = tokenIndex; };
              const existing = field?.default ?? constant?.value ?? literal!;
              const number = input(`Число ${tokenIndex + 1}`,
                (id && typed.get(id)) ?? (Number.isFinite(existing) ? String(existing).replace(".", ",") : ""), true);
              number.onfocus = () => { focusedOperand = tokenIndex; };
              if (id) {
                explanation.dataset.fieldLabel = id;
                number.dataset.fieldValue = id;
              }
              explanation.oninput = () => {
                const currentField = parameter(id);
                if (currentField) {
                  currentField.label = explanation.value.trim() || "Число";
                } else {
                  // Giving a literal or legacy constant a label makes it a named input.
                  const newId = constant?.id ?? freshFormulaId("field");
                  draft.parameters.push({
                    id: newId, label: explanation.value.trim() || "Число", default: parseDecimal(number.value),
                    ...(constant?.locked ? { locked: true } : {}),
                  });
                  if (constant) draft.constants = draft.constants.filter(value => value !== constant);
                  else added.add(newId);
                  row.tokens[tokenIndex] = ref(newId);
                  renderTokens();
                  const current = tokens.querySelector<HTMLInputElement>(`[data-field-label="${newId}"]`);
                  current?.focus();
                  current?.setSelectionRange(current.value.length, current.value.length);
                }
                if (id) root.querySelectorAll<HTMLInputElement>(`[data-field-label="${id}"]`).forEach(item => {
                  if (item !== explanation) item.value = explanation.value;
                });
              };
              number.oninput = () => {
                const value = parseDecimal(number.value);
                if (id && changeLinked(id, value, number)) return;
                const currentField = parameter(id);
                const currentConstant = draft.constants.find(item => item.id === id);
                if (currentField) currentField.default = value;
                else if (currentConstant) currentConstant.value = value;
                else {
                  id = freshFormulaId("field");
                  draft.parameters.push({ id, label: "Число", default: value });
                  added.add(id);
                  row.tokens[tokenIndex] = ref(id);
                  explanation.dataset.fieldLabel = id;
                  number.dataset.fieldValue = id;
                  refreshStructure();
                }
                if (id) {
                  typed.set(id, number.value);
                  root.querySelectorAll<HTMLInputElement>(`[data-field-value="${id}"]`).forEach(item => {
                    if (item !== number) item.value = number.value;
                  });
                }
                if (id) { session.setInput(id, value); updateResults(); }
                else refreshStructure();
              };
              const lock = calculatorLock(number, `число ${tokenIndex + 1}`, (field ?? constant)?.locked === true, locked => {
                if (id && changeLinkedLock(id, locked)) return;
                const current = parameter(id) ?? draft.constants.find(item => item.id === id);
                if (current) {
                  if (locked) current.locked = true;
                  else delete current.locked;
                } else {
                  const value = parseDecimal(number.value);
                  if (!Number.isFinite(value)) return;
                  const newId = freshFormulaId("field");
                  draft.parameters.push({ id: newId, label: "Число", default: value, locked });
                  added.add(newId);
                  row.tokens[tokenIndex] = ref(newId);
                }
                render();
              });
              line.append(explanation, number, lock.button, remove);
              if (field) {
                showStyle(explanation, field.style);
                line.append(styleEditor("Форматиране на полето", field.style, style => {
                  if (style) field.style = style;
                  else delete field.style;
                  root.querySelectorAll<HTMLInputElement>(`[data-field-label="${field.id}"]`).forEach(control => showStyle(control, style));
                }));
              }
              if (focus === tokenIndex) queueMicrotask(() => number.focus());
            } else {
              const label = document.createElement("span");
              const referenced = rows.find(item => item.id === id);
              label.textContent = referenced ? resultName(referenced) || `Резултат от формула ${rows.indexOf(referenced) + 1}`
                : "Разширено изчисление";
              line.append(label, remove);
            }
          }
          tokens.append(line);
        });
        refreshStructure();
        renderOtherFields();
      }

      const keypadButtons = signs.map(sign => button(sign, () => modify(sign, selected !== undefined)));
      const outputLine = document.createElement("div");
      outputLine.className = "formula-output";
      const description = input(`Пояснение на резултат ${index + 1}`, resultName(row));
      description.placeholder = `Резултат ${index + 1}`;
      description.oninput = () => { ensureFormulaResult(row).label = description.value.trim() || "Резултат"; updateResults(); };
      const output = document.createElement("output");
      output.setAttribute("aria-label", `Резултат ${index + 1}`);
      outputLine.append(description, output);
      showStyle(description, row.result?.labelStyle);
      showStyle(output, row.result?.valueStyle);
      for (const [key, title, element] of [
        ["labelStyle", "Форматиране на името", description],
        ["valueStyle", "Форматиране на стойността", output],
      ] as const) {
        outputLine.append(styleEditor(title, row.result?.[key], style => {
          if (style) ensureFormulaResult(row)[key] = style;
          else if (row.result) delete row.result[key];
          showStyle(element, style);
        }));
      }
      const expression = document.createElement("p");
      expression.className = "formula-expression";
      outputs.set(row.id, { output, expression });
      toolbar.append(...keypadButtons, button("=", () => { updateResults(); description.focus(); }, "Резултат"));

      const options = document.createElement("details");
      options.className = "formula-options";
      const summary = document.createElement("summary");
      summary.className = "button";
      summary.textContent = "⋯";
      summary.setAttribute("aria-label", "Още действия за формулата");
      const menu = document.createElement("div");
      const inputs = [
        ...draft.parameters.filter(field => Number.isFinite(field.default)).map(field => field.id),
        ...draft.constants.map(field => field.id),
      ];
      for (const id of inputs) menu.append(button(`Вмъкни число · ${fieldName(id)}`, () => {
        modify(ref(id));
        options.open = false;
      }));
      const graph = new Map(rows.map(item => [item.id, item.tokens]));
      for (const [position, previous] of rows.slice(0, index).entries()) {
        if (dependsOn(graph, previous.id, row.id)) continue;
        const target = previous.id;
        menu.append(button(`Вмъкни резултат · ${resultName(previous) || `Формула ${position + 1}`}`, () => {
          modify(ref(target));
          options.open = false;
        }));
      }
      for (const [direction, wording] of [[-1, "наляво"], [1, "надясно"]] as const) {
        menu.append(button(`Премести избрания елемент ${wording}`, () => {
          const index = selected ?? focusedOperand;
          if (index === undefined) return;
          const operand = typeof row.tokens[index] === "object";
          let target = index + direction;
          while (target >= 0 && target < row.tokens.length &&
            (operand ? typeof row.tokens[target] !== "object" : !operators.has(row.tokens[target]))) target += direction;
          if (target < 0 || target >= row.tokens.length || (!operand && !operators.has(row.tokens[index]))) return;
          [row.tokens[index], row.tokens[target]] = [row.tokens[target], row.tokens[index]];
          selected = focusedOperand = undefined;
          options.open = false;
          renderTokens(operand ? target : undefined);
        }));
      }
      const visibility = document.createElement("label");
      const visible = document.createElement("input");
      visible.type = "checkbox";
      visible.checked = !row.result?.hidden;
      visible.onchange = () => { ensureFormulaResult(row).hidden = !visible.checked; };
      visibility.append(visible, " Показвай резултата");
      menu.append(visibility);
      for (const [shift, label] of [[-1, "Премести нагоре"], [1, "Премести надолу"]] as const) {
        if (rows[index + shift]) menu.append(button(label, () => {
          [rows[index], rows[index + shift]] = [rows[index + shift], row];
          reordered = true;
          render();
        }));
      }
      if (rows.length > 1) menu.append(button("Изтрий формулата", () => {
        try {
          assertUnused(rows, row.id);
          rows.splice(index, 1);
          render();
        } catch (error) { report(error); }
      }));
      options.append(summary, menu);
      // Refresh editable choices when the menu is opened, without disturbing input focus.
      options.addEventListener("toggle", () => {
        if (!options.open) return;
        for (const item of menu.querySelectorAll("[data-new-reuse]")) item.remove();
        for (const field of draft.parameters) {
          if (inputs.includes(field.id) || !Number.isFinite(field.default)) continue;
          const item = button(`Вмъкни число · ${fieldName(field.id)}`, () => {
            modify(ref(field.id));
            options.open = false;
          });
          item.dataset.newReuse = "";
          menu.prepend(item);
        }
      });
      const heading = document.createElement("header");
      const number = document.createElement("h3");
      number.textContent = `Формула ${index + 1}`;
      heading.append(number, options);
      section.append(heading, tokens, toolbar, expression, outputLine);
      sheets.append(section);
      renderTokens();
    }
    sheets.append(button("Добави формула", () => { newRow(); render(); }, "Добави формула"));
    refreshStructure();
    renderOtherFields();
    renderLinkedGroups();
    renderActivation();
  }
  render();
  return { element: root, build };
}
