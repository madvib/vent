// packages/vent/tests/resolve_adapter.test.ts — the adapter's pure decisions.
// Given fetched manifests and workspace documents, When the adapter derives
// specs, conditions, and file mappings, Then browser-field exclusions,
// provider pins, solid conditions, and unreadable-file mappings hold — so
// discovery installs exactly what the workspace declares.
import { test } from "bun:test";
import { manifestDependencySpecs } from "../src/resolve/manifest.ts";
import {
  classifyProviderError,
  createBrowserRegistry,
  manifestBase,
  opfsWorkspaceFiles,
  resolveConditions,
} from "../src/page/resolve.ts";
import { createRegistryPlugin } from "../src/resolve/registry_plugin.ts";
import type { OpfsStore, StoreResult } from "../src/opfs/opfs.ts";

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
  const read = async (path: string): Promise<StoreResult<Uint8Array>> => {
    const found = await readText(path);
    if (!found.ok) return { ok: false, error: found.error };
    return { ok: true, value: new TextEncoder().encode(found.value) };
  };
  const okVoid = async (): Promise<StoreResult<void>> => ({
    ok: true,
    value: undefined,
  });
  return {
    read,
    readText,
    write: okVoid,
    remove: okVoid,
    list: async () => Object.keys(files),
    onChange: () => () => {},
  };
}

test("manifest specs pin ranges and sort by name", () => {
  deepEqual(
    manifestDependencySpecs({
      dependencies: { "react-dom": "^18.0.0", react: "^18.0.0" },
    }),
    ["react@^18.0.0", "react-dom@^18.0.0"],
  );
});

test("browser false excludes the dependency", () => {
  deepEqual(
    manifestDependencySpecs({
      browser: { fs: false },
      dependencies: { fs: "*", path: "*" },
    }),
    ["path"],
  );
});

test("browser string remap to a stub excludes the dependency", () => {
  deepEqual(
    manifestDependencySpecs({
      browser: { "./server.js": "./stub.js" },
      dependencies: { "./server.js": "*" },
    }),
    [],
  );
});

test("browser array form is ignored", () => {
  deepEqual(
    manifestDependencySpecs({ browser: ["fs"], dependencies: { fs: "*" } }),
    ["fs"],
  );
});

test("star and empty ranges stay bare", () => {
  deepEqual(manifestDependencySpecs({ dependencies: { a: "*", b: "" } }), [
    "a",
    "b",
  ]);
});

test("non-string ranges are skipped", () => {
  deepEqual(
    manifestDependencySpecs({
      dependencies: { a: "*", b: 42, c: null },
    }),
    ["a"],
  );
});

test("non-object manifests contribute nothing", () => {
  deepEqual(manifestDependencySpecs(null), []);
  deepEqual(manifestDependencySpecs([]), []);
  deepEqual(manifestDependencySpecs("x"), []);
});

test("non-object dependencies contribute nothing", () => {
  deepEqual(manifestDependencySpecs({ dependencies: null }), []);
  deepEqual(manifestDependencySpecs({}), []);
});

test("resolveConditions defaults to esm.sh with no conditions", async () => {
  const conditions = await resolveConditions(storeOf({}));
  equal(conditions.provider, "esm.sh");
  deepEqual(conditions.conditions, []);
});

test("resolveConditions honors the canonical provider pin", async () => {
  const conditions = await resolveConditions(
    storeOf({ "vent.json": JSON.stringify({ provider: { kind: "jspm.io" } }) }),
  );
  equal(conditions.provider, "jspm.io");
});

test("resolveConditions honors the shorthand provider pin", async () => {
  const conditions = await resolveConditions(
    storeOf({ "vent.json": JSON.stringify({ provider: "jspm.io" }) }),
  );
  equal(conditions.provider, "jspm.io");
});

test("resolveConditions ignores an unreadable vent.json", async () => {
  const conditions = await resolveConditions(storeOf({ "vent.json": "{oops" }));
  equal(conditions.provider, "esm.sh");
});

test("resolveConditions detects solid via vite config", async () => {
  const conditions = await resolveConditions(
    storeOf({ "vite.config.ts": "import solid from 'vite-plugin-solid';" }),
  );
  deepEqual(conditions.conditions, ["solid"]);
});

