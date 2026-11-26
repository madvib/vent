// packages/vent/tests/playground_corpus.test.ts — the 20-playground scoreboard.
//
// Given a real-world documentation playground template, When `workspaceNeedsBundler`
// decides the build path and `probeWorkspaceCompatibility` negotiates the boundary,
// Then the corpus pins the expected mode, tier, and seam kind per playground —
// compile-or-refuse decisions stay in bun, in milliseconds, without network or WASI.
import { test } from "bun:test";
import {
  workspaceNeedsBundler,
  type BundlerMode,
} from "../src/bundle/bundle.ts";
import { probeWorkspaceCompatibility } from "../src/bundle/probe.ts";

export interface PlaygroundTemplate {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly bundler: BundlerMode;
  readonly needsBundler: boolean;
  readonly status: "supported" | "seam" | "refused";
  readonly seamKind?: "vfs-sandbox" | "node-polyfill";
  readonly code?: "unsupported-node-builtin" | "unsupported-native-addon";
}

const REACT_FILTER = `import { useState, useTransition } from "react";
const ITEMS = ["apple", "apricot", "banana", "blueberry"];
export function mount(host) {
  host.innerHTML = "<input data-testid='filter'/><ul data-testid='list'></ul>";
  const input = host.querySelector("input");
  const list = host.querySelector("ul");
  const render = (q) => {
    list.innerHTML = "";
    for (const item of ITEMS.filter((i) => i.includes(q))) {
      const li = document.createElement("li");
      li.textContent = item;
      list.appendChild(li);
    }
  };
  render("");
  input.addEventListener("input", () => render(input.value));
}
`;

const REACT_REDUCER = `import { createContext, useContext, useReducer } from "react";
const Store = createContext(null);
const reduce = (state, action) => action.type === "inc" ? { count: state.count + 1 } : state;
export function mount(host) {
  host.innerHTML = "<button data-testid='inc'>inc</button><span data-testid='count'>0</span>";
}
`;

const SOLID_COUNTER = `import { createSignal } from "solid-js";
export function mount(host) {
  const [count, setCount] = createSignal(0);
  host.innerHTML = "<button data-testid='inc'>0</button>";
  host.querySelector("button").addEventListener("click", () => {
    setCount((c) => c + 1);
    host.querySelector("button").textContent = String(count());
  });
}
`;

const SVELTE_RUNES = `<script>
  let { count = 0 } = $props();
  let doubled = $derived(count * 2);
</script>
<button data-testid="double">{doubled}</button>
`;

const VUE_SETUP = `<script setup>
import { ref } from "vue";
const count = ref(0);
</script>
<template>
  <button data-testid="inc" @click="count++">{{ count }}</button>
</template>
`;

const VANILLA_ESM = `import { html } from "./lib.js";
const root = document.getElementById("app");
if (root !== null) root.innerHTML = html("vanilla-esm");
`;

const VANILLA_LIB = `export function html(text) {
  return "<span data-testid='vanilla'>" + text + "</span>";
}
`;

const WINTER_FETCH = `export async function handle(request) {
  const url = new URL(request.url);
  return new Response(JSON.stringify({ path: new URLPattern({ pathname: "/:id" }).test(url) }));
}
const root = document.getElementById("app");
if (root !== null) root.textContent = "winter-fetch";
`;

const WINTER_CRYPTO = `const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("hello"));
const root = document.getElementById("app");
if (root !== null) root.textContent = String(new Uint8Array(digest).length);
`;

const WINTER_STREAMS = `const stream = new ReadableStream({
  start(controller) {
    controller.enqueue("a");
    controller.close();
  },
}).pipeThrough(new TransformStream());
const reader = stream.getReader();
const first = await reader.read();
const root = document.getElementById("app");
if (root !== null) root.textContent = first.done === false ? String(first.value) : "empty";
`;

const VALIBOT_SCHEMA = `import * as v from "valibot";
const schema = v.object({ name: v.string() });
const parsed = v.parse(schema, { name: "ada" });
const root = document.getElementById("app");
if (root !== null) root.textContent = parsed.name;
`;

const ZOD_SCHEMA = `import { z } from "zod";
const schema = z.object({ age: z.number() });
const parsed = schema.parse({ age: 36 });
const root = document.getElementById("app");
if (root !== null) root.textContent = String(parsed.age);
`;

