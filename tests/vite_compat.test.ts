// packages/vent/tests/vite_compat.test.ts — Vite plugin runner tests.
// Given raw plugin values, When prepared, Then nested arrays flatten, pre/post
// order, config hooks contribute conditions, server-only plugins refuse.
import { test } from "bun:test";
import { prepareVitePlugins } from "../src/bundle/vite_compat.ts";
import type { Diagnostic } from "../src/bundle/compatibility.ts";

function fieldOf(value: unknown, key: string | symbol): unknown {
  if (typeof value !== "object" && typeof value !== "function")
    return undefined;
  if (value === null) return undefined;
  let current: unknown = value;
  while (
    typeof current === "function" ||
    (typeof current === "object" && current !== null)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (typeof descriptor.get === "function")
        return descriptor.get.call(value);
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}
interface VitePluginHost {
  readonly environment?: {
    readonly config?: { readonly consumer?: unknown };
  };
}

function isVitePluginHost(value: unknown): value is VitePluginHost {
  return typeof value === "object" && value !== null;
}

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function names(
  plugins: ReadonlyArray<{ readonly name?: string }>,
): ReadonlyArray<string | undefined> {
  return plugins.map((plugin) => plugin.name);
}

test("nested plugin arrays flatten in enforce order", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const main = {
    name: "main",
    transform: (code: string): string => code,
  };
  const pre = {
    name: "pre",
    enforce: "pre",
    transform: (code: string): string => code,
  };
  const post = {
    name: "post",
    enforce: "post",
    transform: (code: string): string => code,
  };
  const { plugins } = await prepareVitePlugins(
    [[main], pre, post],
    "development",
    diagnostics,
  );
  const ordered = names(plugins);
  equal(ordered.length, 3);
  equal(ordered[0], "pre");
  equal(ordered[1], "main");
  equal(ordered[2], "post");
  equal(diagnostics.length, 0);
});

test("config hooks contribute resolve conditions", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const solidLike = {
    name: "solid-like",
    transform: (code: string): string => code,
    config: (): unknown => ({ resolve: { conditions: ["solid"] } }),
  };
  const { conditions } = await prepareVitePlugins(
    [solidLike],
    "development",
    diagnostics,
  );
  if (!conditions.includes("solid")) {
    throw new Error("Expected the solid condition contributed");
  }
});

test("configResolved initializes before rolldown runs", async () => {
  const diagnostics: Array<Diagnostic> = [];
  let initialized = false;
  const plugin = {
    name: "init-me",
    transform: (code: string): string => code,
    configResolved: (): void => {
      initialized = true;
    },
  };
  await prepareVitePlugins([plugin], "production", diagnostics);
  equal(initialized, true);
});

test("server-only plugins skip with a diagnostic", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const serverOnly = {
    name: "server-only",
    configureServer: (): void => undefined,
  };
  const { plugins } = await prepareVitePlugins(
    [serverOnly],
    "development",
    diagnostics,
  );
  equal(plugins.length, 0);
  equal(diagnostics.length, 1);
  equal(diagnostics[0]?.code, "unsupported-server-plugin");
});

test("non-plugin values are ignored", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const { plugins, conditions } = await prepareVitePlugins(
    [null, undefined, 42, "nope"],
    "development",
    diagnostics,
  );
  equal(plugins.length, 0);
  equal(conditions.length, 0);
  equal(diagnostics.length, 0);
});

test("configResolved receives root, mode, and command", async () => {
  const diagnostics: Array<Diagnostic> = [];
  let seen: unknown;
  const plugin = {
    name: "observer",
    transform: (code: string): string => code,
    configResolved: (config: unknown): void => {
      seen = config;
    },
  };
  await prepareVitePlugins([plugin], "production", diagnostics);
  if (typeof seen !== "object" || seen === null) {
    throw new Error("expected a resolved config");
  }
  const seenRecord: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(seen)) seenRecord[key] = entry;
  equal(seenRecord["root"], "/");
  equal(seenRecord["mode"], "production");
  equal(seenRecord["command"], "build");
  equal(seenRecord["isProduction"], true);
  const buildValue: unknown = seenRecord["build"];
  if (typeof buildValue !== "object" || buildValue === null) {
    throw new Error("expected a build config");
  }
  const buildRecord: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(buildValue))
    buildRecord[key] = entry;
  equal(buildRecord["ssr"], false);
  equal(Array.isArray(seenRecord["plugins"]), true);
  equal(typeof seenRecord["optimizeDeps"], "object");
});

