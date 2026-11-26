// packages/vent/tests/plugin_hmr.test.ts — plugin-injected HMR boundaries.
//
// Given a workspace with no `import.meta.hot` literals whose plugin appends
// `import.meta.hot.accept()` to a marker module in `transform`, When
// `bundleWorkspace` runs, Then the emitted `hmrBoundaries` contains the
// marker path (post-transform sniff) and its artifact exists. Framework-blind
// by construction: no SFC, no Refresh, no per-framework codegen.
import { test } from "bun:test";
import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import { bundleWorkspace } from "../src/bundle/bundle.ts";
test("plugin-injected accept lands in the boundary table", async () => {
  const plugin: RolldownPlugin = {
    name: "vent-test-inject-accept",
    transform(code: string, id: string): string | undefined {
      if (id === "src/marker.js") {
        return `${code}\nif (import.meta.hot !== undefined) { import.meta.hot.accept(); }\n`;
      }
      return undefined;
    },
  };
  const out = await bundleWorkspace({
    entries: { app: "src/main.js" },
    files: {
      "package.json": JSON.stringify({ dependencies: {} }),
      "src/main.js": `import { label } from "./marker.js";\nconst root = document.getElementById("app");\nif (root !== null) root.textContent = label;\n`,
      "src/marker.js": `export const label = "marker-one";\n`,
    },
    map: { imports: {} },
    plugins: [plugin],
    fetch: () => Promise.reject(new Error("no registry in unit test")),
    env: { mode: "development", values: {} },
  });
  const boundary = out.hmrBoundaries["src/marker.js"];
  if (boundary === undefined) {
    throw new Error(
      `Expected src/marker.js in hmrBoundaries, got: ${JSON.stringify(Object.keys(out.hmrBoundaries))}`,
    );
  }
  if (out.hmrArtifacts["dist/_hmr/src/marker.js.js"] === undefined) {
    throw new Error("Expected an HMR artifact for the marker module");
  }
});

test("plugin-injected runtime import resolves without breaking the boundary", async () => {
  const plugin: RolldownPlugin = {
    name: "vent-test-inject-runtime",
    transform(code: string, id: string): string | undefined {
      if (id === "src/marker.js") {
        return `import "virtual:test-runtime";\n${code}\nif (typeof import.meta.hot !== "undefined") { import.meta.hot.accept(); }\n`;
      }
      return undefined;
    },
  };
  const out = await bundleWorkspace({
    entries: { app: "src/main.js" },
    files: {
      "package.json": JSON.stringify({ dependencies: {} }),
      "vent.json": JSON.stringify({
        __embed_modules__: {
          "virtual:test-runtime": `export const runtime = "runtime-ok";\n`,
        },
      }),
      "src/main.js": `import { label } from "./marker.js";\nconst root = document.getElementById("app");\nif (root !== null) root.textContent = label;\n`,
      "src/marker.js": `export const label = "marker-one";\n`,
    },
    map: { imports: {} },
    plugins: [plugin],
    fetch: () => Promise.reject(new Error("no registry in unit test")),
    env: { mode: "development", values: {} },
  });
  // The boundary survives the injected import (hot-apply verdict intact).
  if (out.hmrBoundaries["src/marker.js"] === undefined) {
    throw new Error("injected runtime import broke the marker boundary");
  }
  // The linker rewrote the virtual runtime to a data URL (no bare spec
  // leaks into the served artifact); the collector skips it as embedded.
  const artifact = out.hmrArtifacts["dist/_hmr/src/marker.js.js"] ?? "";
  if (artifact.includes('"virtual:test-runtime"')) {
    throw new Error("bare virtual spec leaked into the HMR artifact");
  }
  if (!artifact.includes("data:text/javascript")) {
    throw new Error("virtual runtime was not linked to a data URL");
  }
  if (out.unresolved.includes("virtual:test-runtime")) {
    throw new Error("embedded runtime wrongly reported unresolved");
  }
});

test("unresolvable injected runtime joins unresolved, never throws", async () => {
  const plugin: RolldownPlugin = {
    name: "vent-test-inject-ghost",
    transform(code: string, id: string): string | undefined {
      if (id === "src/marker.js") {
        return `import "ghost:runtime-that-does-not-exist";\n${code}\nif (typeof import.meta.hot !== "undefined") { import.meta.hot.accept(); }\n`;
      }
      return undefined;
    },
  };
  const out = await bundleWorkspace({
    entries: { app: "src/main.js" },
    files: {
      "package.json": JSON.stringify({ dependencies: {} }),
      "src/main.js": `import { label } from "./marker.js";\nconst root = document.getElementById("app");\nif (root !== null) root.textContent = label;\n`,
      "src/marker.js": `export const label = "marker-one";\n`,
    },
    map: { imports: {} },
    plugins: [plugin],
    fetch: () => Promise.reject(new Error("no registry in unit test")),
    env: { mode: "development", values: {} },
  });
  if (!out.unresolved.includes("ghost:runtime-that-does-not-exist")) {
    throw new Error(
      `ghost runtime missing from unresolved: ${JSON.stringify(out.unresolved)}`,
    );
  }
  if (out.hmrBoundaries["src/marker.js"] === undefined) {
    throw new Error("unresolvable runtime broke the marker boundary");
  }
});

test("single-threaded entries and HMR share one module-map compile", async () => {
  // The entry loop and the HMR step consume the same compile: a counting
  // plugin observes exactly one transform per module. Forcing
  // `crossOriginIsolated = false` takes the real single-threaded entry
  // path (the selector the product reads — no test-only seam). Pre-hoist
  // this fails: the entry compiles the map, then the HMR step compiles it
  // again (count 2 per module).
  const counts = new Map<string, number>();
  const plugin: RolldownPlugin = {
    name: "vent-test-count-transforms",
    transform(code: string, id: string): undefined {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      return undefined;
    },
  };
  const priorDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "crossOriginIsolated",
  );
  Object.defineProperty(globalThis, "crossOriginIsolated", {
    value: false,
    writable: true,
    configurable: true,
  });
  try {
    const out = await bundleWorkspace({
      entries: { app: "src/main.js" },
      files: {
        "package.json": JSON.stringify({ dependencies: {} }),
        "src/main.js": `import { label } from "./marker.js";\nconst root = document.getElementById("app");\nif (root !== null) root.textContent = label;\n`,
        "src/marker.js": `export const label = "marker-one";\n`,
      },
      map: { imports: {} },
      plugins: [plugin],
      fetch: () => Promise.reject(new Error("no registry in unit test")),
      env: { mode: "development", values: {} },
    });
    if (out.artifacts["dist/app.js"] === undefined) {
      throw new Error("single-threaded entry missing its artifact");
    }
    for (const id of ["src/main.js", "src/marker.js"]) {
      const count = counts.get(id) ?? 0;
      if (count !== 1) {
        throw new Error(`expected 1 transform of ${id}, saw ${count}`);
      }
    }
  } finally {
    if (priorDesc === undefined) {
      Object.defineProperty(globalThis, "crossOriginIsolated", {
        value: undefined,
        writable: true,
        configurable: true,
      });
    } else {
      Object.defineProperty(globalThis, "crossOriginIsolated", priorDesc);
    }
  }
});
