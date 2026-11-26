// packages/vent/tsdown.config.ts — builds @jibe.run/vent browser runtime assets + publishable ESM/d.ts library.
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "tsdown";

const require = createRequire(import.meta.url);
const rolldownDistDir = dirname(require.resolve("@rolldown/browser"));
const wasmSource = join(rolldownDistDir, "rolldown-binding.wasm32-wasi.wasm");
const wasiWorkerSource = join(rolldownDistDir, "wasi-worker-browser.mjs");
const wasmTarget = new URL(
  "./dist/rolldown-binding.wasm32-wasi.wasm",
  import.meta.url,
);

export default defineConfig([
  // 1. Self-contained browser runtime assets (served from `/vent/*`).
  {
    entry: { vent: "./src/page/boot.ts" },
    outDir: "./dist",
    format: ["esm"],
    dts: false,
    platform: "browser",
    deps: { alwaysBundle: [/.*/] },
    outputOptions: { entryFileNames: "[name].js", inlineDynamicImports: true },
    plugins: [
      {
        name: "copy-wasm",
        async writeBundle(): Promise<void> {
          await mkdir(new URL("./", wasmTarget), { recursive: true });
          await copyFile(wasmSource, wasmTarget);
        },
      },
    ],
  },
  {
    entry: { sw: "./src/sw/sw.ts" },
    outDir: "./dist",
    format: ["esm"],
    dts: false,
    platform: "browser",
    deps: { alwaysBundle: [/.*/] },
    outputOptions: { entryFileNames: "[name].js", inlineDynamicImports: true },
  },
  {
    entry: { opfs: "./src/opfs/opfs.ts" },
    outDir: "./dist",
    format: ["esm"],
    dts: false,
    platform: "browser",
    outputOptions: { entryFileNames: "[name].js", inlineDynamicImports: true },
  },
  {
    entry: { "wasi-worker-browser": wasiWorkerSource },
    outDir: "./dist",
    format: ["esm"],
    dts: false,
    platform: "browser",
    outputOptions: { entryFileNames: "[name].mjs", inlineDynamicImports: true },
  },
  // 2. Publishable library ESM + .d.ts entrypoints for npm consumers.
  {
    entry: {
      mod: "./src/mod.ts",
      contract: "./src/contract/contract.ts",
      probe: "./src/bundle/probe.ts",
      opfs: "./src/opfs/opfs.ts",
      sources: "./src/opfs/sources.ts",
      resolve: "./src/resolve/mod.ts",
      page: "./src/page/client.ts",
      "agent-tests": "./src/agent/test_runner.ts",
      hmr: "./src/bundle/hmr.ts",
      assets: "./src/bundle/assets.ts",
    },
    outDir: "./dist/lib",
    format: ["esm"],
    dts: true,
    platform: "neutral",
    outputOptions: { entryFileNames: "[name].js" },
  },
]);
