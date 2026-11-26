/// <reference types="bun" />
import { test } from "bun:test";
import {
  baseName,
  baseLock,
  createRegistryPlugin,
  declare,
  declaredRanges,
  emptyManifest,
  lockCovers,
  parseSpec,
  pinsFromMap,
  readLock,
  remove,
  resolvePackageEntry,
  roundAcross,
  syncWorkspace,
  undeclare,
  writeLock,
} from "../src/resolve/mod.ts";
import type {
  ImportMap,
  LockShape,
  Manifest,
  Registry,
  WorkspaceDocument,
  WorkspaceFiles,
} from "../src/resolve/mod.ts";

function equal<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function ok(value: unknown): asserts value {
  if (!value) throw new Error("Expected a truthy value");
}

function deepStrictEqual<T>(actual: T, expected: T): void {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(`Expected ${expectedJson}, got ${actualJson}`);
  }
}

/** What the corpus's registry knows. */
const CORPUS: Readonly<
  Record<
    string,
    {
      readonly version: string;
      readonly deps: Readonly<Record<string, string>>;
    }
  >
> = {
  /** A direct dependency with a transitive one. */
  router: { version: "1.2.0", deps: { "router-core": "^2.0.0" } },
  /** The transitive dependency, and nothing beyond it. */
  "router-core": { version: "2.0.3", deps: {} },
  /** A dependency whose own dependency does not exist. */
  widgets: { version: "3.1.0", deps: { "widgets-missing": "^1.0.0" } },
  /** A package that does not exist at all. */
  ghost: { version: "0.0.0", deps: {} },
};

/** The versions the corpus's registry answers with, by specifier. */
const VERSIONS: Readonly<Record<string, string>> = {
  router: "1.2.0",
  "router-core": "2.0.3",
  widgets: "3.1.0",
};

/** The specifiers nothing resolves: a package that is not there, and one whose own dependency is not. */
const UNRESOLVED: ReadonlyArray<string> = [
  "ghost@^0.5.0",
  "widgets-missing@^1.0.0",
];

interface Memory extends WorkspaceFiles {
  readonly files: Map<WorkspaceDocument, string>;
  readonly writes: Array<WorkspaceDocument>;
}

/** The workspace files port over a Map, recording every document written. */
function memory(initial: Partial<Record<WorkspaceDocument, string>>): Memory {
  const files = new Map<WorkspaceDocument, string>();
  if (initial.manifest !== undefined) files.set("manifest", initial.manifest);
  if (initial.config !== undefined) files.set("config", initial.config);
  if (initial.lock !== undefined) files.set("lock", initial.lock);
  const writes: Array<WorkspaceDocument> = [];
  return {
    files,
    writes,
    read: (document) => {
      const text = files.get(document);
      if (text === undefined) {
        return Promise.resolve({
          ok: false,
          error: {
            code: "workspace-file-unreadable",
            message: `${document} is not here`,
          },
        });
      }
      return Promise.resolve({ ok: true, value: text });
    },
    write: (document, text) => {
      writes.push(document);
      files.set(document, text);
      return Promise.resolve({ ok: true, value: undefined });
    },
  };
}

/**
 * The corpus's registry: it answers the graph, and it records what it was
 * asked. A specifier it does not know is named in `missing` and costs the
 * round nothing.
 */
function corpusRegistry(asked?: Array<ReadonlyArray<string>>): Registry {
  return {
    discover: (specs) => {
      asked?.push([...specs]);
      const pins: Record<
        string,
        { version: string; deps: Readonly<Record<string, string>> }
      > = {};
      const imports: Record<string, string> = {};
      const missing: Array<string> = [];
      for (const spec of specs) {
        const at = spec.lastIndexOf("@");
        const name = at <= 0 ? spec : spec.slice(0, at);
        const version = VERSIONS[name];
        if (version === undefined) {
          missing.push(spec);
          continue;
        }
        pins[name] = { version, deps: CORPUS[name]?.deps ?? {} };
        imports[name] = `https://example.com/${name}@${version}/index.js`;
      }
      // The transitive dependency answers in the same round, the way a
      // registry that flattens a graph answers.
      for (const [name, version] of Object.entries(VERSIONS)) {
        if (imports[name] !== undefined) continue;
        imports[name] = `https://example.com/${name}@${version}/index.js`;
      }
      // What a package in the graph asks for that nothing resolves is named
      // too: the registry resolved the graph, so it knows. A package that was
      // not reached is not named — the registry never saw it.
      for (const pin of Object.values(pins)) {
        for (const [dep, range] of Object.entries(pin.deps)) {
          if (VERSIONS[dep] !== undefined) continue;
          const spec = `${dep}@${range}`;
          if (!missing.includes(spec)) missing.push(spec);
        }
      }
      const round = { pins, map: { imports }, missing, errors: {} };
      return Promise.resolve({ ok: true, value: round });
    },
  };
}

