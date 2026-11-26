// packages/vent/tests/probe-custom-map.test.ts — probes see custom maps.
//
// Given a store with `vent.json#importMap` pinning a spec, When the probe map
// merges custom entries, Then a spec missing from the registry map probes
// without a false `resolve-error` — so hosts pinning unreleased modules get
// honest compatibility instead of a refusal.
import { test } from "bun:test";
import { probeMapWithCustomEntries } from "../src/page/client.ts";
import { probePackageSpec } from "../src/bundle/probe.ts";
import type { OpfsStore, StoreResult } from "../src/opfs/opfs.ts";

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${what} to be ${String(expected)}, got ${String(actual)}`,
    );
  }
}

function storeOf(files: Readonly<Record<string, string>>): OpfsStore {
  const readText = async (path: string): Promise<StoreResult<string>> => {
    const value = files[path];
    if (value === undefined) {
      return {
        ok: false,
        error: { code: "unknown-path", path, message: `${path} missing` },
      };
    }
    return { ok: true, value };
  };
  const failing = async (): Promise<never> => {
    throw new Error("not implemented in probe test store");
  };
  return {
    readText,
    read: async (path) => {
      const found = await readText(path);
      if (!found.ok) {
        return {
          ok: false as const,
          error: found.error,
        };
      }
      return {
        ok: true as const,
        value: new TextEncoder().encode(found.value),
      };
    },
    write: failing,
    remove: failing,
    list: failing,
    onChange: () => () => {},
  };
}

test("custom-mapped spec probes without false resolve-error", async () => {
  const store = storeOf({
    "vent.json": JSON.stringify({
      importMap: { "@spinjs/spin": "https://cdn.example.com/spin.js" },
    }),
  });
  const merged = await probeMapWithCustomEntries(store, { imports: {} });
  equal(
    merged.imports["@spinjs/spin"],
    "https://cdn.example.com/spin.js",
    "merged entry",
  );
  const probe = probePackageSpec({
    spec: "@spinjs/spin",
    name: "@spinjs/spin",
    version: null,
    map: merged,
    missing: [],
    entryText: "export const createSignal = () => ({});",
  });
  if (probe.status === "refused") {
    throw new Error(
      `Expected no refusal, got ${probe.diagnostics.map((d) => d.code).join(",")}`,
    );
  }
});

test("unmerged registry map still refuses the missing entry", async () => {
  const store = storeOf({});
  const merged = await probeMapWithCustomEntries(store, { imports: {} });
  equal(merged.imports["@spinjs/spin"], undefined, "no merged entry");
  const probe = probePackageSpec({
    spec: "@spinjs/spin",
    name: "@spinjs/spin",
    version: null,
    map: merged,
    missing: [],
    entryText: "",
  });
  equal(probe.status, "refused", "missing entry refuses");
  equal(probe.diagnostics[0]?.code, "resolve-error", "resolve-error code");
});

test("unreadable vent.json leaves the registry map untouched", async () => {
  const store = storeOf({ "vent.json": "{oops" });
  const merged = await probeMapWithCustomEntries(store, {
    imports: { react: "https://esm.sh/react@19.0.0" },
  });
  equal(
    merged.imports["react"],
    "https://esm.sh/react@19.0.0",
    "registry entry kept",
  );
  equal(Object.keys(merged.imports).length, 1, "no custom entries added");
});
