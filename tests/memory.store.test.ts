// packages/vent/tests/memory.store.test.ts — the embed's store contract.
// Given a memory store, When a workspace is written, read, listed and pruned,
// Then it answers with the same shapes as the OPFS driver, keeps the same path
// refusals, returns copies rather than handles into its map, and announces
// every change — so a caller cannot tell which driver it holds.
import { test } from "bun:test";
import { createMemoryStore } from "../src/opfs/memory.ts";
import type { VfsEvent } from "../src/opfs/opfs.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function deepEqual(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`Expected ${b}, got ${a}`);
}

test("reads, lists and removes workspace paths", async () => {
  const store = createMemoryStore();
  equal((await store.write("src/b.ts", "b")).ok, true);
  equal((await store.write("src/a.ts", "a")).ok, true);
  deepEqual(await store.list(), ["src/a.ts", "src/b.ts"]);

  const text = await store.readText("src/a.ts");
  equal(text.ok && text.value, "a");
  const bytes = await store.read("src/b.ts");
  equal(bytes.ok && new TextDecoder().decode(bytes.value), "b");

  equal((await store.remove("src/a.ts")).ok, true);
  deepEqual(await store.list(), ["src/b.ts"]);
  const gone = await store.readText("src/a.ts");
  equal(gone.ok, false);
  equal(!gone.ok && gone.error.code, "unknown-path");
});

test("returns copies, so a caller cannot mutate the workspace behind its back", async () => {
  const store = createMemoryStore();
  const written = new Uint8Array([1, 2, 3]);
  await store.write("blob.bin", written);
  written[0] = 9;

  const first = await store.read("blob.bin");
  if (!first.ok) throw new Error("read failed");
  equal(first.value[0], 1);
  first.value[0] = 7;

  const second = await store.read("blob.bin");
  equal(second.ok && second.value[0], 1);
});

test("refuses the same paths the OPFS driver refuses", async () => {
  const store = createMemoryStore();
  const traversal = await store.write("../escape.ts", "x");
  equal(!traversal.ok && traversal.error.code, "illegal-path");
  const absolute = await store.write("/rooted.ts", "x");
  equal(!absolute.ok && absolute.error.code, "illegal-path");
  const empty = await store.write("", "x");
  equal(!empty.ok && empty.error.code, "illegal-path");
  const appdata = await store.write("appdata/cache.bin", "x");
  equal(!appdata.ok && appdata.error.code, "refused-appdata");
  deepEqual(await store.list(), []);
});

test("announces every change, and only to live listeners", async () => {
  const store = createMemoryStore();
  const events: VfsEvent[] = [];
  const stop = store.onChange((event) => events.push(event));

  await store.write("src/app.ts", "one");
  await store.write("src/app.ts", "two");
  await store.remove("src/app.ts");
  stop();
  await store.write("src/after.ts", "three");

  deepEqual(events, [
    { path: "src/app.ts", kind: "write" },
    { path: "src/app.ts", kind: "write" },
    { path: "src/app.ts", kind: "delete" },
  ]);
});

test("seeds from a map the caller already holds", async () => {
  const files = new Map<string, string | Uint8Array>([
    ["index.html", "<html>"],
  ]);
  const store = createMemoryStore(files);
  const text = await store.readText("index.html");
  equal(text.ok && text.value, "<html>");
  await store.write("src/main.ts", "export {};");
  deepEqual([...files.keys()], ["index.html", "src/main.ts"]);
});