/** The corpus's manifest: a direct dependency, a graph, and two that cannot resolve. */
const MANIFEST = JSON.stringify({
  name: "corpus-app",
  dependencies: {
    router: "^1.0.0",
    widgets: "^3.0.0",
    ghost: "^0.5.0",
  },
  devDependencies: {
    "router-core": "^2.0.0",
  },
});

test("the corpus resolves every package it can, and names what it cannot", async () => {
  const files = memory({
    manifest: MANIFEST,
    config: JSON.stringify({ provider: "auto" }),
  });
  const asked: Array<ReadonlyArray<string>> = [];
  const outcome = await syncWorkspace(files, [corpusRegistry(asked)]);

  ok(outcome.ok);
  if (!outcome.ok) return;
  const lock = outcome.value.lock;
  // The pins are exact: a version, not a range.
  equal(lock.pins["router"]?.version, "1.2.0");
  equal(lock.pins["widgets"]?.version, "3.1.0");
  // The map covers the graph, the direct dependency and the transitive one.
  equal(
    lock.map.imports["router"],
    "https://example.com/router@1.2.0/index.js",
  );
  equal(
    lock.map.imports["router-core"],
    "https://example.com/router-core@2.0.3/index.js",
  );
  // What nothing resolves is named, and it did not stop the round.
  deepStrictEqual([...outcome.value.missing].sort(), [...UNRESOLVED].sort());
});

/**
 * The corpus's manifest with nothing missing in it: the graph resolves whole,
 * so the lock can cover the declaration.
 */
const CLEAN_MANIFEST = JSON.stringify({
  name: "corpus-app",
  dependencies: {
    router: "^1.0.0",
  },
  devDependencies: {
    "router-core": "^2.0.0",
  },
});

test("the corpus is asked for the declaration, qualified by the ranges it declares", async () => {
  const files = memory({
    manifest: MANIFEST,
    config: JSON.stringify({ provider: "auto" }),
  });
  const asked: Array<ReadonlyArray<string>> = [];
  await syncWorkspace(files, [corpusRegistry(asked)]);

  const question = asked[0] ?? [];
  ok(question.includes("router@^1.0.0"));
  ok(question.includes("widgets@^3.0.0"));
  ok(question.includes("ghost@^0.5.0"));
  // A devDependency is part of what the workspace declares.
  ok(question.includes("router-core@^2.0.0"));
});

test("declaredRanges drops unresolvable build tools but keeps real packages", () => {
  deepStrictEqual(
    declaredRanges({
      dependencies: {
        "solid-js": "^1.9.17",
        "vite-plugin-solid": "^2.11.14",
      },
      devDependencies: { vite: "^7.0.0", lightningcss: "^1.0.0" },
    }),
    { "solid-js": "^1.9.17", "vite-plugin-solid": "^2.11.14" },
  );
});

test("a declaration with something missing is never covered, so the next run asks again", async () => {
  const files = memory({
    manifest: MANIFEST,
    config: JSON.stringify({ provider: "auto" }),
  });
  const first = await syncWorkspace(files, [corpusRegistry()]);
  ok(first.ok);
  if (!first.ok) return;
  ok(first.value.missing.length > 0);

  // The lock cannot cover a declaration it could not resolve, so the next run
  // asks the registry again — a missing package is never "done".
  const asked: Array<ReadonlyArray<string>> = [];
  const second = await syncWorkspace(files, [corpusRegistry(asked)]);
  ok(second.ok);
  if (!second.ok) return;
  equal(second.value.discovered, true);
  ok((asked[0] ?? []).length > 0);
});

test("a second run over a covered lock asks nothing", async () => {
  const files = memory({
    manifest: CLEAN_MANIFEST,
    config: JSON.stringify({ provider: "auto" }),
  });
  const first = await syncWorkspace(files, [corpusRegistry()]);
  ok(first.ok);
  if (!first.ok) return;
  deepStrictEqual(first.value.missing, []);

  // The lock the first run wrote covers the declaration, so the second run
  // costs no registry call.
  const asked: Array<ReadonlyArray<string>> = [];
  const second = await syncWorkspace(files, [corpusRegistry(asked)]);
  ok(second.ok);
  if (!second.ok) return;
  equal(second.value.discovered, false);
  deepStrictEqual(asked, []);
});

