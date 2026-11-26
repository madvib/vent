// packages/vent/src/bundle/config_cache.ts — one config evaluation per input.
//
// `loadVentConfig`/`loadViteConfigPlugins` bundle the config through Rolldown,
// fetch registry manifests, and instantiate plugins. A rebuild that leaves the
// config and manifest untouched must not pay that again: the identity of the
// evaluated plugin array is also what lets plugin-internal caches survive
// between rebuilds.
//
// The cache holds several evaluations, not just the last: switching a
// workspace between runtimes re-derives the config text, and every miss is a
// full Rolldown build. `@rolldown/browser` starts a global WASM async runtime
// per build and shuts it down on close, and repeated lifecycles eventually
// stop settling (`generate()` hangs) — so repeat visits to a config that was
// already evaluated must not build again.

/**
 * FNV-1a over the parts, with a field separator between them so
 * `["ab", "c"]` never collides with `["a", "bc"]`.
 */
export function configKey(parts: ReadonlyArray<string>): string {
  let hash = 0x811c9dc5;
  for (const part of parts) {
    hash ^= 0x1f;
    hash = Math.imul(hash, 0x01000193);
    for (let index = 0; index < part.length; index += 1) {
      hash ^= part.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export interface ConfigCache<T, Input> {
  /**
   * Answers a cached value when `key` was evaluated before; otherwise runs
   * `load(input)`. Concurrent reads of one key share the in-flight promise;
   * a rejection drops the entry so the next read retries, and `delete` drops
   * a value whose evaluation never settled.
   */
  read(key: string, input: Input): Promise<T>;
  delete(key: string): void;
}

/** Distinct configs a session keeps warm. Five runtimes plus edits. */
const DEFAULT_CAPACITY = 8;

export function createConfigCache<T, Input>(
  load: (input: Input) => Promise<T>,
  capacity = DEFAULT_CAPACITY,
): ConfigCache<T, Input> {
  const entries = new Map<string, Promise<T>>();
  return {
    read: (key, input) => {
      const hit = entries.get(key);
      if (hit !== undefined) {
        // Refresh recency: a repeatedly used config must outlive a one-off.
        entries.delete(key);
        entries.set(key, hit);
        return hit;
      }
      const value = load(input).catch((error: unknown) => {
        entries.delete(key);
        throw error;
      });
      entries.set(key, value);
      while (entries.size > capacity) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return value;
    },
    delete: (key) => {
      entries.delete(key);
    },
  };
}
