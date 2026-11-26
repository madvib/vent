import {
  NATIVE_ONLY_KEYS,
  POLYFILLABLE_KEYS,
  REFUSED_BUILTIN_KEYS,
  type PackageCompatStatus,
} from "./compatibility.ts";
import type { SupportRow } from "./support_matrix.ts";
import { SUPPORT_MATRIX } from "./support_matrix_rows.ts";

export interface PackageClassRule {
  readonly status: PackageCompatStatus;
  readonly summary: string;
  readonly criteria: ReadonlyArray<string>;
  readonly examples: ReadonlyArray<string>;
  readonly agentAdvice: string;
}

export interface VentRuntimeGuide {
  readonly packageClasses: ReadonlyArray<PackageClassRule>;
  readonly shimmedBuiltins: ReadonlyArray<string>;
  readonly refusedBuiltins: ReadonlyArray<string>;
  readonly refusedNativeAddons: ReadonlyArray<string>;
  readonly devServer: {
    readonly entryOrder: ReadonlyArray<string>;
    readonly mountModes: ReadonlyArray<string>;
    readonly assetImports: ReadonlyArray<string>;
    readonly workerEntries: string;
    readonly hmrAndErrors: string;
  };
  readonly pluginContract: {
    readonly configFiles: ReadonlyArray<string>;
    readonly virtualViteExports: ReadonlyArray<string>;
    readonly honoredHooks: ReadonlyArray<string>;
    readonly configContextShims: ReadonlyArray<string>;
    readonly refusedHooks: ReadonlyArray<string>;
  };
  readonly matrix: ReadonlyArray<SupportRow>;
}

