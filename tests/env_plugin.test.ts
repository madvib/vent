// packages/vent/tests/env_plugin.test.ts — env inliner tests.
// Given module code touching import.meta.env, When the vent:env transform
// runs, Then exposed values inline, secrets refuse, unknowns refuse.
import { test } from "bun:test";
import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import {
  createEnvPlugin,
  createHotRewritePlugin,
} from "../src/bundle/env_plugin.ts";
import type { Diagnostic } from "../src/bundle/compatibility.ts";

function runTransform(
  plugin: RolldownPlugin,
  code: string,
  id: string,
): string | null {
  const hook: unknown = plugin.transform;
  if (typeof hook !== "function")
    throw new Error("Expected a function transform");
  const out: unknown = hook.call({}, code, id);
  if (typeof out === "string") return out;
  if (out === null || out === undefined) return null;
  throw new Error(`unexpected env transform result: ${String(out)}`);
}

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

test("modules without env access pass through untouched", () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = createEnvPlugin(
    { mode: "development", values: {} },
    diagnostics,
  );
  const code = `export const x = 1;\n`;
  equal(runTransform(plugin, code, "src/a.ts"), null);
  equal(diagnostics.length, 0);
});

test("MODE/DEV/PROD inline against the mode", () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = createEnvPlugin(
    { mode: "production", values: {} },
    diagnostics,
  );
  const out = runTransform(
    plugin,
    `export const m = import.meta.env.MODE;\nexport const d = import.meta.env.DEV;\nexport const p = import.meta.env.PROD;\n`,
    "src/a.ts",
  );
  if (out === null) throw new Error("Expected rewritten code");
  if (!out.includes(`"production"`)) throw new Error("Expected MODE inlined");
  if (!out.includes(`false`) || !out.includes(`true`)) {
    throw new Error("Expected DEV/PROD inlined");
  }
  equal(diagnostics.length, 0);
});

test("exposed values inline", () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = createEnvPlugin(
    {
      mode: "development",
      values: { API_URL: "https://x.example" },
      expose: ["API_URL"],
    },
    diagnostics,
  );
  const out = runTransform(
    plugin,
    `export const u = import.meta.env.API_URL;\n`,
    "src/a.ts",
  );
  if (out === null || !out.includes(`"https://x.example"`)) {
    throw new Error("Expected the exposed value inlined");
  }
  equal(diagnostics.length, 0);
});

test("secret reads refuse and never inline", () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = createEnvPlugin(
    {
      mode: "development",
      values: { SECRET_API_KEY: "s3cr3t" },
      expose: [],
      secrets: ["SECRET_API_KEY"],
    },
    diagnostics,
  );
  const out = runTransform(
    plugin,
    `export const k = import.meta.env.SECRET_API_KEY;\n`,
    "src/a.ts",
  );
  if (out === null || out.includes("s3cr3t")) {
    throw new Error("Expected the secret value to never ship");
  }
  equal(diagnostics.length, 1);
  equal(diagnostics[0]?.code, "secret-env");
});

test("unexposed reads refuse", () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = createEnvPlugin(
    { mode: "development", values: {}, expose: [] },
    diagnostics,
  );
  runTransform(
    plugin,
    `export const u = import.meta.env.API_URL;\n`,
    "src/a.ts",
  );
  equal(diagnostics.length, 1);
  equal(diagnostics[0]?.code, "uninlined-env");
});

test("hot rewrite maps import.meta.hot to the page accessor", () => {
  const plugin = createHotRewritePlugin();
  const out = runTransform(
    plugin,
    `import.meta.hot.accept(() => {});\n`,
    "src/main.ts",
  );
  if (out === null) throw new Error("expected a rewrite");
  if (!out.includes('globalThis.__ventHot.hotFor("src/main.ts")')) {
    throw new Error(`missing page accessor:\n${out}`);
  }
  if (!out.includes("import_meta_hot.accept")) {
    throw new Error(`missing rewritten call:\n${out}`);
  }
  equal(runTransform(plugin, `console.log(1);\n`, "src/plain.ts"), null);
});