test("config hook alias and conditions merge into the rolling config", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = {
    name: "aliaser",
    config: (): unknown => ({
      resolve: { alias: { "@": "/src" }, conditions: ["custom"] },
    }),
  };
  const { conditions, plugins } = await prepareVitePlugins(
    [plugin],
    "development",
    diagnostics,
  );
  equal(conditions.includes("custom"), true);
  equal(plugins.length, 1);
});

test("handleHotUpdate hooks are kept for the update walk", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const seen: Array<string> = [];
  const hmrOnly = {
    name: "hmr-only",
    handleHotUpdate: (ctx: { file: string }): Array<string> => {
      seen.push(ctx.file);
      return [];
    },
  };
  const { plugins, hotUpdateHooks } = await prepareVitePlugins(
    [hmrOnly],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  equal(hotUpdateHooks.length, 1);
  equal(diagnostics.length, 0);
  const [hook] = hotUpdateHooks;
  if (typeof hook !== "function") throw new Error("expected a hook");
  const out: unknown = await hook({
    file: "src/App.vue",
    modules: [{ url: "src/App.vue", importers: new Set() }],
    read: async (): Promise<string> => "",
    server: {
      ws: { send: (): void => undefined },
      moduleGraph: {
        getModuleByUrl: async (): Promise<{ readonly url: string } | null> =>
          null,
      },
    },
  });
  if (!Array.isArray(out)) throw new Error("expected an array result");
  const names: Array<string> = [];
  for (const entry of out) {
    if (typeof entry !== "string") throw new Error("expected string entries");
    names.push(entry);
  }
  equal(names.length, 0);
  equal(seen.join(","), "src/App.vue");
});

test("load and resolveId hooks survive preparation", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const plugin = {
    name: "resolver",
    resolveId: (source: string): string | null =>
      source === "virtual:thing" ? "\0virtual:thing" : null,
    load: (id: string): string | null =>
      id === "\0virtual:thing" ? "export default 42;" : null,
  };
  const { plugins } = await prepareVitePlugins(
    [plugin],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  equal(diagnostics.length, 0);
});

test("mixed build + server plugins run transforms and warn", async () => {
  const diagnostics: Array<Diagnostic> = [];
  let transformed = false;
  const mixed = {
    name: "mixed",
    configureServer: (): void => undefined,
    transform: (code: string): string => {
      transformed = true;
      return code;
    },
  };
  const { plugins } = await prepareVitePlugins(
    [mixed],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  const [only] = plugins;
  if (only === undefined || typeof only.transform !== "function") {
    throw new Error("Expected the kept plugin to still expose transform");
  }
  equal(transformed, false);
  const warned = diagnostics.find(
    (entry) =>
      entry.code === "unsupported-server-plugin" && entry.severity === "warn",
  );
  if (warned === undefined) {
    throw new Error("Expected a mixed-plugin unsupported-server-plugin warn");
  }
  if (!warned.message.includes("configureServer")) {
    throw new Error("Expected the warning to name the ignored server hook");
  }
});

test("official-shaped plugin keeps transform and contributes conditions", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const official = {
    name: "vite:vue",
    config: (): Record<string, unknown> => ({
      resolve: { conditions: ["node"] },
    }),
    transform: (code: string): string => code,
  };
  const { plugins, conditions } = await prepareVitePlugins(
    [official],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  equal(conditions.length, 1);
  equal(conditions[0], "node");
  equal(diagnostics.length, 0);
});

test("object-form hooks pass through with live filters", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const filter = { id: [/[?&]vue\b/] };
  const rawTransform: { filter?: unknown; handler: (code: string) => string } =
    {
      handler: (code: string): string => code,
    };
  const official = {
    name: "vite:vue",
    config: (): Record<string, unknown> => ({}),
    resolveId: {
      filter,
      handler: (id: string): string | null => (id.endsWith("?vue") ? id : null),
    },
    transform: rawTransform,
  };
  const { plugins } = await prepareVitePlugins(
    [official],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  // Rolldown interprets the filter natively; adaptation wraps only the
  // handler (Vite context proxy), reading the filter live — plugins
  // attach it post-hoc in `configResolved`, after adaptation runs.
  const kept = plugins[0];
  if (kept === undefined) throw new Error("expected a wrapped plugin");
  const keptTransform: unknown = kept.transform;
  if (
    typeof keptTransform !== "object" ||
    keptTransform === null ||
    typeof fieldOf(keptTransform, "handler") !== "function"
  ) {
    throw new Error("expected transform to stay object-form with a handler");
  }
  const keptResolveId: unknown = kept.resolveId;
  if (
    typeof keptResolveId !== "object" ||
    keptResolveId === null ||
    fieldOf(keptResolveId, "filter") !== filter ||
    typeof fieldOf(keptResolveId, "handler") !== "function"
  ) {
    throw new Error("expected resolveId to keep its filter reference");
  }
  const late = { id: [/\.svelte$/] };
  rawTransform.filter = late;
  if (fieldOf(keptTransform, "filter") !== late) {
    throw new Error("expected the wrapped filter to read live");
  }
  equal(diagnostics.length, 0);
});

test("object-form config hooks initialize the plugin", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const seen: Array<string> = [];
  const official = {
    name: "vite-plugin-svelte:config",
    config: {
      order: "pre",
      handler: (): Record<string, unknown> => {
        seen.push("config");
        return { resolve: { conditions: ["svelte"] } };
      },
    },
    configResolved: {
      order: "pre",
      handler: (): void => {
        seen.push("configResolved");
      },
    },
  };
  const { plugins, conditions } = await prepareVitePlugins(
    [official],
    "development",
    diagnostics,
  );
  equal(plugins.length, 1);
  equal(conditions.length, 1);
  equal(conditions[0], "svelte");
  equal(seen.join(","), "config,configResolved");
  equal(diagnostics.length, 0);
});

