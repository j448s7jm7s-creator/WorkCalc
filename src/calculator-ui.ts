import { calculatorChoiceControl } from "./calculator-choices-ui.js";
import { orderedChoiceFields, resolveChoiceRules } from "./dependent-choices.js";
import { inputActive } from "./input-activation.js";
import { resultReferences } from "./calculator.js";
import { dynamicGroup, linkedFields, linkedGroup, linkedValues } from "./linked-inputs.js";
import { showStyle } from "./document-style-ui.js";
import { readLibraryTags } from "./storage.js";
import { tagKey } from "./library-tags.js";
import { incompatibleOutputs } from "./calculator-compatibility.js";
import { CalculatorWrites } from "./calculator-writes.js";
import { CalculatorSession } from "./calculator-session.js";
import { expressionText } from "./calculator-expression.js";
import { calculatorOutputs, layoutLeaves } from "./calculator-layout.js";
import { formulaReferences } from "./formula-builder.js";
import { inlineCalculatorAssets } from "./calculator-images.js";
import { presentedCalculatorLayout } from "./calculator-presentation.js";
import { arrangeCalculator } from "./calculator-layout.js";
import type { ChoiceControl, LayoutCell, LayoutCondition, LayoutItem } from "./calculator-layout.js";
import { editCalculatorLayout, layoutContent } from "./calculator-layout-ui.js";
import { attachDocumentLinks } from "./document-links-ui.js";
import { calculatorResultState, displayCaption, parseDecimal, resultDescription } from "./calculator-display.js";
import { CalculatorError, decodeCalculators, encodeCalculators, readCalculatorFiles, validateCalculator, checkedInput } from "./calculator.js";
import type { Calculator } from "./calculator.js";
import { listCalculators, readCalculator, readCalculatorAssets, saveCalculators, updateCalculatorValues } from "./storage.js";
import type { SavedCalculator } from "./storage.js";
import { formulaEditor } from "./formula-ui.js";
import { diagramSources } from "./diagram-format.js";
import { diagramView } from "./diagram-ui.js";

export type LibraryPosition = { folder: string | null; scroll: number; query: string; tags: string[] };
type CalculatorHistory = { workcalcCalculator: true; position: LibraryPosition; id?: string };

type LibraryNavigation = {
  folder: () => string | null;
  refresh: () => Promise<void>;
  openPDF: (id: string) => Promise<void>;
  move: (id: string) => void;
  position: () => LibraryPosition;
  restore: (position: LibraryPosition) => void;
};
type Destination = { parentId?: string | null; pdfId?: string };

function dependencyControl(caption: string, dependencies: ReadonlySet<string>): DocumentFragment {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "calculator-dependency-button";
  button.setAttribute("aria-label", `Зависимости · ${caption}`);
  const icon = document.createElement("span");
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "↗";
  button.append(icon);

  const popup = document.createElement("div");
  popup.id = `dependency-${crypto.randomUUID()}`;
  popup.className = "calculator-dependency-popup";
  popup.setAttribute("popover", "auto");
  popup.setAttribute("aria-label", `Зависимости · ${caption}`);
  button.setAttribute("popovertarget", popup.id);
  const title = document.createElement("strong");
  title.textContent = "Участва в";
  const list = document.createElement("ul");
  for (const name of dependencies) {
    const item = document.createElement("li");
    item.textContent = name;
    list.append(item);
  }
  popup.append(title, list);
  button.addEventListener("click", () => {
    const box = button.getBoundingClientRect();
    const above = box.bottom > window.innerHeight / 2;
    popup.style.insetInlineEnd = `${Math.max(8, window.innerWidth - box.right)}px`;
    popup.style.top = above ? "auto" : `${box.bottom}px`;
    popup.style.bottom = above ? `${window.innerHeight - box.top}px` : "auto";
  });
  const control = document.createDocumentFragment();
  control.append(button, popup);
  return control;
}