test("a lock stale against the declaration is resolved again", async () => {
  const stale: LockShape = {
    ...baseLock([]),
    pins: { router: { version: "1.0.0" } },
    map: { imports: { router: "https://example.com/router@1.0.0/index.js" } },
  };
  const files = memory({
    manifest: MANIFEST,
    lock: writeLock(stale),
    config: JSON.stringify({ provider: "auto" }),
  });
  const asked: Array<ReadonlyArray<string>> = [];
  const outcome = await syncWorkspace(files, [corpusRegistry(asked)]);

  ok(outcome.ok);
  if (!outcome.ok) return;
  equal(outcome.value.discovered, true);
  equal(outcome.value.lock.pins["router"]?.version, "1.2.0");
  ok((asked[0] ?? []).length > 0);
});

// ---- Unit tests for pure primitives ----

test("parseSpec and baseName handle scoped and unscoped specs", () => {
  equal(baseName("@scope/pkg@1.0.0/sub"), "@scope/pkg@1.0.0");
  equal(baseName("react-dom@^19.0.0/client"), "react-dom@^19.0.0");

  const scoped = parseSpec("@scope/pkg@1.0.0/sub");
  equal(scoped.name, "@scope/pkg");
  equal(scoped.range, "1.0.0");

  const unscoped = parseSpec("react-dom@^19.0.0/client");
  equal(unscoped.name, "react-dom");
  equal(unscoped.range, "^19.0.0");
});

test("declare, undeclare, and remove enforce malformed/not-declared and prune pins", () => {
  const m0 = emptyManifest();
  const declared = declare(m0, "react@^19.0.0");
  ok(declared.ok);
  if (!declared.ok) return;
  equal(declared.value.dependencies["react"], "^19.0.0");

  const malformed = declare(declared.value, "./App.tsx");
  ok(!malformed.ok);
  if (malformed.ok) return;
  equal(malformed.error.code, "malformed-spec");

  const malformed2 = declare(declared.value, "/src/main.ts");
  ok(!malformed2.ok);
  if (malformed2.ok) return;
  equal(malformed2.error.code, "malformed-spec");

  const undeclared = undeclare(declared.value, "vue");
  ok(!undeclared.ok);
  if (undeclared.ok) return;
  equal(undeclared.error.code, "not-declared");

  const undeclaredOk = undeclare(declared.value, "react");
  ok(undeclaredOk.ok);
  if (!undeclaredOk.ok) return;
  ok(!Object.hasOwn(undeclaredOk.value.dependencies, "react"));

  // remove pruning unreachable transitive pins while keeping shared transitive pins
  const manifest: Manifest = { dependencies: { a: "^1.0.0", b: "^1.0.0" } };
  const lock: LockShape = {
    version: 1,
    provider: "esm.sh",
    conditions: ["browser", "module"],
    pins: {
      a: { version: "1.0.0", deps: { shared: "1.0.0" } },
      b: { version: "1.0.0", deps: { shared: "1.0.0" } },
      shared: { version: "1.0.0" },
    },
    map: {
      imports: {
        a: "https://example.com/a@1.0.0/index.js",
        b: "https://example.com/b@1.0.0/index.js",
        shared: "https://example.com/shared@1.0.0/index.js",
      },
    },
  };
  const removed = remove("a", manifest, lock);
  ok(removed.ok);
  if (!removed.ok) return;
  deepStrictEqual([...removed.value.pruned].sort(), ["a"]);
  ok(Object.hasOwn(removed.value.lock.pins, "shared"));
  ok(Object.hasOwn(removed.value.lock.pins, "b"));
  ok(!Object.hasOwn(removed.value.lock.pins, "a"));
});

test("readLock and writeLock round-trip and reject malformed locks", () => {
  const lock: LockShape = {
    version: 1,
    provider: "esm.sh",
    conditions: ["browser", "module"],
    pins: { react: { version: "19.0.0" } },
    map: { imports: { react: "https://example.com/react@19.0.0/index.js" } },
  };
  const text = writeLock(lock);
  const parsed: unknown = JSON.parse(text);
  const round = readLock(parsed);
  ok(round.ok);
  if (!round.ok) return;
  deepStrictEqual(round.value, lock);

  const bad1 = readLock(42);
  ok(!bad1.ok);
  if (bad1.ok) return;
  equal(bad1.error.code, "lock-unreadable");

  const bad2 = readLock({
    version: 2,
    provider: "esm.sh",
    conditions: [],
    pins: {},
    map: { imports: {} },
  });
  ok(!bad2.ok);
  if (bad2.ok) return;
  equal(bad2.error.code, "lock-unreadable");
});

