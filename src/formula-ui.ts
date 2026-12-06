import { parseDecimal } from "./calculator-display.js";
import { CalculatorError } from "./calculator.js";
import type { Calculator, Parameter } from "./calculator.js";
import { addFormulaRow, applyFormulaRows, assertUnused, dependsOn, freshFormulaId, formulaRows, isDirectResult, signs } from "./formula-builder.js";
import type { FormulaRow, Token } from "./formula-builder.js";

function field(label: string, value: string, type = "text"): [HTMLLabelElement, HTMLInputElement] {
  const wrapper = document.createElement("label");
  wrapper.textContent = label;
  const input = document.createElement("input");
  input.type = type === "number" ? "text" : type;
  if (type === "number") {
    input.inputMode = "decimal";
    input.autocomplete = "off";
  }
  input.value = value;
  wrapper.append(input);
  return [wrapper, input];
}

function control(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button";
  button.textContent = label;
  button.onclick = onClick;
  return button;
}

export function formulaEditor(
  definition: Calculator | undefined,
  finish: (calculator: Calculator) => void,
  report: (error: unknown) => void,
): HTMLElement {
  const editor = document.createElement("div");
  editor.className = "formula-editor";
  const draft: Calculator = structuredClone(definition ?? {
    name: "", parameters: [], constants: [], tables: [], formulas: [], results: [],
  });
  const rows = formulaRows(draft);
  if (!rows.length) rows.push(addFormulaRow(rows, draft));
  let active = rows[0];
  let selected = -1;
  let replacement = false;
  let reordered = false;
  const [nameLabel, name] = field("Име на калкулатора", draft.name);
  name.maxLength = 120;
  const [resultLabel, result] = field("Пояснение към резултата (по избор)", "");
  const [abbrLabel, resultAbbr] = field("Съкращение на резултата (по избор)", "");
  const [unitLabel, resultUnit] = field("Мерна единица на резултата (по избор)", "");
  result.maxLength = 120;
  resultAbbr.maxLength = 16;
  resultUnit.maxLength = 24;
  const visibilityLabel = document.createElement("label");
  const visible = document.createElement("input");
  visible.type = "checkbox";
  visibilityLabel.append(visible, " Показвай резултата");
  visibilityLabel.className = "formula-visibility";
  const strip = document.createElement("div");
  strip.className = "formula-strip";
  strip.setAttribute("aria-label", "Елементи на формулата");
  const controls = document.createElement("div");
  controls.className = "formula-strip";
  const digits = document.createElement("div");
  digits.className = "formula-strip";
  const details = document.createElement("div");
  details.className = "formula-field";
  const choice = document.createElement("select");
  const picker = document.createElement("label");
  picker.textContent = "Формула";
  picker.append(choice);
  const rowsBar = document.createElement("div");
  rowsBar.className = "formula-strip";

  function caption(row: FormulaRow): string {
    return row.result?.abbreviation || row.result?.label || row.id;
  }

  function storeResult(): void {
    const previous = active.result;
    if (!previous && !result.value.trim() && !resultAbbr.value.trim() && !resultUnit.value.trim() && !visible.checked) return;
    const fallback = active.id.split("_")[0];
    const output = {
      ...previous,
      id: previous?.id ?? freshFormulaId("result"),
      ref: previous?.ref ?? active.id,
      label: result.value.trim() || resultAbbr.value.trim() || fallback,
    };
    if (resultAbbr.value.trim()) output.abbreviation = resultAbbr.value.trim(); else delete output.abbreviation;
    if (resultUnit.value.trim()) output.unit = resultUnit.value.trim(); else delete output.unit;
    if (visible.checked) delete output.hidden; else output.hidden = true;
    active.result = output;
  }

  function setTarget(row: FormulaRow): void {
    active = row;
    result.value = row.result?.label === row.result?.abbreviation ? "" : row.result?.label ?? "";
    resultAbbr.value = row.result?.abbreviation ?? "";
    resultUnit.value = row.result?.unit ?? "";
    visible.checked = !!row.result && !row.result.hidden;
    selected = -1;
    replacement = false;
    drawRows();
    draw();
  }

  function drawRows(): void {
    choice.replaceChildren(...rows.map(row => new Option(caption(row), row.id)));
    choice.value = active.id;
    rowsBar.replaceChildren(control("Добави формула", () => {
      storeResult();
      const row = addFormulaRow(rows, draft);
      rows.push(row);
      setTarget(row);
    }));
    const index = rows.indexOf(active);
    for (const [direction, caption] of [[-1, "Формула нагоре"], [1, "Формула надолу"]] as const) {
      const button = control(caption, () => {
        storeResult();
        const next = index + direction;
        [rows[index], rows[next]] = [rows[next], rows[index]];
        reordered = true;
        drawRows();
        draw();
      });
      button.disabled = !rows[index + direction];
      rowsBar.append(button);
    }
    const remove = control("Изтрий формула", () => {
      try {
        assertUnused(rows, active.id);
        details.replaceChildren();
        const warning = document.createElement("p");
        warning.textContent = `Да се изтрие ли формула „${caption(active)}“?`;
        details.append(warning, control("Потвърди изтриването", () => {
          rows.splice(index, 1);
          setTarget(rows[Math.max(0, index - 1)]);
        }), control("Отказ", () => details.replaceChildren()));
      } catch (error) { report(error); }
    });
    remove.disabled = rows.length <= 1;
    rowsBar.append(remove);
  }

  choice.onchange = () => {
    storeResult();
    setTarget(rows.find(row => row.id === choice.value)!);
  };

  function reuse(formulas: boolean): void {
    details.replaceChildren();
    const options = document.createElement("select");
    const referenceRows = new Map(rows.filter(row => !isDirectResult(row)).map(row => [row.id, row.tokens]));
    const items = formulas
      ? rows.filter(row => !isDirectResult(row) && row.tokens.length && !dependsOn(referenceRows, row.id, active.id))
        .map(row => ({ id: row.id, label: caption(row) }))
      : [...draft.parameters.map(row => ({ id: row.id, label: row.abbreviation ?? (row.label === "Число" ? String(row.default) : row.label) })),
        ...draft.constants.map(row => ({ id: row.id, label: row.id }))];
    if (!items.length) {
      details.textContent = formulas ? "Няма достъпни резултати от други формули." : "Все още няма числови полета.";
      return;
    }
    for (const item of items) options.add(new Option(item.label, item.id));
    const label = document.createElement("label");
    label.textContent = formulas ? "Избери резултат" : "Избери числово поле";
    label.append(options);
    details.append(label, control("Вмъкни", () => put({ expression: { ref: options.value } })));
    if (formulas) return;
    details.append(control("Редактирай поле", () => editNumber({ expression: { ref: options.value } }, false)),
      control("Изтрий поле", () => {
      try {
        assertUnused(rows, options.value);
        const id = options.value;
        const warning = document.createElement("p");
        warning.textContent = `Да се изтрие ли поле „${options.selectedOptions[0].textContent}“?`;
        details.replaceChildren(warning, control("Потвърди изтриването на полето", () => {
          draft.parameters = draft.parameters.filter(row => row.id !== id);
          draft.constants = draft.constants.filter(row => row.id !== id);
          reuse(false);
        }), control("Отказ", () => reuse(false)));
      } catch (error) { report(error); }
    }));
  }

  function put(token: Token): void {
    const index = selected < 0 ? active.tokens.length : selected + Number(!replacement);
    active.tokens.splice(index, Number(replacement && selected >= 0), token);
    selected = index;
    replacement = false;
    draw();
  }

  function label(token: Token): string {
    if (typeof token === "string") return token;
    const value = token.expression;
    if (typeof value === "number") return String(value);
    if ("ref" in value) {
      const field = draft.parameters.find(parameter => parameter.id === value.ref);
      if (field) return field.abbreviation ?? (field.label === "Число" ? String(field.default) : field.label);
      const formula = rows.find(row => row.id === value.ref);
      return formula ? caption(formula) : value.ref;
    }
    if ("table" in value) return `Таблица: ${value.table}`;
    return "if" in value ? "Условие" : value.op;
  }

  function editNumber(token?: Token, insert = true): void {
    details.replaceChildren();
    const value = typeof token === "object" ? token.expression : undefined;
    const ref = typeof value === "object" && "ref" in value ? value.ref : undefined;
    const parameter = draft.parameters.find(row => row.id === ref);
    const constant = draft.constants.find(row => row.id === ref);
    const existing = parameter?.default ?? constant?.value ?? (typeof value === "number" ? value : undefined);
    const [valueLabel, number] = field("Стойност", existing === undefined ? "" : String(existing), "number");
    const [abbreviationLabel, abbreviation] = field("Съкращение (по избор)", parameter?.abbreviation ?? "");
    const [hintLabel, hint] = field("Пояснение (по избор)", parameter?.label === parameter?.id ? "" : parameter?.label ?? "");
    const [unitLabel, unit] = field("Мерна единица (по избор)", parameter?.unit ?? "");
    const [choicesLabel, choices] = field("Стойности за избор (по избор, разделени с ;)", parameter?.choices?.join("; ") ?? "");
    abbreviation.maxLength = 16;
    hint.maxLength = 120;
    unit.maxLength = 24;
    details.append(valueLabel, abbreviationLabel, hintLabel, unitLabel, choicesLabel);
    details.append(control(token ? "Приложи поле" : "Добави поле", () => {
      try {
        const numeric = parseDecimal(number.value);
        const options = choices.value.trim() ? choices.value.split(";").map(parseDecimal) : undefined;
        if (!Number.isFinite(numeric) || options?.some(value => !Number.isFinite(value))) {
          throw new CalculatorError("Въведете валидни числови стойности.");
        }
        if (options && (new Set(options).size !== options.length || !options.includes(numeric))) {
          throw new CalculatorError("Стойността трябва да е в списъка и изборите трябва да са уникални.");
        }
        const id = parameter?.id ?? constant?.id ?? freshFormulaId("field");
        const row: Parameter = { ...parameter, id, label: hint.value.trim() || abbreviation.value.trim() || "Число", default: numeric };
        for (const [key, val] of [["abbreviation", abbreviation.value.trim()], ["unit", unit.value.trim()]] as const) {
          if (val) row[key] = val; else delete row[key];
        }
        if (options) row.choices = options; else delete row.choices;
        if (constant) draft.constants = draft.constants.filter(current => current.id !== id);
        if (parameter) draft.parameters[draft.parameters.indexOf(parameter)] = row;
        else draft.parameters.push(row);
        if (insert) {
          replacement = token !== undefined;
          put({ expression: { ref: id } });
        } else {
          draw();
        }
      } catch (error) { report(error); }
    }), control("Отказ от полето", () => { replacement = false; details.replaceChildren(); }));
    number.focus();
  }

  function draw(): void {
    details.replaceChildren();
    strip.replaceChildren();
    controls.replaceChildren();
    if (!active.tokens.length) strip.textContent = "Добавете число.";
    active.tokens.forEach((token, index) => {
      const button = control(label(token), () => { selected = index; replacement = false; draw(); });
      button.setAttribute("aria-pressed", String(selected === index));
      strip.append(button);
    });
    const token = active.tokens[selected];
    if (token === undefined) return;
    if (typeof token === "string") {
      controls.append(control("Замени знак", () => { replacement = true; details.textContent = "Изберете нов знак."; }));
    } else if (typeof token.expression === "number" || ("ref" in token.expression &&
      [...draft.parameters, ...draft.constants].some(row => "ref" in token.expression && row.id === token.expression.ref))) {
      controls.append(control("Редактирай число", () => editNumber(token)));
    }
    for (const [direction, caption] of [[-1, "← Наляво"], [1, "Надясно →"]] as const) {
      const button = control(caption, () => {
        const next = selected + direction;
        [active.tokens[next], active.tokens[selected]] = [active.tokens[selected], active.tokens[next]];
        selected = next;
        replacement = false;
        draw();
      });
      button.disabled = selected + direction < 0 || selected + direction >= active.tokens.length;
      controls.append(button);
    }
    controls.append(control("Премахни", () => {
      active.tokens.splice(selected, 1);
      selected = Math.min(selected - 1, active.tokens.length - 1);
      replacement = false;
      draw();
    }), control("В края", () => { selected = -1; replacement = false; draw(); }));
  }

  digits.append(control("Число", () => { replacement = false; editNumber(); }));
  for (const sign of signs) digits.append(control(sign, () => put(sign)));
  const equals = control("=", () => {
    try {
      storeResult();
      const next = { ...draft, name: name.value.trim() || "Нов калкулатор" };
      finish(applyFormulaRows(next, rows, reordered));
    } catch (error) { report(error); }
  });
  equals.classList.add("primary");
  equals.setAttribute("aria-label", "= Изчисли формулата");
  digits.append(equals);
  const reuseBar = document.createElement("div");
  reuseBar.className = "formula-strip";
  reuseBar.append(control("Съществуващо поле", () => { replacement = false; reuse(false); }),
    control("Резултат от формула", () => { replacement = false; reuse(true); }));
  editor.append(nameLabel, picker, rowsBar, strip, controls, reuseBar, digits, details, abbrLabel, resultLabel, unitLabel, visibilityLabel);
  setTarget(active);
  return editor;
}