export const VENT_RUNTIME_GUIDE: VentRuntimeGuide = {
  packageClasses: [
    {
      status: "supported",
      summary:
        "Pure ESM and browser/universal packages run directly with zero translation seams.",
      criteria: [
        "Publishes standard ES modules (`module` or `exports.import`) with no Node builtin imports",
        "Uses only ECMAScript and Web Platform APIs (`fetch`, `URL`, `crypto.subtle`, `TextEncoder`, DOM)",
        "Framework packages supported via their official Vite compiler plugins (`solid-js`, `react`, `vue`, `svelte`)",
      ],
      examples: [
        "valibot@1.0.0",
        "zod@3.24.2",
        "nanoid@5.1.5",
        "solid-js@1.9.5",
        "three@0.173.0",
      ],
      agentAdvice:
        "Safe to install via `vent_resolve_add` and import immediately.",
    },
    {
      status: "seam",
      summary:
        "Packages that cross a browser translation seam (workspace-sandboxed VFS, Tier-2 Node polyfill, conditional `browser` export, CommonJS wrapper, or mixed Vite plugin) and should be verified with an in-browser test.",
      criteria: [
        "Imports the workspace-sandboxed VFS (`node:fs`, `node:fs/promises`) confined to `/` with `EACCES` on escapes",
        "Imports Tier-2 shimmed Node builtins (`node:path`, `node:url`, `node:events`, `node:buffer`, `node:util`, `node:assert`, `node:module`, `node:querystring`)",
        "Relies on conditional `browser` exports or `package.json` `browser` field remapping",
        "Ships CommonJS (`module.exports` / `exports.*`) wrapped to ESM by the registry provider",
        "Vite plugin that combines build hooks (`resolveId`/`load`/`transform`) with ignored dev-server hooks (`configureServer`)",
      ],
      examples: [
        "glob@11.0.0",
        "lodash@4.17.21",
        "postcss@8.4.49",
        "semver@7.7.1",
        "uuid@11.1.0",
      ],
      agentAdvice:
        "Probe with `vent_resolve_probe` or inspect `compatibility.seams` from `vent_resolve_add`, then write a workspace test and run `vent_test_run` to confirm the exercised API surface in Chromium.",
    },
    {
      status: "refused",
      summary:
        "Host-bound Node builtins, native C++/N-API/Rust addons, server-only Vite plugins, and uncompiled TypeScript packages are deterministically refused with a DiagnosticCode and remediation.",
      criteria: [
        "Imports Tier-3 host-bound Node builtins (`node:net`, `node:child_process`, `node:http`, `node:crypto`, etc.)",
        "Requires native addons or pre-gyp binaries (`sharp`, `better-sqlite3`, `bcrypt`, `@parcel/watcher`, `lightningcss`, `fsevents`, `electron`, `*.node`)",
        "Vite plugin with only server hooks (`configureServer`, `handleHotUpdate`, `transformIndexHtml`, `configurePreviewServer`)",
        "Publishes raw `.ts` source with no compiled JS entry or cannot be resolved on the registry",
      ],
      examples: [
        "sharp@0.34.0",
        "better-sqlite3@11.8.1",
        "pg@8.13.1",
        "chokidar@4.0.3",
        "execa@9.5.2",
      ],
      agentAdvice:
        "Do not install. Follow the diagnostic `remediation` (use Web Platform APIs like `fetch`, `WebSocket`, `crypto.subtle`, OPFS `workspaceRead`/`workspaceWrite`, or WASM packages like `@jsquash/*` and `sql.js`).",
    },
  ],
  shimmedBuiltins: POLYFILLABLE_KEYS,
  refusedBuiltins: REFUSED_BUILTIN_KEYS,
  refusedNativeAddons: NATIVE_ONLY_KEYS,
  devServer: {
    entryOrder: [
      "src/main.tsx",
      "src/main.ts",
      "src/index.tsx",
      "src/index.ts",
      "src/App.tsx",
      "src/App.ts",
    ],
    mountModes: [
      "In-place `#app` mount when `#app` exists on the page (calls exported `mount(container)` or `default(container)` and invokes returned cleanup on rebuild)",
      'HTML shell mode when `index.html` is present in OPFS (Service Worker injects `<script type="module" src="/dist/app.js">` before `</body>`)',
    ],
    assetImports: [
      "`.css` imports compile to scoped `<style data-vent-css>` DOM injection",
      "`?raw` returns UTF-8 file text as the default string export",
      "`?url` and binary assets (`.png`, `.jpg`, `.svg`, `.woff2`, `.wasm`, etc.) export `data:<mime>;base64,...` URLs",
      "`import.meta.env` inlines `MODE`, `DEV`, `PROD`, `VITE_*`, and `expose`-allowlisted keys while refusing `secrets` with `secret-env`",
    ],
    workerEntries:
      "Additional entries declared in `vent.json` under `entries` (e.g. `{\"worker\": \"src/worker.ts\"}`) build to `vent/dist/<name>.js` and serve at `/dist/<name>.js` for `new Worker('/dist/worker.js', { type: 'module' })`.",
    hmrAndErrors:
      "Every OPFS write triggers a serialized rebuild and broadcasts `vent-hmr-update` on `BroadcastChannel('vent-hmr')` for full-reload/remount. Uncaught errors render `#vent-error-overlay` and forward to `diagIngress`; the next clean mount clears the overlay.",
  },
  pluginContract: {
    configFiles: [
      "vent.config.ts",
      "vent.config.js",
      "vite.config.ts",
      "vite.config.js",
    ],
    virtualViteExports: [
      "defineConfig",
      "version",
      "createFilter",
      "mergeConfig",
      "normalizePath",
      "isCSSRequest",
      "loadEnv",
      "defaultClientMainFields",
      "defaultServerMainFields",
      "defaultClientConditions",
      "defaultServerConditions",
    ],
    honoredHooks: [
      "config",
      "configResolved",
      "resolveId",
      "load",
      "transform",
      "handleHotUpdate",
    ],
    configContextShims: [
      "node:fs + node:fs/promises (workspace-sandboxed VFS confined to `/`; `/@solid-refresh` reads empty for compiler config lookup)",
      "node:module (`createRequire` stub)",
      "node:process (`env.NODE_ENV`, `cwd()`, `versions.node`)",
      "node:path (posix string ops)",
      "node:url (platform URL + fileURLToPath/pathToFileURL)",
      "node:util (inspect/format/deprecate)",
      "node:crypto (sync sha256 hash/createHash)",
      "node:perf_hooks (platform performance)",
      "node:tty (isatty false)",
    ],
    refusedHooks: [
      "configureServer",
      "configurePreviewServer",
      "transformIndexHtml",
    ],
  },
  matrix: SUPPORT_MATRIX,
};