test("pinsFromMap extracts pins and roundAcross moves conflicts to missing", async () => {
  const map: ImportMap = {
    imports: {
      react: "https://esm.sh/react@19.0.0",
    },
  };
  const pins = pinsFromMap(map);
  equal(pins["react"]?.version, "19.0.0");
  deepStrictEqual(pins["react"]?.deps ?? {}, {});

  const r1: Registry = {
    discover: () =>
      Promise.resolve({
        ok: true,
        value: {
          pins: { foo: { version: "1.0.0", deps: {} } },
          map: { imports: { foo: "https://example.com/foo@1.0.0/index.js" } },
          missing: [],
          errors: {},
        },
      }),
  };
  const r2: Registry = {
    discover: () =>
      Promise.resolve({
        ok: true,
        value: {
          pins: { foo: { version: "2.0.0", deps: {} } },
          map: { imports: { foo: "https://example.com/foo@2.0.0/index.js" } },
          missing: [],
          errors: {},
        },
      }),
  };
  const discovery = await roundAcross(["foo@^1.0.0"], [r1, r2]);
  deepStrictEqual(Object.keys(discovery.pins), []);
  deepStrictEqual([...discovery.missing].sort(), ["foo@^1.0.0"]);
});

test("createRegistryPlugin follows the 3 rules", async () => {
  const map: ImportMap = {
    imports: {
      react: "https://esm.sh/react@19",
      "solid-js/web": "https://esm.sh/solid-js@1/web",
    },
  };
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin(map, fetcher);

  // Rule 1: workspace paths return null so VFS handles them.
  equal(await plugin.resolveId("./App.tsx", undefined), null);
  equal(await plugin.resolveId("/src/main.ts", undefined), null);

  // Rule 2: bare specifiers resolve to the URL in the map.
  equal(await plugin.resolveId("react", undefined), "https://esm.sh/react@19");
  equal(
    await plugin.resolveId("solid-js/web", undefined),
    "https://esm.sh/solid-js@1/web",
  );

  // Rule 3: root-relative and relative imports from a registry URL.
  equal(
    await plugin.resolveId(
      "/nanoid@5.1.5/es2022/nanoid.mjs",
      "https://esm.sh/nanoid@5.1.5",
    ),
    "https://esm.sh/nanoid@5.1.5/es2022/nanoid.mjs",
  );
  equal(
    await plugin.resolveId("./index.mjs", "https://esm.sh/nanoid@5.1.5"),
    "https://esm.sh/index.mjs",
  );

  // load fetches http(s) URLs and returns null for workspace paths.
  const fetched = await plugin.load("https://example.com/x.js");
  equal(fetched, "CONTENT:https://example.com/x.js");
  const ws = await plugin.load("./App.tsx");
  equal(ws, null);
});

test("createRegistryPlugin resolves scoped bare specifiers by longest prefix", async () => {
  const map: ImportMap = {
    imports: {
      react: "https://esm.sh/react@19",
    },
    scopes: {
      "https://esm.sh/": {
        vitefu: "https://esm.sh/*vitefu@1.0.4/es2022/vitefu.mjs",
      },
      "https://esm.sh/*vite-plugin-solid@2.11.14/": {
        vitefu: "https://esm.sh/*vitefu@1.0.4/dist/vitefu.mjs",
      },
    },
  };
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin(map, fetcher);

  // The longest matching scope wins for a scoped importer.
  equal(
    await plugin.resolveId(
      "vitefu",
      "https://esm.sh/*vite-plugin-solid@2.11.14/es2022/vite-plugin-solid.mjs",
    ),
    "https://esm.sh/*vitefu@1.0.4/dist/vitefu.mjs",
  );
  // A shorter scope still applies outside the nested one.
  equal(
    await plugin.resolveId("vitefu", "https://esm.sh/other@1/index.mjs"),
    "https://esm.sh/*vitefu@1.0.4/es2022/vitefu.mjs",
  );
  // Unscoped importers fall back to the top-level imports table.
  equal(await plugin.resolveId("react", undefined), "https://esm.sh/react@19");
  // Unknown scoped specifiers still resolve relatively for the fetcher.
  equal(
    await plugin.resolveId("./sibling.mjs", "https://esm.sh/pkg@1/index.mjs"),
    "https://esm.sh/pkg@1/sibling.mjs",
  );
});

