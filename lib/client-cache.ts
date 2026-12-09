"use client";

/**
 * Tiny stale-while-revalidate store: in-memory Map mirrored to sessionStorage
 * so page switches and reloads paint instantly from the last response.
 */
export function createSessionCache<T>(namespace: string, maxEntries = 12) {
  const storageKey = `swr:${namespace}:v1`;
  let mem: Map<string, { at: number; value: T }> | null = null;

  function load(): Map<string, { at: number; value: T }> {
    if (mem) return mem;
    mem = new Map();
    if (typeof window === "undefined") return mem;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        for (const [k, v] of JSON.parse(raw) as [string, { at: number; value: T }][]) {
          mem.set(k, v);
        }
      }
    } catch {
      // corrupted / unavailable storage — start empty
    }
    return mem;
  }

  function persist() {
    if (typeof window === "undefined" || !mem) return;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify([...mem.entries()]));
    } catch {
      // quota exceeded — memory copy still works
    }
  }

  return {
    get(key: string): { at: number; value: T } | null {
      return load().get(key) ?? null;
    },
    set(key: string, value: T) {
      const m = load();
      m.delete(key);
      m.set(key, { at: Date.now(), value });
      while (m.size > maxEntries) {
        const oldest = m.keys().next().value;
        if (oldest === undefined) break;
        m.delete(oldest);
      }
      persist();
    },
    update(fn: (key: string, value: T) => T | null) {
      const m = load();
      for (const [k, v] of m) {
        const next = fn(k, v.value);
        if (next === null) m.delete(k);
        else if (next !== v.value) m.set(k, { at: v.at, value: next });
      }
      persist();
    },
    clear() {
      load().clear();
      persist();
    },
  };
}
