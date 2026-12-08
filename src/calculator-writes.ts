export class CalculatorWrites {
  #tail: Promise<void> = Promise.resolve();

  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation);
    this.#tail = result.then(() => {}, () => {});
    return result;
  }

  settled(): Promise<void> {
    return this.#tail;
  }
}