const FS_SYNC_READER = `import fs from "node:fs";
const raw = fs.readFileSync("data/config.json", "utf8");
const config = JSON.parse(raw);
const root = document.getElementById("app");
if (root !== null) root.textContent = fs.existsSync("data/config.json") ? config.theme : "missing";
`;

const FS_ASYNC_WRITER = `import { writeFile, readFile, stat } from "node:fs/promises";
await writeFile("notes.txt", "hello");
const text = await readFile("notes.txt", "utf8");
const info = await stat("notes.txt");
const root = document.getElementById("app");
if (root !== null) root.textContent = info.isFile() ? String(text) : "missing";
`;

const FS_TREE = `import fs from "node:fs";
const entries = fs.readdirSync("/", { withFileTypes: true });
const names = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
const root = document.getElementById("app");
if (root !== null) root.textContent = names.join(",");
`;

const NODE_PIPELINE = `import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { Buffer } from "node:buffer";
const events = new EventEmitter();
events.on("tick", (n) => {
  const root = document.getElementById("app");
  if (root !== null) root.textContent = join("a", "b") + ":" + String(Buffer.from("x").length) + ":" + String(n);
});
events.emit("tick", String(pathToFileURL("/a").pathname === "/a"));
`;

const CSS_APP = `import "./styles.css";
const root = document.getElementById("app");
if (root !== null) root.innerHTML = "<span class='hero'>styled</span>";
`;

const CSS_TEXT = `.hero { color: hotpink; }
body { margin: 0; }
`;

const SVG_APP = `import logo from "./logo.svg";
const root = document.getElementById("app");
if (root !== null) root.innerHTML = "<img data-testid='logo' src='" + logo + "'/>";
`;

