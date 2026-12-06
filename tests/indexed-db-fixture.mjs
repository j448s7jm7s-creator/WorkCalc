import assert from "node:assert/strict";

// An IndexedDB test double with committed snapshots, asynchronous requests and rollback.
export class IndexedDBFixture {
  stores = new Map([["entries", new Map()]]);
  version = 1;
  failWrite;
  beforeWrite;
  closed = 0;

  open(name, version) {
    assert.equal(name, "shopdraw");
    const request = {};
    queueMicrotask(() => {
      request.result = {
        createObjectStore: name => {
          this.stores.set(name, new Map());
          request.transaction?.addStore(name);
        },
        transaction: (names, mode) => this.transaction(names, mode),
        close: () => { this.closed++; },
      };
      if (version > this.version) {
        const previous = this.version;
        if (previous >= 4) {
          const before = new Map(this.stores);
          const tx = this.transaction([...this.stores.keys()], "readwrite");
          request.transaction = tx;
          tx.oncomplete = () => {
            this.version = version;
            request.onsuccess();
          };
          tx.onerror = event => { request.error = event.target.error; };
          tx.onabort = () => {
            this.stores = before;
            request.onerror();
          };
          request.onupgradeneeded({ oldVersion: previous });
          return;
        }
        request.onupgradeneeded({ oldVersion: previous });
        this.version = version;
      }
      request.onsuccess();
    });
    return request;
  }

  transaction(names, mode = "readonly") {
    if (typeof names === "string") names = [names];
    const snapshot = new Map(names.map(name => [name, new Map(this.stores.get(name))]));
    let aborted = false;
    let pending = 0;
    const tx = {
      addStore(name) { snapshot.set(name, new Map()); },
      abort() {
        aborted = true;
        queueMicrotask(() => tx.onabort());
      },
      objectStore: name => {
        const records = snapshot.get(name);
        const write = (value, key, unique) => schedule(() => {
          assert.equal(mode, "readwrite");
          this.beforeWrite?.(name);
          if (this.failWrite?.store === name) throw this.failWrite.error;
          if (unique && records.has(key)) throw new DOMException("Duplicate key", "ConstraintError");
          if (value === undefined) records.delete(key);
          else records.set(key, structuredClone(value));
        });
        return {
          get: key => schedule(() => structuredClone(records.get(key))),
          getAllKeys: () => schedule(() => [...records.keys()]),
          clear: () => schedule(() => records.clear()),
          getAll: () => schedule(() => structuredClone([...records.values()])),
          add: (value, key = value.id) => write(value, key, true),
          put: (value, key = value.id) => write(value, key, false),
          delete: key => write(undefined, key, false),
        };
      },
    };
    const schedule = work => {
      const request = {};
      pending++;
      queueMicrotask(() => {
        if (aborted) return;
        try {
          request.result = work();
          request.onsuccess?.();
        } catch (error) {
          request.error = error;
          tx.onerror({ target: request });
          tx.abort();
        }
        pending--;
        if (!aborted && pending === 0) {
          if (mode === "readwrite") {
            for (const [name, records] of snapshot) this.stores.set(name, records);
          }
          tx.oncomplete?.();
        }
      });
      return request;
    };
    return tx;
  }
}
