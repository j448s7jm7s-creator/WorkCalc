import { CalculatorGraph } from "./calculator-engine.js";
import type { CalculationOutcome } from "./calculator-engine.js";
import type { Calculator } from "./calculator.js";

export class CalculatorSession {
  #graph: CalculatorGraph;

  constructor(definition: Calculator) {
    this.#graph = new CalculatorGraph(definition);
  }

  replaceStructure(definition: Calculator): void {
    this.#graph = new CalculatorGraph(definition);
  }

  setInput(id: string, value: number): void {
    this.#graph.setInput(id, value);
  }

  outcome(ref: string): CalculationOutcome {
    return this.#graph.outcome(ref);
  }
}