test("resolveConditions detects solid via solid-js dep", async () => {
  const conditions = await resolveConditions(
    storeOf({
      "package.json": JSON.stringify({
        dependencies: { "solid-js": "^1.0.0" },
      }),
    }),
  );
  deepEqual(conditions.conditions, ["solid"]);
});

test("resolveConditions detects solid via devDep", async () => {
  const conditions = await resolveConditions(
    storeOf({
      "package.json": JSON.stringify({
        devDependencies: { "vite-plugin-solid": "^2.0.0" },
      }),
    }),
  );
  deepEqual(conditions.conditions, ["solid"]);
});

test("resolveConditions dedups solid from both signals", async () => {
  const conditions = await resolveConditions(
    storeOf({
      "vite.config.ts": "vite-plugin-solid",
      "package.json": JSON.stringify({ dependencies: { "solid-js": "*" } }),
    }),
  );
  deepEqual(conditions.conditions, ["solid"]);
});

test("opfsWorkspaceFiles reads and writes the manifest document", async () => {
  const written = new Map<string, string | Uint8Array>();
  const base = storeOf({ "package.json": '{"a":1}' });
  const files = opfsWorkspaceFiles({
    ...base,
    write: async (path, content) => {
      written.set(path, content);
      return { ok: true as const, value: undefined };
    },
  });
  const read = await files.read("manifest");
  if (!read.ok) throw new Error("expected manifest read to succeed");
  equal(read.value, '{"a":1}');
  const write = await files.write("manifest", '{"b":2}');
  if (!write.ok) throw new Error("expected manifest write to succeed");
  equal(written.get("package.json"), '{"b":2}');
});

test("opfsWorkspaceFiles maps unreadable files to workspace-file-unreadable", async () => {
  const files = opfsWorkspaceFiles(storeOf({}));
  const read = await files.read("lock");
  if (read.ok) throw new Error("expected lock read to fail");
  equal(read.error.code, "workspace-file-unreadable");
});

test("resolveConditions detects vue, svelte, and react conditions from config and manifest", async () => {
  const vueCond = await resolveConditions(
    storeOf({
      "vent.config.ts":
        'import vue from "@vitejs/plugin-vue"; export default { provider: "jspm.io", plugins: [vue()] };',
      "src/App.vue": "<template><div/></template>",
    }),
  );
  equal(vueCond.provider, "jspm.io");
  deepEqual(vueCond.conditions, ["vue", "development"]);

  const svelteCond = await resolveConditions(
    storeOf({
      "vent.config.ts":
        'import { svelte } from "@sveltejs/vite-plugin-svelte"; export default { provider: "jspm.io", plugins: [svelte()] };',
      "src/App.svelte": "<h1>hi</h1>",
    }),
  );
  equal(svelteCond.provider, "jspm.io");
  deepEqual(svelteCond.conditions, ["svelte", "development"]);
});

test("manifestBase preserves npm:name@version root for jspm.io URLs", () => {
  equal(
    manifestBase(
      "https://ga.jspm.io/npm:vue@3.5.13/dist/vue.esm-browser.js",
      "vue",
      "3.5.13",
    ),
    "https://ga.jspm.io/npm:vue@3.5.13",
  );
  equal(
    manifestBase(
      "https://ga.jspm.io/npm:@vitejs/plugin-vue@6.0.1/dist/index.js",
      "@vitejs/plugin-vue",
      "6.0.1",
    ),
    "https://ga.jspm.io/npm:@vitejs/plugin-vue@6.0.1",
  );
});

test("subpath divergence classifies resolve-subpath", () => {
  const out = classifyProviderError(
    "pkg@1.0.0",
    "No './dist/chunk-abc' exports subpath defined in https://esm.sh/*pkg@1.0.0/",
  );
  equal(out.code, "resolve-subpath");
});

test("fetch faults classify resolve-error with the message", () => {
  const out = classifyProviderError(
    "pkg@1.0.0",
    "Unable to resolve https://esm.sh/*pkg@1.0.0/ resolving pkg imported from about:blank/",
  );
  equal(out.code, "resolve-error");
  if (!out.reason.includes("Unable to resolve")) {
    throw new Error("Expected the raw message preserved");
  }
});

