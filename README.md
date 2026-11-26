# Vent (`@jibe.run/vent`)

**Vite + pnpm in a browser tab.** Store workspace files in OPFS, resolve npm dependencies into a deterministic lockfile (`vent.lock.json`), evaluate `vite.config.ts` / `vent.config.ts` plugins in-browser, bundle with `@rolldown/browser` (WASI) or single-threaded Sucrase, and serve live modules + HMR from a Service Worker — **zero server, zero containers, works offline.**

> Built by the team behind **[jibe.run](https://jibe.run)** (local-first personal apps) · **[Live Playground](https://developers.jibe.run/studio)**

---

## Quickstart

```bash
npm install @jibe.run/vent
```

### 1. Bundle a multi-file TypeScript workspace in-browser (no server)

```ts
import { bundleWorkspace } from "@jibe.run/vent";

const out = await bundleWorkspace({
  entries: { app: "src/main.ts" },
  files: {
    "package.json": JSON.stringify({ dependencies: {} }),
    "src/math.ts": `export const add = (a: number, b: number) => a + b;`,
    "src/main.ts": `import { add } from "./math.ts"; console.log(add(2, 3));`,
  },
  map: { imports: {} },
  fetch: (url) => fetch(url).then((r) => r.text()),
  env: { mode: "development", values: {} },
});

console.log(out.artifacts["dist/app.js"]);
```

### 2. Run a full OPFS + Service Worker dev server in a browser tab

Serve the pre-built runtime assets from `@jibe.run/vent/dist/*` at `/vent/*` (with `Service-Worker-Allowed: /` on `/vent/sw.js`), then boot the client:

```ts
import { ventClient } from "@jibe.run/vent/page";

const client = ventClient({ storage: "opfs", mode: "development" });
await client.ready;

await client.workspaceWrite({
  path: "src/main.ts",
  text: `document.getElementById("app")!.textContent = "Hello from Vent!";`,
});
```

---

## Why Vent? (vs. WebContainers & Sandpack)

| | Vent (`@jibe.run/vent`) | StackBlitz WebContainers | CodeSandbox Sandpack |
|---|---|---|---|
| **License** | **MIT (100% open source)** | Proprietary WASM kernel | Open source client + hosted bundler |
| **Runtime** | Native Web Platform (OPFS + Service Worker + ESM) | WASM POSIX/Node kernel emulation | Custom in-memory JS transpiler |
| **Cold boot & memory** | **Sub-second**, no OS/Node boot overhead | Multi-second kernel + Node boot, high RAM | Fast, but hits external bundler CDN |
| **Bundler & plugins** | **`@rolldown/browser` (Rust/WASI)** + Vite `resolveId`/`load`/`transform` hooks + Sucrase `lite` engine | Native Vite/Node inside WASM | Legacy Parcel-style transpiler (no Vite plugins) |
| **Filesystem** | **Persistent OPFS** (multi-workspace, binary blobs, offline) | Virtual POSIX FS in RAM | In-memory file map |
| **COOP/COEP required?** | **Optional** (`auto` uses Rolldown when isolated, `lite` when embedded cross-origin) | Required (`SharedArrayBuffer`) | No |
| **Offline & self-hosted?** | **100% your origin**, works offline after first resolve | Partial (proxy/boot deps) | Hosted bundler CDN by default |
| **Agent & test tooling** | **Typed oRPC contract, `vitest`/`bun:test` runner, pluggable analyzers, structured refusals** | Shell-first | None built in |

**Why not WebContainers?** WebContainers is great if you need Next.js SSR, Express, or a POSIX shell. If you are building an interactive docs playground, browser IDE, or AI app builder for client-side web apps, booting a simulated Linux kernel and Node.js just to bundle TypeScript and serve ESM is heavy, requires `COOP`/`COEP` headers (which break OAuth popups and third-party embeds), and locks you into a proprietary commercial runtime.

**Why not Sandpack?** Sandpack relies on a hosted bundler CDN, keeps files in memory, and uses a custom transpiler without real Vite plugin hooks or a test runner. Vent runs real Rolldown (Rust/WASM) and `@jspm/generator` (full `package.json` `exports` + deterministic `vent.lock.json`) on top of OPFS and your own Service Worker — completely offline-capable and self-hosted, with a typed oRPC contract and built-in test runner for AI agents and tooling.

---

## 1. Package Compatibility Boundary (`supported` / `seam` / `refused`)

Every npm dependency spec in `vent` falls into one of three deterministic compatibility classes. Humans and agents can query this boundary at any time without modifying the workspace via `resolveProbe` (`vent_resolve_probe`) or read the full runtime guide via `capabilitiesGet` (`vent_capabilities`).

### Class A — `supported` (Runs Out-of-the-Box)

Packages that bundle and execute with zero Node or CommonJS translation seams:

- Pure ESM packages (`"type": "module"`, `"module"`, or `"exports"` with `"import"`/`"default"` conditions) using standard ECMAScript and Web Platform APIs (`fetch`, `URL`, `crypto.subtle`, `TextEncoder`, `ReadableStream`, Web Workers, Canvas, WebAudio, WebGL).
- UI frameworks whose official Vite plugins run in `vent`: Solid (`solid-js` + `vite-plugin-solid`), React (`react`, `react-dom`), Vue (`vue` + `@vitejs/plugin-vue`), and Svelte (`svelte` + `@sveltejs/vite-plugin-svelte`).
- Examples: `valibot`, `zod`, `nanoid`, `solid-js`, `react`, `vue`, `svelte`, `three`, `d3-array`, `marked`, `immer`, `zustand`.

### Class B — `seam` (Supported Through a Translation Seam — Verify with a Workspace Test)

Packages that resolve and bundle in `vent` by crossing a translation or polyfill seam. Because static bundling cannot prove every runtime codepath inside a translated package, agents should follow `resolveAdd` (`vent_resolve_add`) with an in-browser test via `vent_test_run` whenever `compatibility.status === "seam"`:

- **`vfs-sandbox` (Workspace-Sandboxed VFS)**: `node:fs` and `node:fs/promises` (plus bare `fs`, `fs/promises` and esm.sh `/node/fs.mjs` spellings) backed by the workspace file map, confined to `/`; `..` climbs above root, `appdata/`, and host OS roots throw sandboxed `EACCES`.
- **`node-polyfill` (Tier-2 Shimmed Node Builtins)**: Pure data-structure and path helpers mapped to `https://esm.sh/node/<name>.mjs`:
  - Prefixed: `node:path`, `node:url`, `node:events`, `node:buffer`, `node:util`, `node:assert`, `node:module`, `node:querystring`
  - Bare: `path`, `url`, `events`, `buffer`, `util`, `assert`, `querystring`
- **`node-polyfill` (Local `process` Shim)**: `node:process` and bare `process` served from a local inert shim (env/versions/argv/nextTick, stdio with inert fds) instead of esm.sh's build, which imports `node:tty` and would refuse every package that sniffs `process.env`.

### Class C — `refused` (Deterministic Build Refusal with Remediation)

Packages that require OS processes, raw POSIX filesystems, raw TCP/TLS sockets, or native C++/N-API/Rust binaries cannot run in a browser tab. `vent` refuses them at build/probe time with a structured `DiagnosticCode` and actionable `remediation`:

- **`unsupported-node-builtin` (Tier-3 Host-Bound Node Builtins)**:
  - Filesystem & processes: `node:child_process`, `node:os`, `node:worker_threads`, `node:cluster`, `node:v8`, `node:vm`
  - Networking & streams: `node:net`, `node:tls`, `node:http`, `node:https`, `node:http2`, `node:dgram`, `node:zlib`, `node:stream`
  - Runtime & terminal: `node:crypto`, `node:timers`, `node:perf_hooks`, `node:readline`, `node:repl`, `node:tty`
  - Bare equivalents (`net`, `http`, `crypto`, `child_process`, etc.) are refused identically.
- **`unsupported-native-addon` (Native C++/Rust/N-API Packages & `.node` Binaries)**:
  - Known native-only packages: `sharp`, `better-sqlite3`, `bcrypt`, `@parcel/watcher`, `lightningcss`, `fsevents`, `electron`, plus any `*.node` binary import.
  - Remediation: use WebAssembly or Web Platform equivalents (`@jsquash/*`, `sql.js`, `crypto.subtle`).
- **`unsupported-server-plugin`**: Vite plugins that _only_ implement dev-server hooks (`configureServer`, `configurePreviewServer`, `transformIndexHtml`) and have no build/config hooks.
- **`unsupported-server-only`**: SvelteKit server routes/modules (`+server`, `+page.server`, `$app/*`) and Deno `npm:` aliases — vent is client-only browser ESM.
- **`resolve-error`**: Unresolvable package specs or packages that publish raw `.ts` source without compiled `.js` entries.
- **`resolve-subpath`**: The pinned build references an `exports` subpath its manifest does not define — the provider's trace diverged (retried once on the other provider before refusing).
- **`unsupported-range`**: Manifest ranges vent cannot install (`workspace:`, `catalog:`, `link:`, `file:`, `portal:`, `npm:`) — replace with a registry version range.
- **`resolve-warning`**: Unresolvable specs nothing in the workspace imports (devDeps, type packages, tooling) — recorded, never a refusal.

### Diagnostic Codes

All build, resolution, environment, analyzer, and plugin diagnostics use the closed `DiagnosticCode` union:

- `unsupported-node-builtin`
- `unsupported-native-addon`
- `unsupported-server-plugin`
- `unsupported-server-only`
- `secret-env`
- `uninlined-env`
- `resolve-error`
- `resolve-subpath`
- `unsupported-range`
- `resolve-warning`
- `missing-entry`
- `missing-compiler`
- `bundle-error`
- `plugin-warning`
- `type-error`

---

## 2. How the Dev Server Works

`vent` splits the dev server across two browser realms sharing OPFS:

1. **Document Realm (`/vent/vent.js`)**: Opens `OpfsStore`, seeds workspace files from `__ventSnapshotUrl` or `WorkspaceSource` when empty, synchronizes `package.json` against `vent.lock.json`, evaluates `vent.config.ts` / `vite.config.ts`, runs `@rolldown/browser` (or the single-threaded Sucrase `lite` engine), writes `vent/dist/*.js` and `vent/dist/diagnostics.json` to OPFS, and broadcasts HMR updates.
2. **Service Worker Realm (`/vent/sw.js`)**: Intercepts same-origin HTTP requests, serves `/vent/*` runtime assets from `CacheStorage` (`vent-runtime-v1`), serves `/dist/<name>.js` from OPFS `vent/dist/<name>.js`, and attaches Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: cross-origin`).

### Entry Discovery Order

Like Vite, `vent` discovers module entry scripts from `<script type="module" src="...">` across workspace `.html` files, falling back to conventional paths when `.html` files have no module script tag:

1. `<script type="module" src="...">` in `.html` files
2. `src/main.tsx`, `src/main.ts`, `src/main.js`, `src/main.mjs`
3. `src/index.tsx`, `src/index.ts`, `src/index.js`, `src/index.mjs`
4. `src/App.tsx`, `src/App.ts`

If none of these files exist, `vent` emits `missing-entry`.

### Multi-Entry Builds & Web Workers

Additional entries declared in `vent.json` under `"entries"` (for example, `{ "entries": { "worker": "src/worker.ts" } }`) are bundled alongside `app` into `vent/dist/<name>.js` and served at `/dist/<name>.js`. Browser code can spawn module workers directly:

```ts
const worker = new Worker("/dist/worker.js", { type: "module" });
```

### CSS, Assets & `import.meta.env`

- **CSS**: `.css` imports compile to a virtual module that scopes selectors to `#app` when a host shell (`[data-vent-host]`) is mounted and injects `<style data-vent-css="<path>">` into `document.head`.
- **Raw & Data-URL Assets**: `?raw` exports UTF-8 text; `?url` and binary extensions (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.ico`, `.woff`, `.woff2`, `.ttf`, `.otf`, `.wasm`, `.mp4`, `.webm`, `.mp3`, `.wav`) export `data:<mime>;base64,...` URLs.
- **Environment Variables**: `import.meta.env.MODE`, `DEV`, `PROD`, `VITE_*`, and keys listed in `expose` are inlined at build time. Keys listed in `secrets` are refused with `secret-env`; other unexposed keys emit `uninlined-env`.

### HMR & Runtime Error Reporting

Every OPFS write (`workspaceWrite`, `workspaceRemove`, `workspaceRename`, `resolveAdd`, `resolveRemove`) triggers a serialized rebuild and posts `{ type: "vent-hmr-update" }` on `BroadcastChannel("vent-hmr")`. Uncaught runtime errors report to `diagIngress` and clear on the next clean build.

---

## 3. Plugins (`vent.config.ts` / `vite.config.ts`)

`vent` evaluates `vent.config.ts` and `vite.config.ts` in-browser before bundling the workspace.

- **Virtual `"vite"` module exports:** `defineConfig`, `version`, `createFilter`, `mergeConfig`.
- **Honored hooks:** `config`, `configResolved`, `resolveId`, `load`, `transform`, `handleHotUpdate`.
- **Config-context shims:** sandboxed `node:fs`, `node:fs/promises`, `node:module` (`createRequire`), and `node:process`.
- **Refused dev-server hooks:** `configureServer`, `configurePreviewServer`, `transformIndexHtml` (skipped with `unsupported-server-plugin`).

---

## 4. Development & Tests

```bash
bun install
bun test        # 250+ unit tests (resolver, OPFS, bundler, HMR, Node VFS, contract)
bun run build   # builds dist/ browser assets + dist/lib/ ESM & .d.ts
```

## License

MIT — built for [jibe.run](https://jibe.run).