export function setupCalculators(database: IDBDatabase, navigation: LibraryNavigation) {
  const opener = document.querySelector<HTMLButtonElement>("#calculators-open")!;
  const dialog = document.querySelector<HTMLElement>("#calculators-dialog")!;
  const header = document.querySelector<HTMLElement>("#calculator-header")!;
  const title = document.querySelector<HTMLHeadingElement>("#calculators-title")!;
  const content = document.querySelector<HTMLDivElement>("#calculator-content")!;
  const actions = document.querySelector<HTMLDivElement>("#calculator-actions")!;
  const status = document.querySelector<HTMLParagraphElement>("#calculator-status")!;
  const picker = document.querySelector<HTMLInputElement>("#calculator-files")!;
  let fileImport: { destination: Destination; back: () => void } | undefined;
  let busy = false;
  let activeWrites: CalculatorWrites | undefined;
  let activeDiagrams: ReturnType<typeof diagramView>[] = [];
  let currentRoute: CalculatorHistory | undefined;
  let transition = 0;
  let afterClose: (() => void) | undefined;

  const viewport = window.visualViewport;
  let pendingReveal: HTMLInputElement | undefined;
  let revealTimer: number | undefined;
  function cancelReveal(): void {
    window.clearTimeout(revealTimer);
    pendingReveal = undefined;
  }
  function fitKeyboard(): void {
    if (!viewport || dialog.hidden) return;
    // At normal scale, the keyboard can shrink the visible viewport without
    // resizing the layout viewport. Keep that change inside the calculator.
    const keyboard = Math.abs(viewport.scale - 1) < .01 && window.innerHeight - viewport.height > 80;
    if (!keyboard) {
      dialog.style.removeProperty("--calculator-viewport");
      window.clearTimeout(revealTimer);
      return;
    }
    dialog.style.setProperty("--calculator-viewport", `${Math.floor(viewport.height)}px`);
    if (!pendingReveal) return;
    window.clearTimeout(revealTimer);
    revealTimer = window.setTimeout(() => {
      const field = pendingReveal;
      pendingReveal = undefined;
      if (!field?.isConnected || document.activeElement !== field) return;
      const bounds = dialog.getBoundingClientRect();
      const top = Math.max(header.getBoundingClientRect().bottom, viewport.offsetTop) + 8;
      const bottom = (dialog.classList.contains("is-building")
        ? Math.min(bounds.bottom, actions.getBoundingClientRect().top) : bounds.bottom) - 8;
      if (bottom <= top) return;
      const input = field.getBoundingClientRect();
      if (input.bottom > bottom) dialog.scrollTop += input.bottom - bottom;
      else if (input.top < top) dialog.scrollTop -= top - input.top;
    }, 120);
  }
  viewport?.addEventListener("resize", fitKeyboard);
  dialog.addEventListener("focusin", ({ target }) => {
    cancelReveal();
    if (target instanceof HTMLInputElement && target.inputMode === "decimal") {
      pendingReveal = target;
      fitKeyboard();
    }
  });
  dialog.addEventListener("focusout", cancelReveal);
  // A swipe or wheel movement takes precedence over the pending keyboard reveal.
  dialog.addEventListener("touchmove", cancelReveal, { passive: true });
  dialog.addEventListener("wheel", cancelReveal, { passive: true });

  function historyRoute(): CalculatorHistory | undefined {
    const route = history.state as CalculatorHistory | null;
    return route?.workcalcCalculator === true && route.position ? route : undefined;
  }
  function showScreen(): void {
    dialog.hidden = false;
    document.body.classList.add("calculator-screen-open");
    fitKeyboard();
  }
  function openScreen(id?: string, push = false): void {
    const url = new URL(location.href);
    url.hash = id ? `calculator=${encodeURIComponent(id)}` : "calculation";
    const route: CalculatorHistory = { workcalcCalculator: true, position: currentRoute?.position ?? navigation.position(), id };
    if (currentRoute && !push) history.replaceState(route, "", url);
    else history.pushState(route, "", url);
    currentRoute = route;
    showScreen();
  }
  function closeScreen(): void {
    if (currentRoute) history.back();
  }
  async function restoreHistory(): Promise<void> {
    const turn = ++transition;
    const previous = currentRoute;
    await activeWrites?.settled();
    if (turn !== transition) return;
    const route = historyRoute();
    if (!route) {
      currentRoute = undefined;
      reset();
      dialog.hidden = true;
      document.body.classList.remove("calculator-screen-open");
      if (previous) navigation.restore(previous.position);
      const next = afterClose;
      afterClose = undefined;
      next?.();
      return;
    }
    currentRoute = route;
    showScreen();
    if (route.id) await loadScreen(route.id);
    else home();
  }
  history.scrollRestoration = "manual";
  window.addEventListener("popstate", () => { void restoreHistory(); });


  function action(label: string, handler: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.textContent = label;
    button.onclick = handler;
    actions.append(button);
    return button;
  }
  function backAction(label: string, handler: () => void): void {
    const button = action(label, handler);
    button.classList.add("back-button");
    const arrow = document.createElement("span");
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "← ";
    button.prepend(arrow);
    header.prepend(button);
  }

  function reset(heading = "Калкулатори"): void {
    cancelReveal();
    disposeDiagrams();
    header.querySelector(".back-button")?.remove();
    title.textContent = heading;
    activeWrites = undefined;
    dialog.classList.remove("is-building", "is-using");
    content.replaceChildren();
    actions.replaceChildren();
    status.textContent = "";
    dialog.scrollTop = 0;
  }
  function disposeDiagrams(): void {
    for (const diagram of activeDiagrams) diagram.dispose();
    activeDiagrams = [];
  }
  function report(error: unknown): void {
    status.textContent = error instanceof CalculatorError ? error.message :
      error instanceof DOMException && error.name === "QuotaExceededError" ?
        "Няма достатъчно локално място." : "Операцията с калкулаторите не завърши успешно.";
  }
  async function run(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    header.inert = content.inert = actions.inert = true;
    status.textContent = "";
    try { await work(); }
    catch (error) { report(error); }
    finally { busy = false; header.inert = content.inert = actions.inert = false; }
  }
  async function exportFile(records: SavedCalculator[]): Promise<void> {
    try {
      const definitions = [];
      const tags = await readLibraryTags(database);
      for (const record of records) definitions.push(
        await inlineCalculatorAssets({
          ...record.definition,
          ...(tags.assignments[record.id]?.length ? {
            tags: tags.tags.filter(tag => tags.assignments[record.id].includes(tagKey(tag.name))),
          } : {}),
        }, await readCalculatorAssets(database, record)),
      );
      const url = URL.createObjectURL(new Blob([encodeCalculators(definitions)], { type: "application/json" }));
      const link = document.createElement("a");
      link.download = "WorkCalc-calculators.json";
      link.href = url;
      dialog.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) { report(error); }
  }
  function home(message = ""): void {
    reset();
    status.textContent = message;
    backAction("Затвори", () => closeScreen());
    action("Нов калкулатор", () => visual(undefined, home));
    action("Импортирай JSON", () => chooseFile(home));
    action("Постави JSON", () => pasteJSON(home));
    void run(async () => {
      const records = await listCalculators(database);
      const list = document.createElement("div");
      list.className = "move-folders";
      for (const record of records.sort((a, b) => a.definition.name.localeCompare(b.definition.name, "bg"))) {
        const button = document.createElement("button");
        button.className = "button";
        button.textContent = record.definition.name;
        button.onclick = () => void open(record.id, true);
        const move = document.createElement("button");
        move.type = "button";
        move.className = "button";
        move.textContent = "Премести";
        move.setAttribute("aria-label", `Премести ${record.definition.name}`);
        move.onclick = () => {
          afterClose = () => navigation.move(record.id);
          closeScreen();
        };
        const row = document.createElement("div");
        row.className = "calculator-library-row";
        row.append(button, move);
        list.append(row);
      }
      content.append(list);
      if (!records.length) content.textContent = "Все още няма записани калкулатори.";
      if (records.length > 1 && records.length <= 32) {
        action("Експортирай всички", () => void exportFile(records));
      }
      status.textContent = message;
    });
  }
  function testForm(
    definition: Calculator,
    onValue?: (patch: ReadonlyMap<string, number> | undefined) => Promise<boolean> | undefined,
    images: ReadonlyMap<string, Blob> = new Map(),
  ): HTMLFormElement {
    const form = document.createElement("form");
    form.className = "calculator-test";
    form.noValidate = true;
    const title = document.createElement("h3");
    title.textContent = definition.name;
    form.append(title);
    if (definition.description) {
      const description = document.createElement("p");
      description.textContent = definition.description;
      form.append(description);
    }
    const inputs: Calculator["parameters"] = [
      ...definition.parameters,
      ...definition.constants.map(row => ({ id: row.id, label: row.id, default: row.value })),
    ];
    const items = presentedCalculatorLayout(definition);
    const leaves = layoutLeaves(items);
    const inputCells = new Map<string, LayoutCell>();
    const inputControls = new Map<string, ChoiceControl>();
    const hiddenInputConditions = new Map<string, LayoutCondition[]>();
    function collectInput(item: LayoutItem, rowWhen?: LayoutCondition): void {
      if (item.kind !== "input") return;
      hiddenInputConditions.set(item.ref, [rowWhen, item.when].filter(condition => condition !== undefined));
      if (item.control) inputControls.set(item.ref, item.control);
    }
    for (const item of items) {
      if (item.kind !== "row") collectInput(item);
      else for (const cell of item.items) {
        collectInput(cell.item, item.when);
        if (cell.item.kind === "input") inputCells.set(cell.item.ref, cell);
      }
    }
    const usedBy = new Map<string, Set<string>>();
    const references = new Map(definition.formulas.map(({ id, expression }) => [id, formulaReferences([{ expression }])]));
    function addDependencies(name: string, refs: readonly string[]): void {
      const visited = new Set<string>();
      function visit(ref: string): void {
        if (visited.has(ref)) return;
        visited.add(ref);
        const nested = references.get(ref);
        if (nested) nested.forEach(visit);
        else {
          const names = usedBy.get(ref) ?? new Set<string>();
          names.add(name);
          usedBy.set(ref, names);
        }
      }
      refs.forEach(visit);
    }
    const placed = new Set(leaves.flatMap(item => item.kind === "result" ? [item.ref] : []));
    for (const [index, result] of calculatorOutputs(definition).entries()) {
      if (placed.has(result.id)) addDependencies(resultDescription(result.label) || `Резултат ${index + 1}`, resultReferences(result));
    }
    for (const item of leaves) {
      if (item.kind === "formula") addDependencies(`Формула ${item.ref}`, [item.ref]);
    }
    const fieldElements = new Map<string, HTMLElement>();
    const setLinkedText = new Map<string, (value?: number) => void>();
    const groupErrors = new Map<string, string>();
    const dynamicGroups = definition.linkedInputs?.filter(dynamicGroup) ?? [];
    const pendingDrivers = new Map<string, number>();
    const currentInputs = () => new Map(fields.map(({ parameter, read }) => [parameter.id, read()]));
    const choiceOrder = orderedChoiceFields(definition);
    const choiceControls = new Map<string, (choices: number[], value: number) => void>();
    let choiceError = "";
    function refreshChoices(): void {
      const resolved = resolveChoiceRules(choiceOrder, currentInputs());
      for (const [id, row] of resolved) choiceControls.get(id)!(row.choices, row.value);
    }
    function updateGroup(group: NonNullable<Calculator["linkedInputs"]>[number], id: string, value: number): void {
      const current = currentInputs();
      const resolved = linkedValues(definition, group, id, value, current);
      for (const [member, next] of resolved) if (member !== id) setLinkedText.get(member)!(next);
      groupErrors.delete(group.base);
    }
    function refreshDynamicGroups(): boolean {
      let valid = true;
      for (const group of dynamicGroups) {
        try {
          updateGroup(group, group.base, currentInputs().get(group.base)!);
        } catch (error) {
          valid = false;
          groupErrors.set(group.base, (error as Error).message);
          for (const child of Object.keys(group.offsets)) setLinkedText.get(child)!();
        }
      }
      return valid;
    }
    const fields = inputs.map(parameter => {
      const cell = inputCells.get(parameter.id);
      const label = document.createElement("label");
      const caption = displayCaption(parameter.label, parameter.abbreviation);
      const captionElement = document.createElement("span");
      captionElement.textContent = parameter.unit ? `${caption} (${parameter.unit})` : caption;
      showStyle(captionElement, parameter.style);
      label.append(captionElement);
      let input: HTMLInputElement | HTMLSelectElement;
      const choice = parameter.choices && calculatorChoiceControl(captionElement.textContent, parameter.choices, value => {
        const labels = parameter.choiceLabels;
        const text = Array.isArray(labels) ? labels[parameter.choices!.indexOf(value)] : labels?.[String(value)];
        return text ?? String(value).replace(".", ",");
      }, cell?.control ?? inputControls.get(parameter.id));
      if (choice) {
        const { select } = choice;
        input = select;
        if (parameter.choiceRules) choiceControls.set(parameter.id, (choices, value) => {
          const text = String(value);
          choice.showOptions(choices);
          if (inactive && select.options[select.options.length - 1]?.value !== "") select.add(new Option("–", ""));
          select.value = previousText = inactive ? "" : text;
          savedText = text;
        });
      } else {
        const number = document.createElement("input");
        number.type = "text";
        number.inputMode = "decimal";
        number.autocomplete = "off";
        number.spellcheck = false;
        input = number;
      }
      input.value = input instanceof HTMLInputElement
        ? String(parameter.default).replace(".", ",") : String(parameter.default);
      let inactive = false;
      let savedText = input.value;
      const read = () => parseDecimal(inactive ? savedText : input.value);
      function setActive(active: boolean): void {
        if (inactive === !active) return;
        inactive = !active;
        if (input instanceof HTMLSelectElement) {
          if (inactive) input.add(new Option("–", ""));
          else if (input.options[input.options.length - 1]?.value === "") input.remove(input.options.length - 1);
        }
        input.value = previousText = inactive ? (input instanceof HTMLInputElement ? "–" : "") : savedText;
        input.disabled = inactive;
      }
      let previousText = input.value;
      const group = linkedGroup(definition, parameter.id);
      if (group) setLinkedText.set(parameter.id, value => {
        input.value = previousText = value === undefined ? "" : String(value).replace(".", ",");
      });
      function changed(): void {
        if (inactive || input.value === previousText) return;
        const before = previousText;
        if (choiceOrder.length && input instanceof HTMLSelectElement) {
          try { refreshChoices(); }
          catch (error) {
            input.value = previousText = before;
            choiceError = (error as Error).message;
            evaluate();
            return;
          }
        }
        choiceError = "";
        previousText = input.value;
        const value = read();
        pendingDrivers.delete(parameter.id);
        // Validate the edited field separately so one draft cannot block another write.
        let patch: Map<string, number> | undefined;
        try {
          const checked = checkedInput(parameter, value);
          savedText = input.value;
          if (!group && dynamicGroups.length) pendingDrivers.set(parameter.id, checked);
          if (group) updateGroup(group, parameter.id, checked);
          else if (!refreshDynamicGroups()) throw new CalculatorError("Невалидно отместване на свързано поле.");
          patch = new Map([...pendingDrivers, [parameter.id, checked]]);
          pendingDrivers.clear();
        } catch (error) {
          if (!group) refreshDynamicGroups();
          if (group) {
            groupErrors.set(group.base, (error as Error).message);
            for (const id of linkedFields(group)) if (id !== parameter.id && (!dynamicGroup(group) || id !== group.base)) {
              setLinkedText.get(id)!();
            }
          }
        }
        void onValue?.(patch);
        evaluate();
      }
      input.oninput = changed;
      input.onchange = changed;
      input.onblur = changed;
      if (input instanceof HTMLInputElement && parameter.step !== undefined) {
        const step = parameter.step;
        const places = (value: number) => {
          const [coefficient, exponent = "0"] = String(value).split("e");
          return Math.max(0, (coefficient.split(".")[1]?.length ?? 0) - Number(exponent));
        };
        input.onkeydown = event => {
          if (input.readOnly || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          const previous = read();
          if (!Number.isFinite(previous)) return;
          event.preventDefault();
          const next = previous + (event.key === "ArrowUp" ? step : -step);
          const precision = Math.min(100, Math.max(places(previous), places(step)));
          input.value = String(Number(next.toFixed(precision))).replace(".", ",");
          input.dispatchEvent(new Event("input"));
        };
      }
      // Keep segmented buttons outside the label's activation behaviour.
      const field = choice ? document.createElement("div") : label;
      if (choice) {
        field.className = "calculator-choice-row";
        field.append(captionElement, choice.wrapper);
      } else {
        label.className = "calculator-numeric-field";
        if (parameter.style?.size) label.dataset.styleSize = parameter.style.size;
        label.append(input);
      }
      const row = document.createElement("div");
      row.className = "calculator-number-row";
      if (cell) row.dataset.label = cell.label ?? "above";
      row.append(field);
      const dependencies = usedBy.get(parameter.id);
      if (dependencies?.size) row.append(dependencyControl(caption, dependencies));
      fieldElements.set(parameter.id, row);
      return { parameter, read, input, setActive, choice };
    });
    const resultElements = new Map<string, { caption: HTMLElement; value: HTMLElement; note: HTMLElement; expression: HTMLElement }>();
    const formulaElements = new Map<string, { row: HTMLElement; expression: HTMLElement; value: HTMLOutputElement }>();
    const session = new CalculatorSession(definition);
    const outputs = new Map(calculatorOutputs(definition).map(result => [result.id, result]));
    const expressions = new Map(definition.formulas.map(formula => [formula.id, formula.expression]));
    const captions = new Map(inputs.map(field => [field.id, displayCaption(field.label, field.abbreviation)]));
    const error = document.createElement("p");
    error.setAttribute("role", "status");
    error.hidden = true;
    const conditions: { element: HTMLElement; ref: string; equals: number }[] = [];
    const diagrams: ReturnType<typeof diagramView>[] = [];
    const sources = diagramSources(definition);
    const calculationIds = new Set([...inputs, ...definition.formulas].map(({ id }) => id));
    const resultRefs = new Map(definition.results.map(({ id, ref }) => [id, ref]));
    form.classList.add("calculator-arranged");
    function renderBlock(item: Exclude<LayoutItem, { kind: "row" }>): HTMLElement {
      if (item.kind === "diagram") {
        const view = diagramView(item, sources, key => {
          const outcome = session.outcome(calculationIds.has(key) ? key : resultRefs.get(key) ?? key);
          return "value" in outcome ? outcome.value : NaN;
        });
        diagrams.push(view);
        return view.element;
      } else if (item.kind === "input") {
        return fieldElements.get(item.ref)!;
      } else if (item.kind === "result") {
        const result = document.createElement("p");
        const caption = document.createElement("span");
        const value = document.createElement("span");
        const output = outputs.get(item.ref);
        showStyle(caption, output?.labelStyle);
        showStyle(value, output?.valueStyle);
        const description = document.createElement("span");
        description.className = "calculator-result-expression";
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "calculator-expression-toggle";
        toggle.setAttribute("aria-label", "Покажи формулата");
        toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = () => {
          const open = toggle.getAttribute("aria-expanded") !== "true";
          toggle.setAttribute("aria-expanded", String(open));
          toggle.setAttribute("aria-label", open ? "Скрий формулата" : "Покажи формулата");
          description.hidden = !open;
          if (!open) description.textContent = "";
          else evaluate();
        };
        description.hidden = true;
        const note = document.createElement("span");
        note.className = "combined-result-note";
        result.className = "calculator-inline-result";
        if (output?.combined) {
          result.classList.add("calculator-combined-result");
          result.append(caption, value, note);
        } else result.append(caption, ": ", value, toggle, description);
        resultElements.set(item.ref, { caption, value, note, expression: description });
        result.setAttribute("aria-live", "polite");
        return result;
      } else if (item.kind === "formula") {
        const row = document.createElement("p");
        row.className = "calculator-layout-formula";
        const expression = document.createElement("span");
        const value = document.createElement("output");
        formulaElements.set(item.ref, { row, expression, value });
        row.append(expression, value);
        return row;
      }
      return layoutContent(item, images, true, report);
    }
    for (const item of items) {
      let element: HTMLElement;
      if (item.kind === "row") {
        element = document.createElement("div");
        element.className = "calculator-layout-row";
        if (item.gap !== undefined) element.style.gap = `${item.gap}px`;
        for (const cell of item.items) {
          const wrapper = document.createElement("div");
          wrapper.className = "calculator-layout-cell";
          const width = cell.width ?? cell.minWidth ?? (cell.label === "side" ? 144 : 104);
          wrapper.style.setProperty("--calculator-cell-min", `${width}px`);
          if (cell.width !== undefined) wrapper.dataset.fixedWidth = "";
          else wrapper.style.setProperty("--calculator-cell-weight", String(cell.weight ?? 1));
          wrapper.append(renderBlock(cell.item));
          if (cell.item.when) conditions.push({ element: wrapper, ...cell.item.when });
          element.append(wrapper);
        }
      } else element = renderBlock(item);
      form.append(element);
      if (item.when && item.kind !== "diagram") conditions.push({ element, ...item.when });
    }
    if (!resultElements.size && definition.layout === undefined) {
      const empty = document.createElement("p");
      empty.textContent = "Няма показвани резултати.";
      form.append(empty);
    }
    form.append(error);

    function evaluate(): void {
      const values = new Map<string, number>();
      let fieldError = choiceError || (groupErrors.values().next().value as string | undefined);
      const raw = currentInputs();
      for (const { parameter, input, read, setActive, choice } of fields) {
        const active = inputActive(parameter, id => raw.get(id) ?? NaN);
        setActive(active);
        choice?.update();
        if (!active) {
          values.set(parameter.id, read());
          input.removeAttribute("aria-invalid");
          continue;
        }
        try {
          const group = linkedGroup(definition, parameter.id);
          if (group && groupErrors.has(group.base)) throw new CalculatorError(groupErrors.get(group.base)!);
          values.set(parameter.id, checkedInput(parameter, read()));
          input.removeAttribute("aria-invalid");
        } catch (cause) {
          values.set(parameter.id, NaN);
          input.setAttribute("aria-invalid", "true");
          if (hiddenInputConditions.get(parameter.id)?.every(when => raw.get(when.ref) === when.equals) !== false) {
            fieldError ??= (cause as Error).message;
          }
        }
      }
      for (const { element, ref, equals } of conditions) element.hidden = values.get(ref) !== equals;
      const { display, unavailable } = calculatorResultState(definition, values, session);
      for (const diagram of diagrams) diagram.refresh();
      const numberFormat = new Intl.NumberFormat("bg", { maximumSignificantDigits: 12 });
      function format(key: string): string {
        const outcome = session.outcome(key);
        const caption = captions.get(key);
        const number = "value" in outcome ? numberFormat.format(outcome.value) : "—";
        return caption ? `${caption} [${number}]` : number;
      }
      let formulaError: string | undefined;
      for (const [ref, { row, expression, value }] of formulaElements) {
        const outcome = session.outcome(ref);
        const text = `${ref} = ${expressionText(expressions.get(ref)!, format)}`;
        const computed = "value" in outcome ? numberFormat.format(outcome.value) : "—";
        if (expression.textContent !== text) expression.textContent = text;
        if (value.value !== computed) value.value = computed;
        if (!row.closest("[hidden]") && "error" in outcome) formulaError ??= outcome.error;
      }
      for (const [id, { caption, value, note, expression }] of resultElements) {
        const row = display.get(id);
        if (caption.textContent !== row?.caption) caption.textContent = row?.caption ?? "";
        if (value.textContent !== row?.value) value.textContent = row?.value ?? "";
        if (note.textContent !== row?.note) note.textContent = row?.note ?? "";
        if (expression.hidden) continue;
        const ref = outputs.get(id)!.ref;
        const expanded = expressions.get(ref);
        expression.textContent = expanded === undefined ? format(ref) : expressionText(expanded, format);
      }
      const unavailableVisible = [...resultElements.keys()].find(id => unavailable.has(id) && !resultElements.get(id)!.value.closest("[hidden]"));
      const message = fieldError ?? formulaError ?? (unavailableVisible ? unavailable.get(unavailableVisible) : undefined);
      error.hidden = !message;
      error.textContent = message ?? "";
    }
    form.onsubmit = event => { event.preventDefault(); evaluate(); };
    activeDiagrams.push(...diagrams);
    refreshChoices();
    evaluate();
    return form;
  }
  function show(record: SavedCalculator, images: ReadonlyMap<string, Blob>, back = () => home()): void {
    reset(record.definition.name);
    const mismatches = incompatibleOutputs(record.definition);
    if (mismatches.length) {
      status.textContent = `Проверка за съвместимост: различен резултат за ${mismatches.join(", ")}. Оригиналният калкулатор е запазен.`;
      backAction("Назад", back);
      action("Експортирай оригиналния JSON", () => void exportFile([record]));
      return;
    }
    dialog.classList.add("is-using");
    const writes = new CalculatorWrites();
    activeWrites = writes;
    let revision = 0;
    const view = testForm(record.definition, patch => {
      const turn = ++revision;
      status.textContent = "";
      if (!patch) return;
      const write = writes.enqueue(() => updateCalculatorValues(database, record.id, new Map(patch))).then(definition => {
        record.definition = definition;
        if (view.isConnected && turn === revision) status.textContent = "Стойността е запазена.";
        return true;
      }, error => {
        if (view.isConnected && turn === revision) report(error);
        return false;
      });
      return write;
    }, images);
    view.querySelector("h3")?.remove();
    content.append(view);
    backAction("Назад", () => void run(async () => { await writes.settled(); }).then(back));
    action("Редактирай структурата", () => void run(async () => { await writes.settled(); visual(record, () => show(record, images, back), undefined, images); }));
    action("Експортирай JSON", () => void run(async () => { await writes.settled(); exportFile([record]); }));
    const quick = action("Чертеж", () => {});
    const manage = action("Връзки", () => {});
    const menu = document.createElement("details");
    menu.className = "calculator-more";
    const summary = document.createElement("summary");
    summary.className = "button";
    summary.textContent = "⋯";
    summary.setAttribute("aria-label", "Още действия");
    const secondary = document.createElement("div");
    for (const item of Array.from(actions.querySelectorAll<HTMLButtonElement>("button")).filter(button =>
      ["Редактирай структурата", "Експортирай JSON", "Връзки"].includes(button.textContent ?? ""),
    )) {
      secondary.append(item);
      item.addEventListener("click", () => { menu.open = false; });
    }
    menu.append(summary, secondary);
    actions.append(menu);
    attachDocumentLinks(database, {
      source: { id: record.id, name: record.definition.name, kind: "calculator", parentId: null },
      quick, manage,
      active: () => !dialog.hidden && view.isConnected,
      navigate: async id => {
        await writes.settled();
        afterClose = () => { void navigation.openPDF(id); };
        closeScreen();
      },
    });
  }
  function visual(
    record: SavedCalculator | undefined, back: () => void,
    destination: Destination = { parentId: navigation.folder() },
    storedImages: ReadonlyMap<string, Blob> = new Map(),
  ): void {
    const images = new Map(storedImages);
    // Formula editing can change the set of fields; reconcile order after building the formulas.
    const original = record?.definition;
    const draft = original && { ...original };
    if (draft) {
      delete draft.layout;
      draft.results = draft.results.filter(row => !row.combined);
    }
    let combined = original?.results.filter(row => row.combined) ?? [];
    const editor = formulaEditor(draft, report, () => combined.length);
    let order = original?.layout;
    function withCombined(definition: Calculator): Calculator {
      return { ...definition, results: [...definition.results.filter(row => !row.combined), ...combined] };
    }
    let arrangement: ReturnType<typeof editCalculatorLayout> | undefined;
    function build(): Calculator {
      const definition = withCombined(editor.build());
      if (arrangement) definition.results = [...definition.results.filter(row => !row.combined), ...arrangement.combined];
      const previous = arrangement?.items ?? order;
      return validateCalculator(previous ? { ...definition, layout: arrangeCalculator(definition, previous, false) } : definition);
    }
    function showEditor(): void {
      reset(original?.name ?? "Нов калкулатор");
      dialog.classList.add("is-building");
      content.append(arrangement?.element ?? editor.element);
      backAction("Назад", back);
      action(arrangement ? "Формули" : "Подредба", () => {
        try {
          if (arrangement) {
            order = arrangement.items;
            combined = arrangement.combined;
            arrangement = undefined;
          } else {
            arrangement = editCalculatorLayout(withCombined(editor.build()), order, report, images);
          }
          showEditor();
        } catch (error) { report(error); }
      });
      const advanced = document.createElement("details");
      advanced.className = "calculator-more";
      const summary = document.createElement("summary");
      summary.className = "button";
      summary.textContent = "⋯";
      summary.setAttribute("aria-label", "Разширено редактиране");
      const items = document.createElement("div");
      const json = action("Разширено редактиране (JSON)", () => void run(async () => {
        const candidate = await inlineCalculatorAssets(build(), images);
        edit(candidate, record?.id, showEditor, undefined, destination);
      }));
      items.append(json);
      advanced.append(summary, items);
      actions.append(advanced);
      const save = action("Запази", async () => {
        let saved: string[] | undefined;
        await run(async () => { saved = await saveCalculators(database, [build()], record?.id, destination, images); });
        if (!saved) return;
        void navigation.refresh().catch(() => {});
        await open(saved[0]);
      });
      save.classList.add("primary");
      save.setAttribute("aria-label", "Запази калкулатора");
    }
    showEditor();
  }
  function edit(
    definition: Calculator, id: string | undefined, back: () => void, draft?: string,
    destination: Destination = { parentId: navigation.folder() },
  ): void {
    reset(definition.name);
    const label = document.createElement("label");
    label.textContent = "Определение на калкулатора (JSON)";
    const area = document.createElement("textarea");
    area.spellcheck = false;
    area.rows = 13;
    area.value = draft ?? encodeCalculators([definition]);
    label.append(area);
    content.append(label);
    backAction("Отказ", back);
    action("Преглед и тест", () => {
      try {
        const [candidate, second] = decodeCalculators(area.value);
        if (second) throw new CalculatorError("Редакторът записва един калкулатор.");
        preview([candidate], id, () => edit(definition, id, back, area.value, destination), destination);
      } catch (error) { report(error); }
    });
  }
  function preview(
    definitions: Calculator[], id?: string, back = () => home(),
    destination: Destination = { parentId: navigation.folder() },
    onSaved?: () => void,
  ): void {
    reset();
    const heading = document.createElement("p");
    heading.textContent = `Предварителен преглед · ${definitions.length} калкулатора`;
    content.append(heading);
    const test = document.createElement("div");
    if (definitions.length > 1) {
      const label = document.createElement("label");
      label.textContent = "Калкулатор за тестване";
      const select = document.createElement("select");
      definitions.forEach(({ name }, index) => select.add(new Option(name, String(index))));
      select.onchange = () => {
        disposeDiagrams();
        test.replaceChildren(testForm(definitions[Number(select.value)]));
      };
      label.append(select);
      content.append(label);
    }
    test.append(testForm(definitions[0]));
    content.append(test);
    backAction("Назад", back);
    action("Потвърди запис", async () => {
      let saved: string[] | undefined;
      await run(async () => { saved = await saveCalculators(database, definitions, id, destination); });
      if (!saved) return;
      void navigation.refresh().catch(() => {});
      if (destination.pdfId) await open(saved[0]);
      else if (onSaved) onSaved();
      else home("Калкулаторите са записани.");
    });
  }

  async function loadScreen(id: string): Promise<void> {
    const route = currentRoute;
    reset();
    const record = await readCalculator(database, id).catch(error => {
      if (route === currentRoute) report(error);
      return undefined;
    });
    if (route !== currentRoute) return;
    if (!record) {
      backAction("Назад", closeScreen);
      status.textContent ||= "Калкулаторът не е намерен.";
      return;
    }
    try {
      const assets = await readCalculatorAssets(database, record);
      if (route === currentRoute) show(record, assets, closeScreen);
    } catch (error) {
      if (route === currentRoute) {
        backAction("Назад", closeScreen);
        report(error);
      }
    }
  }

  async function open(id: string, push = false): Promise<void> {
    openScreen(id, push);
    await loadScreen(id);
  }

  function createForPDF(id: string): void {
    if (dialog.hidden) openScreen();
    visual(undefined, () => {
      afterClose = () => { void navigation.openPDF(id); };
      closeScreen();
    }, { pdfId: id });
  }

  opener.disabled = false;
  opener.onclick = () => { openScreen(); home(); };
  const closeImport = () => closeScreen();
  function chooseFile(back: () => void): void {
    fileImport = { destination: { parentId: navigation.folder() }, back };
    (!dialog.hidden ? dialog : document.body).append(picker);
    picker.click();
  }
  function pasteJSON(back: () => void, destination = { parentId: navigation.folder() }, draft = ""): void {
    if (dialog.hidden) openScreen();
    reset();
    const label = document.createElement("label");
    label.textContent = "JSON";
    const area = document.createElement("textarea");
    area.spellcheck = false;
    area.autocapitalize = "off";
    area.rows = 10;
    area.value = draft;
    label.append(area);
    content.append(label);
    backAction("Отказ", back);
    action("Преглед и тест", () => {
      try {
        preview(decodeCalculators(area.value), undefined, () => pasteJSON(back, destination, area.value),
          destination, back === closeImport ? closeImport : undefined);
      } catch (error) { report(error); }
    });
    area.focus();
  }

  const importFile = document.querySelector<HTMLButtonElement>("#import-calculator-json")!;
  const paste = document.querySelector<HTMLButtonElement>("#paste-calculator-json")!;
  importFile.disabled = paste.disabled = false;
  importFile.onclick = () => chooseFile(closeImport);
  paste.onclick = () => pasteJSON(closeImport);
  picker.onchange = () => {
    const files = Array.from(picker.files ?? []);
    const request = fileImport;
    fileImport = undefined;
    picker.value = "";
    if (!files.length || !request) return;
    if (dialog.hidden) {
      openScreen();
      reset();
      backAction("Затвори", closeImport);
    }
    void run(async () => preview(await readCalculatorFiles(files), undefined, request.back, request.destination,
      request.back === closeImport ? closeImport : undefined));
  };
  function create(): void {
    if (dialog.hidden) openScreen();
    visual(undefined, () => closeScreen());
  }
  if (historyRoute()) void restoreHistory();
  return { open, createForPDF, create };
}
