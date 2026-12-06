import { calculatorLock } from "./calculator-lock.js";
import { calculate, CalculatorError } from "./calculator.js";
import type { Calculator, Expression, Parameter } from "./calculator.js";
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
  if (!rows.length) newRow();

  const root = document.createElement("div");
  root.className = "formula-editor";
  const name = input("Име на калкулатора", draft.name);
  name.placeholder = "Име на калкулатора";
  name.className = "formula-name";
  const sheets = document.createElement("div");
  sheets.className = "formula-sheets";
  root.append(name, sheets);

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
    const parameters = draft.parameters.filter(field => !added.has(field.id) || used.has(field.id));
    return applyFormulaRows({ ...draft, parameters, name: name.value.trim() || defaultName }, rows, reordered);
  }

  const outputs = new Map<string, HTMLOutputElement>();
  function updateResults(): void {
    const formulas = new Map<string, Expression>();
    for (const row of rows) {
      try { formulas.set(row.id, compileFormula(row.tokens)); }
      catch { /* An incomplete row does not hide other results. */ }
    }
    const numbers = draft.parameters.filter(field => Number.isFinite(field.default));
    for (const row of rows) {
      const output = outputs.get(row.id);
      if (!output) continue;
      let value = "—";
      try {
        const expression = formulas.get(row.id);
        if (expression === undefined) throw new CalculatorError("Незавършена формула.");
        // The editor always refers to formulas by their persistent IDs.
        const candidate: Calculator = {
          ...draft, parameters: numbers,
          formulas: [...formulas].map(([id, expression]) => ({ id, expression })),
          results: [{ id: "preview", label: "Резултат", ref: row.id }],
        };
        const calculated = calculate(candidate, new Map())[0];
        if (Number.isFinite(calculated)) value = format.format(calculated);
      } catch { /* Blank, invalid and incomplete operands are shown as a dash. */ }
      if (output.value !== value) output.value = value;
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
            const id = tokenRef(token);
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
                if (field) {
                  field.label = explanation.value.trim() || "Число";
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
                const currentField = parameter(id);
                const currentConstant = draft.constants.find(item => item.id === id);
                if (currentField) currentField.default = value;
                else if (currentConstant) currentConstant.value = value;
                else {
                  row.tokens[tokenIndex] = { expression: value };
                }
                if (id) {
                  typed.set(id, number.value);
                  root.querySelectorAll<HTMLInputElement>(`[data-field-value="${id}"]`).forEach(item => {
                    if (item !== number) item.value = number.value;
                  });
                }
                updateResults();
              };
              const lock = calculatorLock(number, `число ${tokenIndex + 1}`, (field ?? constant)?.locked === true, locked => {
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
        updateResults();
      }

      const keypadButtons = signs.map(sign => button(sign, () => modify(sign, selected !== undefined)));
      const outputLine = document.createElement("div");
      outputLine.className = "formula-output";
      const description = input(`Пояснение на резултат ${index + 1}`, resultName(row));
      description.placeholder = `Резултат ${index + 1}`;
      description.oninput = () => { ensureFormulaResult(row).label = description.value.trim() || "Резултат"; };
      const output = document.createElement("output");
      output.setAttribute("aria-label", `Резултат ${index + 1}`);
      outputLine.append(description, output);
      outputs.set(row.id, output);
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
      section.append(heading, tokens, toolbar, outputLine);
      sheets.append(section);
      renderTokens();
    }
    sheets.append(button("Добави формула", () => { newRow(); render(); }, "Добави формула"));
  }
  render();
  return { element: root, build };
}