test("createRegistryPlugin resolves trailing-slash prefix keys", async () => {
  const map: ImportMap = {
    imports: {
      "@babel/helper-globals/data/":
        "https://esm.sh/*@babel/helper-globals@7.29.7/data/",
    },
    scopes: {
      "https://esm.sh/*@babel/traverse@8.0.7/": {
        "@babel/helper-globals/data/":
          "https://esm.sh/*@babel/helper-globals@8.0.6/data/",
      },
    },
  };
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin(map, fetcher);

  // Exact URLs load by fetch.
  const fetched = await plugin.load(
    "https://esm.sh/*@babel/helper-globals@8.0.6/data/builtin-upper.json",
  );
  equal(
    fetched,
    "CONTENT:https://esm.sh/*@babel/helper-globals@8.0.6/data/builtin-upper.json",
  );
  // Prefix keys expand under the longest matching scope.
  equal(
    await plugin.resolveId(
      "@babel/helper-globals/data/builtin-upper.json",
      "https://esm.sh/*@babel/traverse@8.0.7/es2022/traverse.mjs",
    ),
    "https://esm.sh/*@babel/helper-globals@8.0.6/data/builtin-upper.json",
  );
  // Outside the nested scope the top-level prefix applies.
  equal(
    await plugin.resolveId(
      "@babel/helper-globals/data/builtin-lower.json",
      "https://esm.sh/other@1/index.mjs",
    ),
    "https://esm.sh/*@babel/helper-globals@7.29.7/data/builtin-lower.json",
  );
});

test("createRegistryPlugin resolves export subpaths off the mapped package root", async () => {
  const map: ImportMap = {
    imports: {
      "solid-js": "https://esm.sh/*solid-js@1.9.17/dist/solid.js",
      "@babel/core": "https://esm.sh/*@babel/core@8.0.7/lib/index.js",
      react: "https://ga.jspm.io/npm:react@19.0.0/index.js",
      oddball: "https://example.com/files/oddball.js",
    },
  };
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin(map, fetcher);

  // esm.sh package roots keep the provider scope and version.
  equal(
    await plugin.resolveId("solid-js/web", "src/main.tsx"),
    "https://esm.sh/*solid-js@1.9.17/web",
  );
  // Scoped packages keep their scope segment.
  equal(
    await plugin.resolveId("@babel/core/lib/config", "src/a.ts"),
    "https://esm.sh/*@babel/core@8.0.7/lib/config",
  );
  // jspm.io npm: roots resolve subpaths the same way.
  equal(
    await plugin.resolveId("react/jsx-runtime", "src/a.ts"),
    "https://ga.jspm.io/npm:react@19.0.0/jsx-runtime",
  );
  // Unrecognized root shapes stay unresolved rather than loading the entry.
  equal(await plugin.resolveId("oddball/extra", "src/a.ts"), null);
  // Exact keys still win over the subpath fallback.
  equal(
    await plugin.resolveId("solid-js", "src/a.ts"),
    "https://esm.sh/*solid-js@1.9.17/dist/solid.js",
  );
});
test("createRegistryPlugin inherits the dev marker into subpaths", async () => {
  const map: ImportMap = {
    imports: {
      "react-dom": "https://esm.sh/*react-dom@19.3.1/index.js?dev",
    },
  };
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin(map, fetcher);
  // A prod subpath beside a dev root loads two React copies (invalid hook
  // call); the subpath inherits `?dev` from the mapped root's query.
  equal(
    await plugin.resolveId("react-dom/client", "src/main.jsx"),
    "https://esm.sh/*react-dom@19.3.1/client?dev",
  );
});
test("createRegistryPlugin resolves jspm.io subpaths through package exports", async () => {
  const map: ImportMap = {
    imports: {
      "solid-js": "https://ga.jspm.io/npm:solid-js@1.9.17/index.js",
    },
  };
  const manifest = JSON.stringify({
    name: "solid-js",
    exports: {
      ".": "./dist/solid.js",
      "./web": { browser: { import: "./web/dist/web.js" } },
      "./dist/*": "./dist/*",
    },
  });
  const fetcher = {
    fetch: (url: string) =>
      url.endsWith("/package.json")
        ? Promise.resolve(manifest)
        : Promise.resolve(`CONTENT:${url}`),
  };
  const plugin = createRegistryPlugin(map, fetcher);
  equal(
    await plugin.resolveId("solid-js/web", "src/main.tsx"),
    "https://ga.jspm.io/npm:solid-js@1.9.17/web/dist/web.js",
  );
  equal(
    await plugin.resolveId("solid-js/dist/server.js", "src/main.tsx"),
    "https://ga.jspm.io/npm:solid-js@1.9.17/dist/server.js",
  );
  // A second resolution after the cache settles reads the same table, not
  // the full manifest: both importers resolve through `exports`.
  equal(
    await plugin.resolveId("solid-js/web", "src/App.tsx"),
    "https://ga.jspm.io/npm:solid-js@1.9.17/web/dist/web.js",
  );
});