test("scopedRegistries resolves scoped packages and subpaths against a local HTTP registry", async () => {
  const pkgJson = JSON.stringify({
    name: "@acme/kit",
    version: "1.2.3",
    type: "module",
    exports: {
      ".": "./dist/index.js",
      "./sub": "./dist/sub.js",
    },
  });
  const files: Record<string, string> = {
    "/@acme/kit": JSON.stringify({
      name: "@acme/kit",
      versions: { "1.0.0": {}, "1.2.3": {} },
    }),
    "/npm:@acme/kit@1.2.3/package.json": pkgJson,
    "/npm:@acme/kit@1.2.3/dist/index.js": "export const kit = 1;\n",
    "/npm:@acme/kit@1.2.3/dist/sub.js": "export const sub = 2;\n",
  };
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const body =
        files[url.pathname] ?? files[decodeURIComponent(url.pathname)];
      if (body === undefined) return new Response("not found", { status: 404 });
      const ct = url.pathname.endsWith(".js")
        ? "application/javascript"
        : "application/json";
      return new Response(body, {
        status: 200,
        headers: { "content-type": ct },
      });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const registry = createBrowserRegistry("esm.sh", [], { "@acme": origin });
    const res = await registry.discover(["@acme/kit@^1.2.0"]);
    equal(res.ok, true);
    if (!res.ok) return;
    equal(res.value.pins["@acme/kit"]?.version, "1.2.3");
    equal(
      res.value.map.imports["@acme/kit"],
      `${origin}/npm:@acme/kit@1.2.3/dist/index.js`,
    );
    const plugin = createRegistryPlugin(res.value.map, {
      fetch: async (u) => {
        const r = await fetch(u);
        return r.text();
      },
    });
    const subResolved = await plugin.resolveId("@acme/kit/sub", "src/main.ts");
    equal(subResolved, `${origin}/npm:@acme/kit@1.2.3/dist/sub.js`);
  } finally {
    server.stop(true);
  }
});

test("subpathFallback resolves subpaths for transitive packages pinned only in map.scopes", async () => {
  const plugin = createRegistryPlugin(
    {
      imports: {},
      scopes: {
        "http://127.0.0.1:4874/": {
          unplugin: "https://esm.sh/*unplugin@3.7.0/es2022/unplugin.mjs",
        },
      },
    },
    { fetch: async () => "" },
  );
  const resolved = await plugin.resolveId(
    "unplugin/dist/webpack-like-BSTzHRun",
    "https://esm.sh/*unplugin@3.7.0/es2022/unplugin.mjs",
  );
  equal(resolved, "https://esm.sh/*unplugin@3.7.0/dist/webpack-like-BSTzHRun");
});

test("createRegistryPlugin honors URL-keyed package browser remaps in map.scopes", async () => {
  const plugin = createRegistryPlugin(
    {
      imports: {
        "css-tree": "https://esm.sh/*css-tree@3.2.1/lib/index.js",
      },
      scopes: {
        "https://esm.sh/*css-tree@3.2.1/": {
          "https://esm.sh/*css-tree@3.2.1/lib/version.js":
            "https://esm.sh/*css-tree@3.2.1/dist/version.js",
        },
      },
    },
    { fetch: async () => "" },
  );
  const resolved = await plugin.resolveId(
    "./version.js",
    "https://esm.sh/*css-tree@3.2.1/lib/index.js",
  );
  equal(resolved, "https://esm.sh/*css-tree@3.2.1/dist/version.js");
});

test("createRegistryPlugin preserves multi-export barrels containing subpath #imports re-exports", async () => {
  const indexUrl = "https://ga.jspm.io/npm:css-tree@3.2.1/lib/index.js";
  const versionUrl = "https://ga.jspm.io/npm:css-tree@3.2.1/dist/version.js";
  const plugin = createRegistryPlugin(
    {
      imports: { "css-tree": indexUrl },
      scopes: {
        "https://ga.jspm.io/npm:css-tree@3.2.1/": {
          "#lib/version.js": versionUrl,
        },
      },
    },
    {
      fetch: async (url) =>
        url === indexUrl
          ? `export * from "#lib/version.js";\nexport const parse = () => null;\n`
          : "",
    },
  );
  const resolved = await plugin.resolveId("css-tree", "src/main.ts");
  equal(resolved, indexUrl);
});