test("transform handlers receive the Vite environment context", async () => {
  const diagnostics: Array<Diagnostic> = [];
  let consumer: unknown;
  const observer = {
    name: "observer",
    transform: function (this: unknown): string {
      if (!isVitePluginHost(this)) throw new Error("expected a plugin host");
      consumer = this.environment?.config?.consumer;
      return "";
    },
  };
  const { plugins } = await prepareVitePlugins(
    [observer],
    "development",
    diagnostics,
  );
  const [only] = plugins;
  const onlyTransform: unknown = only?.transform;
  if (typeof onlyTransform !== "function") {
    throw new Error("expected the observer to expose transform");
  }
  onlyTransform.call({}, "", "src/main.ts");
  equal(consumer, "client");
  equal(diagnostics.length, 0);
});

test("normalizeVentConfig flattens framework plugin arrays", async () => {
  const { normalizeVentConfig } = await import("../src/bundle/vent_config.ts");
  const inner = { name: "inner", transform: (): string => "" };
  const outer = { name: "outer", transform: (): string => "" };
  const config = normalizeVentConfig({ plugins: [[inner], outer] });
  const found = names(config.plugins ?? []);
  equal(found.length, 2);
  equal(found[0], "inner");
  equal(found[1], "outer");
});

test("plugin-resolved .css virtual modules rewrite away from .css and compile to style-injection JS", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const cssPlugin = {
    name: "virtual-css",
    resolveId(id: string): string | null {
      return id === "virtual:styles.css" ? "/__virtual.css" : null;
    },
    load(id: string): string | null {
      return id === "/__virtual.css" ? ".btn { color: red; }" : null;
    },
  };
  const { plugins } = await prepareVitePlugins(
    [cssPlugin],
    "development",
    diagnostics,
  );
  const [wrapped] = plugins;
  if (wrapped === undefined) {
    throw new Error("expected resolveId and load on wrapped plugin");
  }
  const loadHook: unknown = wrapped.load;
  if (typeof loadHook !== "function") {
    throw new Error("expected load on wrapped plugin");
  }
  const resolveIdHook: unknown = wrapped.resolveId;
  if (typeof resolveIdHook !== "function") {
    throw new Error("expected resolveId on wrapped plugin");
  }
  const resolved: unknown = await resolveIdHook.call({}, "virtual:styles.css");
  if (typeof resolved !== "string" || resolved.endsWith(".css")) {
    throw new Error(`expected non-.css virtual id, got ${String(resolved)}`);
  }
  const loaded: unknown = await loadHook.call({}, resolved);
  if (typeof loaded !== "string" || !loaded.includes("data-vent-css")) {
    throw new Error(`expected style injection JS, got ${String(loaded)}`);
  }
  if (!loaded.includes(".btn { color: red; }")) {
    throw new Error("expected original CSS rules inside injection JS");
  }
});