test("createRegistryPlugin follows bare re-export stubs to the backing package", async () => {
  const map: ImportMap = {
    imports: {
      vue: "https://ga.jspm.io/npm:vue@3.5.13/dist/vue.runtime.esm-bundler.js",
      "@vue/compiler-sfc":
        "https://ga.jspm.io/npm:@vue/compiler-sfc@3.5.13/dist/compiler-sfc.js",
    },
  };
  const manifest = JSON.stringify({
    name: "vue",
    exports: {
      ".": "./index.mjs",
      "./compiler-sfc": {
        import: {
          browser: "./compiler-sfc/index.browser.mjs",
          default: "./compiler-sfc/index.mjs",
        },
      },
    },
  });
  const stub = `export*from"@vue/compiler-sfc";`;
  const fetcher = {
    fetch: (url: string) =>
      url.endsWith("/package.json")
        ? Promise.resolve(manifest)
        : url.endsWith("index.browser.mjs")
          ? Promise.resolve(stub)
          : Promise.resolve(`CONTENT:${url}`),
  };
  const plugin = createRegistryPlugin(map, fetcher);
  equal(
    await plugin.resolveId("vue/compiler-sfc", "src/main.ts"),
    "https://ga.jspm.io/npm:@vue/compiler-sfc@3.5.13/dist/compiler-sfc.js",
  );
});

test("createRegistryPlugin follows stubs on direct map hits", async () => {
  const map: ImportMap = {
    imports: {
      "vue/compiler-sfc":
        "https://ga.jspm.io/npm:vue@3.5.13/compiler-sfc/index.browser.mjs",
    },
    scopes: {
      "https://ga.jspm.io/": {
        "@vue/compiler-sfc":
          "https://ga.jspm.io/npm:@vue/compiler-sfc@3.5.13/dist/compiler-sfc.esm-browser.js",
      },
    },
  };
  const stub = `export*from"@vue/compiler-sfc";`;
  const fetcher = {
    fetch: (url: string) =>
      url.endsWith("index.browser.mjs")
        ? Promise.resolve(stub)
        : Promise.resolve(`CONTENT:${url}`),
  };
  const plugin = createRegistryPlugin(map, fetcher);
  equal(
    await plugin.resolveId("vue/compiler-sfc", "src/App.vue"),
    "https://ga.jspm.io/npm:@vue/compiler-sfc@3.5.13/dist/compiler-sfc.esm-browser.js",
  );
});

test("createRegistryPlugin tolerates maps with missing tables", async () => {
  const fetcher = { fetch: (url: string) => Promise.resolve(`CONTENT:${url}`) };
  const plugin = createRegistryPlugin({ imports: {} }, fetcher);
  equal(await plugin.resolveId("react", undefined), null);
  // A bare specifier with no map entry stays unresolved even from a URL
  // importer: joining would fabricate a sibling URL that 404s.
  equal(
    await plugin.resolveId("react", "https://esm.sh/pkg@1/index.mjs"),
    null,
  );
  equal(
    await plugin.resolveId("./sibling.mjs", "https://esm.sh/pkg@1/index.mjs"),
    "https://esm.sh/pkg@1/sibling.mjs",
  );
});
test("createRegistryPlugin wraps ESM-syntax .cjs and leaves real CJS alone", async () => {
  const esmUrl =
    "https://ga.jspm.io/npm:baseline-browser-mapping@2.11.33/dist/index.cjs";
  const cjsUrl = "https://example.com/legacy@1.0.0/index.cjs";
  const fetcher = {
    fetch: (url: string) => {
      if (url === esmUrl)
        return Promise.resolve('import e from"process";export default e;');
      if (url === cjsUrl)
        return Promise.resolve("module.exports = { version: 1 };");
      return Promise.resolve(`CONTENT:${url}`);
    },
  };
  const plugin = createRegistryPlugin({ imports: {} }, fetcher);
  const wrapped = await plugin.resolveId(esmUrl, undefined);
  ok(wrapped !== null && wrapped.endsWith(".vent-esm.js"));
  equal(await plugin.load(wrapped), 'import e from"process";export default e;');
  equal(await plugin.resolveId(cjsUrl, undefined), cjsUrl);
  // A relative import from inside the wrapped module resolves against the
  // real URL, not the virtual id.
  equal(
    await plugin.resolveId("./sibling.mjs", wrapped),
    "https://ga.jspm.io/npm:baseline-browser-mapping@2.11.33/dist/sibling.mjs",
  );
});

test("lockCovers tolerates unranged transitive pins and rejects stale ranged pins", () => {
  const declaration: Manifest = {
    dependencies: { "pkg-a": "1.0.0", "pkg-b": "2.0.0" },
  };
  const lock = baseLock([]);
  const covered: LockShape = {
    ...lock,
    pins: {
      "pkg-a": { version: "1.0.0", range: "1.0.0", deps: {} },
      "pkg-b": { version: "2.0.0", range: "2.0.0", deps: {} },
      "pkg-shared": { version: "3.0.0", deps: { "pkg-a": "1.0.0" } },
    },
  };
  if (!lockCovers(covered, declaration)) {
    throw new Error("Expected lockCovers to tolerate unranged transitive pins");
  }
  const stale: LockShape = {
    ...lock,
    pins: {
      ...covered.pins,
      "pkg-old": { version: "9.0.0", range: "9.0.0", deps: {} },
    },
  };
  if (lockCovers(stale, declaration)) {
    throw new Error("Expected lockCovers to reject extra ranged pins");
  }
});