const SVG_TEXT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>
`;

const WORKER_APP = `const worker = new Worker("/dist/worker.js", { type: "module" });
worker.postMessage(21);
worker.onmessage = (event) => {
  const root = document.getElementById("app");
  if (root !== null) root.textContent = String(event.data);
};
`;

const WORKER_SRC = `self.onmessage = (event) => {
  self.postMessage(event.data * 2);
};
`;

const FS_ESCAPE = `import fs from "node:fs";
let blocked = 0;
for (const probe of ["../etc/passwd", "appdata/key"]) {
  try {
    fs.readFileSync(probe);
  } catch {
    blocked += 1;
  }
}
const root = document.getElementById("app");
if (root !== null) root.textContent = blocked === 2 ? "sandboxed" : "leaked";
`;

const EXECA_APP = `import { execa } from "node:child_process";
const out = await execa("echo", ["hi"]);
const root = document.getElementById("app");
if (root !== null) root.textContent = out.stdout;
`;

const SHARP_APP = `import sharp from "sharp";
const thumb = await sharp("in.jpg").resize(8, 8).toBuffer();
const root = document.getElementById("app");
if (root !== null) root.textContent = String(thumb.length);
`;

function pkg(deps: Readonly<Record<string, string>>): string {
  return JSON.stringify({ dependencies: deps });
}

export const PLAYGROUND_CORPUS: ReadonlyArray<PlaygroundTemplate> = [
  {
    name: "react-19-filter",
    files: {
      "package.json": pkg({ react: "19.0.0", "react-dom": "19.0.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.tsx": REACT_FILTER,
      "vite.config.ts":
        'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "react-19-context-reducer",
    files: {
      "package.json": pkg({ react: "19.0.0", "react-dom": "19.0.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.tsx": REACT_REDUCER,
      "vite.config.ts":
        'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "solid-19-counter",
    files: {
      "package.json": pkg({ "solid-js": "1.9.5" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.tsx": SOLID_COUNTER,
      "vite.config.ts":
        'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "svelte-5-runes",
    files: {
      "package.json": pkg({ svelte: "5.0.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/App.svelte": SVELTE_RUNES,
      "src/main.ts": 'import App from "./App.svelte";\nconsole.log(App);\n',
      "vite.config.ts":
        'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "vue-3-setup",
    files: {
      "package.json": pkg({ vue: "3.4.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/App.vue": VUE_SETUP,
      "src/main.ts": 'import App from "./App.vue";\nconsole.log(App);\n',
      "vite.config.ts":
        'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "vanilla-esm-zero-bundler",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": VANILLA_ESM,
      "src/lib.js": VANILLA_LIB,
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "winter-fetch-urlpattern",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": WINTER_FETCH,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "supported",
  },
  {
    name: "winter-webcrypto",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": WINTER_CRYPTO,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "supported",
  },
  {
    name: "winter-streams",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": WINTER_STREAMS,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "supported",
  },
  {
    name: "typescript-valibot",
    files: {
      "package.json": pkg({ valibot: "1.0.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.ts": VALIBOT_SCHEMA,
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "typescript-zod",
    files: {
      "package.json": pkg({ zod: "3.24.2" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.ts": ZOD_SCHEMA,
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "node-fs-sync-reader",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": FS_SYNC_READER,
      "data/config.json": JSON.stringify({ theme: "dark" }),
    },
    bundler: "lazy",
    needsBundler: false,
    status: "seam",
    seamKind: "vfs-sandbox",
  },
  {
    name: "node-fs-promises-writer",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": FS_ASYNC_WRITER,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "seam",
    seamKind: "vfs-sandbox",
  },
  {
    name: "node-fs-tree-explorer",
    files: {
      "package.json": pkg({ glob: "11.0.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": FS_TREE,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "seam",
    seamKind: "vfs-sandbox",
  },
  {
    name: "node-builtin-pipeline",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": NODE_PIPELINE,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "seam",
    seamKind: "node-polyfill",
  },
  {
    name: "css-and-svg-assets",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": CSS_APP + "\n" + SVG_APP,
      "src/styles.css": CSS_TEXT,
      "src/logo.svg": SVG_TEXT,
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "web-worker-entry",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": WORKER_APP,
      "src/worker.ts": WORKER_SRC,
      "vent.json": JSON.stringify({ entries: { worker: "src/worker.ts" } }),
    },
    bundler: "lazy",
    needsBundler: true,
    status: "supported",
  },
  {
    name: "node-fs-sandbox-boundary",
    files: {
      "package.json": pkg({}),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": FS_ESCAPE,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "seam",
    seamKind: "vfs-sandbox",
  },
  {
    name: "refused-child-process",
    files: {
      "package.json": pkg({ execa: "9.5.2" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": EXECA_APP,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "refused",
    code: "unsupported-node-builtin",
  },
  {
    name: "refused-native-addon",
    files: {
      "package.json": pkg({ sharp: "0.34.0" }),
      "index.html":
        "<!doctype html><html><body><div id='app'></div></body></html>",
      "src/main.js": SHARP_APP,
    },
    bundler: "lazy",
    needsBundler: false,
    status: "refused",
    code: "unsupported-native-addon",
  },
];

for (const playground of PLAYGROUND_CORPUS) {
  test(`corpus [${playground.name}] needs-bundler=${playground.needsBundler} status=${playground.status}`, () => {
    const start = Date.now();
    const needs = workspaceNeedsBundler(playground.files, playground.bundler);
    if (needs !== playground.needsBundler) {
      throw new Error(
        `Expected needsBundler=${playground.needsBundler}, got ${needs}`,
      );
    }
    const probe = probeWorkspaceCompatibility(playground.files);
    if (probe.status !== playground.status) {
      throw new Error(
        `Expected status=${playground.status}, got ${probe.status} (${probe.diagnostics.map((d) => d.code).join(",")})`,
      );
    }
    if (playground.status === "seam") {
      const kinds = probe.seams.map((seam) => seam.kind);
      if (
        playground.seamKind !== undefined &&
        !kinds.includes(playground.seamKind)
      ) {
        throw new Error(
          `Expected seam ${playground.seamKind}, got ${kinds.join(",")}`,
        );
      }
    }
    if (playground.status === "refused") {
      const codes = probe.diagnostics.map((d) => d.code);
      if (playground.code !== undefined && !codes.includes(playground.code)) {
        throw new Error(
          `Expected code ${playground.code}, got ${codes.join(",")}`,
        );
      }
      const elapsed = Date.now() - start;
      if (elapsed > 50) {
        throw new Error(`Pre-flight probe took ${elapsed}ms, budget is 50ms`);
      }
    }
  });
}
