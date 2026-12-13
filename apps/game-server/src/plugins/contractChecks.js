// Installed only for local conformance tests. Runs entirely inside the room realm.
// Keep this factory self-contained: its source is evaluated by vm, not called in host.
export function createContractChecks() {
  let mutation = null;
  const rejectWrite = () => { mutation = 'Plugin mutated an input argument'; throw new Error(mutation); };
  function readonly(value, cache = new WeakMap()) {
    if (!value || typeof value !== 'object') return value;
    if (cache.has(value)) return cache.get(value);
    const proxy = new Proxy(value, {
      get(target, key) { return readonly(Reflect.get(target, key), cache); },
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        return descriptor && Object.hasOwn(descriptor, 'value') ? { ...descriptor, value: readonly(descriptor.value, cache) } : descriptor;
      },
      set: rejectWrite, deleteProperty: rejectWrite, defineProperty: rejectWrite,
      setPrototypeOf: rejectWrite, preventExtensions: rejectWrite,
    });
    cache.set(value, proxy);
    return proxy;
  }
  function assertJSON(value) {
    let nodes = 0;
    const ancestors = new Set();
    function visit(item, depth = 0) {
      if (++nodes > 100000 || depth > 100) throw new Error('Plugin JSON exceeds structural budget');
      if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
      if (typeof item === 'number' && Number.isFinite(item)) return;
      if (typeof item !== 'object') throw new Error('Plugin output must round-trip through JSON without losing values');
      if (ancestors.has(item)) throw new Error('Plugin output contains a cycle');
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
        throw new Error('Plugin output must contain only plain JSON objects and arrays');
      if (Object.getOwnPropertySymbols(item).length) throw new Error('Plugin output contains symbol keys');
      ancestors.add(item);
      if (Array.isArray(item)) for (let i = 0; i < item.length; i++) {
        if (!Object.hasOwn(item, i)) throw new Error('Plugin output contains a sparse array');
      }
      for (const key of Object.getOwnPropertyNames(item)) {
        if (Array.isArray(item) && key === 'length') continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor.enumerable || descriptor.get || descriptor.set) throw new Error('Plugin output contains a non-JSON property');
        if (Array.isArray(item) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length))
          throw new Error('Plugin array contains a property JSON would discard');
        visit(descriptor.value, depth + 1);
      }
      ancestors.delete(item);
    }
    visit(value);
    if (JSON.stringify(value).length > 1024 * 1024) throw new Error('Plugin JSON exceeds 1 MB');
  }
  return { readonly, assertJSON, start() { mutation = null; }, finish() { if (mutation) throw new Error(mutation); } };
}