test("a CJS-shaped pin round-trips through the lock", () => {
  const lock = baseLock([]);
  const shaped: LockShape = {
    ...lock,
    pins: {
      "cjs-lib": {
        version: "4.5.0",
        range: "^4.0.0",
        entry: "index.cjs",
        deps: {},
        cjs: true,
      },
    },
  };
  const parsed = readLock(JSON.parse(writeLock(shaped)));
  ok(parsed.ok);
  if (!parsed.ok) return;
  equal(parsed.value.pins["cjs-lib"]?.cjs, true);
  equal(parsed.value.pins["cjs-lib"]?.entry, "index.cjs");
});

test("a diamond shares one transitive pin across two importers", async () => {
  const diamond: Registry = {
    discover: (specs) => {
      const pins: Record<
        string,
        { version: string; deps: Readonly<Record<string, string>> }
      > = {};
      const imports: Record<string, string> = {};
      for (const spec of specs) {
        const at = spec.lastIndexOf("@");
        const name = at <= 0 ? spec : spec.slice(0, at);
        if (name === "left" || name === "right") {
          pins[name] = { version: "1.0.0", deps: { shared: "^1.0.0" } };
          imports[name] = `https://example.com/${name}@1.0.0/index.js`;
          pins["shared"] = { version: "1.4.0", deps: {} };
          imports["shared"] = "https://example.com/shared@1.4.0/index.js";
        }
        if (name === "shared") {
          pins["shared"] = { version: "1.4.0", deps: {} };
          imports["shared"] = "https://example.com/shared@1.4.0/index.js";
        }
      }
      return Promise.resolve({
        ok: true,
        value: {
          pins,
          map: { imports },
          missing: [],
          errors: {},
        },
      });
    },
  };
  const files = memory({
    manifest: JSON.stringify({
      name: "diamond-app",
      dependencies: { left: "^1.0.0", right: "^1.0.0" },
    }),
    config: JSON.stringify({ provider: "auto" }),
  });
  const outcome = await syncWorkspace(files, [diamond]);
  ok(outcome.ok);
  if (!outcome.ok) return;
  equal(outcome.value.lock.pins["shared"]?.version, "1.4.0");
  equal(outcome.value.lock.pins["left"]?.version, "1.0.0");
  equal(outcome.value.lock.pins["right"]?.version, "1.0.0");
  deepStrictEqual(outcome.value.missing, []);
});

test("a version conflict across registries lands in missing, not in pins", async () => {
  const first: Registry = {
    discover: () =>
      Promise.resolve({
        ok: true,
        value: {
          pins: { duplex: { version: "1.0.0", deps: {} } },
          map: {
            imports: { duplex: "https://example.com/duplex@1.0.0/index.js" },
          },
          missing: [],
          errors: {},
        },
      }),
  };
  const second: Registry = {
    discover: () =>
      Promise.resolve({
        ok: true,
        value: {
          pins: { duplex: { version: "2.0.0", deps: {} } },
          map: {
            imports: { duplex: "https://example.com/duplex@2.0.0/index.js" },
          },
          missing: [],
          errors: {},
        },
      }),
  };
  const discovery = await roundAcross(["duplex@^1.0.0"], [first, second]);
  deepStrictEqual(Object.keys(discovery.pins), []);
  deepStrictEqual(discovery.missing, ["duplex@^1.0.0"]);
});

test("createRegistryPlugin serves full manifests for version gates", async () => {
  const map: ImportMap = {
    imports: {
      svelte: "https://ga.jspm.io/npm:svelte@5.28.0/src/index-client.js",
    },
  };
  const manifest = JSON.stringify({
    name: "svelte",
    version: "5.28.0",
    dependencies: { clsx: "^2.1.1" },
    exports: { ".": "./src/index-client.js" },
  });
  const fetcher = {
    fetch: (url: string) =>
      url.endsWith("/package.json")
        ? Promise.resolve(manifest)
        : Promise.resolve(`CONTENT:${url}`),
  };
  const plugin = createRegistryPlugin(map, fetcher);
  const found: unknown = await plugin.manifest("svelte");
  if (typeof found !== "object" || found === null) {
    throw new Error("expected the svelte manifest");
  }
  const version: unknown = "version" in found ? found.version : undefined;
  equal(version, "5.28.0");
  const dependencies: unknown =
    "dependencies" in found ? found.dependencies : undefined;
  if (
    typeof dependencies !== "object" ||
    dependencies === null ||
    !("clsx" in dependencies)
  ) {
    throw new Error("expected the svelte manifest dependencies");
  }
  equal(dependencies.clsx, "^2.1.1");
  equal(await plugin.manifest("vue"), null);
});

