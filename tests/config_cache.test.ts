import { test } from "bun:test";
import { configKey, createConfigCache } from "../src/bundle/config_cache.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

test("identical keys load once and share the evaluated value", async () => {
  let loads = 0;
  const cache = createConfigCache(
    async (input: { readonly source: string }) => {
      loads += 1;
      return { evaluated: loads, source: input.source };
    },
  );
  const key = configKey(["a", "b"]);
  const [first, second] = await Promise.all([
    cache.read(key, { source: "x" }),
    cache.read(key, { source: "x" }),
  ]);
  equal(loads, 1);
  equal(first, second);
  equal((await cache.read(key, { source: "x" })).evaluated, 1);
});

test("a second key stays cached when a third is evaluated", async () => {
  let loads = 0;
  const cache = createConfigCache(async () => {
    loads += 1;
    return loads;
  });
  const solid = configKey(["solid"]);
  const vue = configKey(["vue"]);
  const svelte = configKey(["svelte"]);
  equal(await cache.read(solid, null), 1);
  equal(await cache.read(vue, null), 2);
  equal(await cache.read(svelte, null), 3);
  // The whole point: revisiting a runtime must not rebuild its config.
  equal(await cache.read(solid, null), 1);
  equal(await cache.read(vue, null), 2);
  equal(loads, 3);
});

test("the oldest key is evicted past capacity", async () => {
  let loads = 0;
  const cache = createConfigCache(async () => {
    loads += 1;
    return loads;
  }, 2);
  equal(await cache.read("a", null), 1);
  equal(await cache.read("b", null), 2);
  equal(await cache.read("c", null), 3);
  equal(await cache.read("a", null), 4);
  equal(await cache.read("c", null), 3);
  equal(loads, 4);
});

test("a rejected evaluation is retried on the next read", async () => {
  let loads = 0;
  const cache = createConfigCache(async () => {
    loads += 1;
    if (loads === 1) throw new Error("registry fetch failed");
    return loads;
  });
  let message = "";
  try {
    await cache.read("config", null);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  equal(message, "registry fetch failed");
  equal(await cache.read("config", null), 2);
});

test("delete drops a value whose evaluation never settled", async () => {
  let loads = 0;
  const cache = createConfigCache(async () => {
    loads += 1;
    if (loads === 1) return new Promise<number>(() => undefined);
    return loads;
  });
  void cache.read("stalled", null);
  cache.delete("stalled");
  equal(await cache.read("stalled", null), 2);
});

test("fields are separated so part boundaries cannot collide", () => {
  const split = configKey(["ab", "c"]);
  const joined = configKey(["a", "bc"]);
  equal(split === joined, false);
});