test("pinsFromMap extracts scoped jspm.io pins and lockCovers holds", () => {
  const map: ImportMap = {
    imports: {
      "@vitejs/plugin-vue":
        "https://ga.jspm.io/npm:@vitejs/plugin-vue@6.0.1/dist/index.js",
      vue: "https://ga.jspm.io/npm:vue@3.5.13/dist/vue.esm-browser.js",
    },
  };
  const pins = pinsFromMap(map);
  const pluginPin = pins["@vitejs/plugin-vue"];
  const vuePin = pins["vue"];
  if (pluginPin === undefined || vuePin === undefined) {
    throw new Error("Expected @vitejs/plugin-vue and vue pins");
  }
  equal(pluginPin.version, "6.0.1");
  equal(pluginPin.entry, "dist/index.js");
  equal(vuePin.version, "3.5.13");
  const lock: LockShape = {
    version: 1,
    provider: "jspm.io",
    conditions: ["browser", "module"],
    pins: {
      "@vitejs/plugin-vue": {
        ...pluginPin,
        range: "6.0.1",
      },
      vue: {
        ...vuePin,
        range: "3.5.13",
      },
    },
    map,
  };
  equal(
    lockCovers(lock, {
      dependencies: { "@vitejs/plugin-vue": "6.0.1", vue: "3.5.13" },
    }),
    true,
  );
});

test("createRegistryPlugin prefers development export condition for dev base and caches reexport stub checks", async () => {
  const map: ImportMap = {
    imports: {
      "solid-js": "https://ga.jspm.io/npm:solid-js@1.9.18/dist/dev.js",
      "@scope/pkg": "https://ga.jspm.io/npm:@scope/pkg@1.0.0/dist/index.js",
    },
  };
  let fetchCount = 0;
  const solidManifest = JSON.stringify({
    name: "solid-js",
    version: "1.9.18",
    exports: {
      "./web": {
        browser: {
          development: "./web/dist/dev.js",
          import: "./web/dist/web.js",
        },
        import: "./web/dist/server.js",
      },
    },
  });
  const scopeManifest = JSON.stringify({
    name: "@scope/pkg",
    version: "1.0.0",
    exports: {
      "./sub": "./dist/sub.js",
    },
  });
  const plugin = createRegistryPlugin(map, {
    fetch: async (url: string) => {
      fetchCount += 1;
      if (url === "https://ga.jspm.io/npm:solid-js@1.9.18/package.json") {
        return solidManifest;
      }
      if (url === "https://ga.jspm.io/npm:@scope/pkg@1.0.0/package.json") {
        return scopeManifest;
      }
      return "export const x = 1;\n";
    },
  });
  const webUrl = await plugin.resolveId("solid-js/web", "src/main.tsx");
  equal(webUrl, "https://ga.jspm.io/npm:solid-js@1.9.18/web/dist/dev.js");
  const subUrl = await plugin.resolveId("@scope/pkg/sub", "src/main.tsx");
  equal(subUrl, "https://ga.jspm.io/npm:@scope/pkg@1.0.0/dist/sub.js");
  const beforeStubFetches = fetchCount;
  await plugin.resolveId("solid-js", "src/main.tsx");
  await plugin.resolveId("solid-js", "src/Counter.jsx");
  // Second resolveId for the same mapped entry must not re-fetch the entry file.
  equal(fetchCount - beforeStubFetches <= 1, true);
});
test("package entry resolves the dot export for the browser env", () => {
  equal(
    resolvePackageEntry(
      {
        ".": {
          types: "./dist/types/index.d.ts",
          default: "./dist/prod/index.js",
          production: "./dist/prod/index.js",
          development: "./dist/dev/index.js",
        },
      },
      false,
    ),
    "./dist/prod/index.js",
  );
  equal(
    resolvePackageEntry(
      {
        ".": {
          types: "./dist/types/index.d.ts",
          development: "./dist/dev/index.js",
        },
      },
      true,
    ),
    "./dist/dev/index.js",
  );
});

test("package entry refuses node-only and escaping shapes", () => {
  equal(resolvePackageEntry({ ".": { node: "./dist/node.js" } }, false), null);
  equal(resolvePackageEntry({ ".": "./dist/../secret.js" }, false), null);
  equal(resolvePackageEntry(null, false), null);
});
