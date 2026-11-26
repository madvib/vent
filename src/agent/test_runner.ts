// packages/vent/src/agent/test_runner.ts — in-browser workspace test execution.
//
// Bundles each discovered test file (`*.test.ts`, `*.test.js`, `*.spec.ts`)
// against the workspace `files` + `map` with `bundleWorkspace` (the same
// bundler, VFS rules, CSS/asset stubs, framework plugins, and env inlining
// the app build uses), evaluates the result via a `Blob` URL, and runs the
// registered `describe`/`test`/`it` callbacks sequentially. A virtual
// `vitest` module provides `expect` so workspace tests import assertions the
// way framework docs show.
import type { ImportMap } from "../resolve/mod.ts";
import {
  bundleWorkspace,
  loadViteConfigPlugins,
  resolveEngine,
} from "../bundle/bundle.ts";
import type { BundleEngine } from "../bundle/bundle.ts";
import type { BundleEnv } from "../bundle/env_plugin.ts";
import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import { artifactKeyForEntry } from "../sw/paths.ts";

export interface TestCaseResult {
  readonly suite: string;
  readonly name: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly error?: string;
}

export interface TestFileReport {
  readonly file: string;
  readonly passed: number;
  readonly failed: number;
  readonly cases: ReadonlyArray<TestCaseResult>;
}

export interface TestRunOutcome {
  readonly passed: number;
  readonly failed: number;
  readonly files: ReadonlyArray<TestFileReport>;
}

interface TestEntry {
  readonly suite: string;
  readonly name: string;
  readonly fn: () => void | Promise<void>;
}

interface TestModuleShape {
  readonly __takeSuites?: unknown;
  readonly __takeHooks?: unknown;
}

function isTestModuleShape(value: unknown): value is TestModuleShape {
  return typeof value === "object" && value !== null;
}

function isSuiteTaker(value: unknown): value is () => ReadonlyArray<TestEntry> {
  return typeof value === "function";
}

function isHookTaker(value: unknown): value is () => Readonly<{
  readonly beforeEach: ReadonlyArray<() => unknown>;
  readonly afterEach: ReadonlyArray<() => unknown>;
  readonly beforeAll: ReadonlyArray<() => unknown>;
  readonly afterAll: ReadonlyArray<() => unknown>;
}> {
  return typeof value === "function";
}

function isTestPath(path: string): boolean {
  return (
    path.endsWith(".test.ts") ||
    path.endsWith(".test.js") ||
    path.endsWith(".spec.ts")
  );
}

type TestHook = (name: string, fn: () => void | Promise<void>) => void;

type LifecycleHook = (fn: () => void | Promise<void>) => void;

interface TestGlobals {
  readonly describe: (name: string, fn: () => void) => void;
  readonly test: TestHook;
  readonly it: TestHook;
  readonly beforeEach: LifecycleHook;
  readonly afterEach: LifecycleHook;
  readonly beforeAll: LifecycleHook;
  readonly afterAll: LifecycleHook;
  readonly expect: (actual: unknown) => {
    readonly toBe: (expected: unknown) => void;
    readonly toEqual: (expected: unknown) => void;
    readonly toContain: (expected: unknown) => void;
    readonly toThrow: (expected?: string | RegExp) => void;
    readonly toBeTruthy: () => void;
    readonly toBeFalsy: () => void;
  };
}

const VIRTUAL_TEST_ID = "\0vent-test";
const VIRTUAL_ENTRY_ID = "\0vent-test-entry";
/**
 * The synthesized lite entry: a plain workspace path (the linker compiles
 * paths, never `\0`-prefixed virtual ids), unlikely to collide with a
 * workspace file and visible only inside the test bundle.
 */
const LITE_TEST_ENTRY = "__vent_test_entry__.ts";

function testShimModule(): string {
  return `const suites = [];
const rootTests = [];
let currentSuite = "";
const beforeEachHooks = [];
const afterEachHooks = [];
const beforeAllHooks = [];
const afterAllHooks = [];
export const beforeEach = (fn) => { beforeEachHooks.push(fn); };
export const afterEach = (fn) => { afterEachHooks.push(fn); };
export const beforeAll = (fn) => { beforeAllHooks.push(fn); };
export const afterAll = (fn) => { afterAllHooks.push(fn); };
export const __takeHooks = () => {
  const hooks = {
    beforeEach: [...beforeEachHooks],
    afterEach: [...afterEachHooks],
    beforeAll: [...beforeAllHooks],
    afterAll: [...afterAllHooks],
  };
  beforeEachHooks.length = 0;
  afterEachHooks.length = 0;
  beforeAllHooks.length = 0;
  afterAllHooks.length = 0;
  return hooks;
};
export const __registerEntry = (suite, name, fn) => {
  if (suite === "") rootTests.push({ suite, name, fn });
  else suites.push({ suite, name, fn });
};
export const __takeSuites = () => {
  const all = [...rootTests, ...suites];
  rootTests.length = 0;
  suites.length = 0;
  return all;
};
export const describe = (name, fn) => {
  const outer = currentSuite;
  currentSuite = name;
  fn();
  currentSuite = outer;
};
const one = (name, fn) => __registerEntry(currentSuite, name, fn);
export const test = one;
export const it = one;
const fmt = (value) => {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};
const eq = (a, b) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    if (aKeys[i] !== bKeys[i]) return false;
    if (!eq(Reflect.get(a, aKeys[i] ?? ""), Reflect.get(b, bKeys[i] ?? ""))) return false;
  }
  return true;
};
export const expect = (actual) => ({
  toBe: (expected) => {
    if (!Object.is(actual, expected)) {
      throw new Error("expected " + fmt(actual) + " to be " + fmt(expected));
    }
  },
  toEqual: (expected) => {
    if (!eq(actual, expected)) {
      throw new Error("expected " + fmt(actual) + " to equal " + fmt(expected));
    }
  },
  toContain: (expected) => {
    if (typeof actual === "string" && typeof expected === "string") {
      if (!actual.includes(expected)) {
        throw new Error("expected " + fmt(actual) + " to contain " + fmt(expected));
      }
      return;
    }
    if (Array.isArray(actual)) {
      if (!actual.some((item) => eq(item, expected))) {
        throw new Error("expected " + fmt(actual) + " to contain " + fmt(expected));
      }
      return;
    }
    throw new Error("toContain supports strings and arrays");
  },
  toThrow: (expected) => {
    if (typeof actual !== "function") throw new Error("toThrow needs a function");
    let threw = null;
    try {
      actual();
    } catch (error) {
      threw = error;
    }
    if (threw === null) throw new Error("expected function to throw");
    if (expected === undefined) return;
    const message = threw instanceof Error ? threw.message : String(threw);
    if (typeof expected === "string") {
      if (!message.includes(expected)) {
        throw new Error("expected error " + fmt(message) + " to contain " + fmt(expected));
      }
    } else if (!expected.test(message)) {
      throw new Error("expected error " + fmt(message) + " to match " + String(expected));
    }
  },
  toBeTruthy: () => {
    if (!actual) throw new Error("expected " + fmt(actual) + " to be truthy");
  },
  toBeFalsy: () => {
    if (actual) throw new Error("expected " + fmt(actual) + " to be falsy");
  },
  toHaveLength: (expected) => {
    const len = actual !== null && actual !== undefined && typeof actual.length === "number" ? actual.length : undefined;
    if (len !== expected) {
      throw new Error("expected length " + fmt(expected) + ", got " + fmt(len));
    }
  },
  toBeGreaterThan: (expected) => {
    if (!(typeof actual === "number" && actual > expected)) {
      throw new Error("expected " + fmt(actual) + " > " + fmt(expected));
    }
  },
  toBeGreaterThanOrEqual: (expected) => {
    if (!(typeof actual === "number" && actual >= expected)) {
      throw new Error("expected " + fmt(actual) + " >= " + fmt(expected));
    }
  },
  toBeLessThan: (expected) => {
    if (!(typeof actual === "number" && actual < expected)) {
      throw new Error("expected " + fmt(actual) + " < " + fmt(expected));
    }
  },
  toBeLessThanOrEqual: (expected) => {
    if (!(typeof actual === "number" && actual <= expected)) {
      throw new Error("expected " + fmt(actual) + " <= " + fmt(expected));
    }
  },
});
`;
}

function testShimPlugin(entry: string): RolldownPlugin {
  // The test file exports nothing, so the chunk would export nothing and
  // the runner could not reach the shim registry. A synthetic entry wraps
  // it: side-effect import for registration plus a re-export of the drain.
  const entryJson = JSON.stringify(entry);
  return {
    name: "vent:test-shim",
    resolveId(source: string): string | null {
      if (source === VIRTUAL_ENTRY_ID) return VIRTUAL_ENTRY_ID;
      if (
        source === "vitest" ||
        source === "bun:test" ||
        source === "vent/test" ||
        source === "@jibe.run/vent/test"
      ) {
        return VIRTUAL_TEST_ID;
      }
      return null;
    },
    load(id: string): string | null {
      if (id === VIRTUAL_ENTRY_ID) {
        return `import ${entryJson};\nexport { __takeSuites, __takeHooks } from "vitest";\n`;
      }
      if (id === VIRTUAL_TEST_ID) return testShimModule();
      return null;
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Bundles each discovered test path via `bundleWorkspace` (the app build's
 * bundler, VFS/extensionless resolution, CSS/asset stubs, framework plugins,
 * and env inlining), evaluates the bundle via a `Blob` URL, and runs the
 * registered test callbacks sequentially with wall-clock timing.
 *
 * Under the lite engine the test shim cannot ride as a plugin (lite serves
 * `transform` only and refuses `resolveId`/`load`): the entry synthesizes
 * as a workspace file instead, and the shim resolves through the same
 * host-module table as any other virtual module.
 */
export async function runWorkspaceTests(
  paths: ReadonlyArray<string>,
  files: Readonly<Record<string, string>>,
  map: ImportMap,
  fetchImpl: (url: string) => Promise<string>,
  mode: "development" | "production",
  blobs?: Readonly<Record<string, Uint8Array>>,
  env?: BundleEnv,
  signal?: AbortSignal,
  virtualModules?: Readonly<Record<string, string>>,
  engine?: BundleEngine,
): Promise<TestRunOutcome> {
  const vite = await loadViteConfigPlugins(files, map, fetchImpl, mode);
  const isolated =
    typeof globalThis.crossOriginIsolated === "boolean"
      ? globalThis.crossOriginIsolated
      : undefined;
  let lite = false;
  try {
    lite = resolveEngine(engine ?? "auto", isolated) === "lite";
  } catch {
    lite = false;
  }
  const reports: Array<TestFileReport> = [];
  let passed = 0;
  let failed = 0;
  for (const file of [...paths].sort().filter(isTestPath)) {
    const cases: Array<TestCaseResult> = [];
    let filePassed = 0;
    let fileFailed = 0;
    try {
      const bundled = lite
        ? await bundleWorkspace({
            entries: { test: LITE_TEST_ENTRY },
            files: {
              ...files,
              [LITE_TEST_ENTRY]: `import ${JSON.stringify(file)};\nexport { __takeSuites, __takeHooks } from "vitest";\n`,
            },
            ...(blobs === undefined ? {} : { blobs }),
            map,
            plugins: [...vite.plugins],
            fetch: fetchImpl,
            env: env ?? { mode, values: {} },
            virtualModules: {
              vitest: testShimModule(),
              "bun:test": testShimModule(),
              "vent/test": testShimModule(),
              "@jibe.run/vent/test": testShimModule(),
              ...virtualModules,
            },
            engine: "lite",
          })
        : await bundleWorkspace({
            entries: { test: VIRTUAL_ENTRY_ID },
            files,
            ...(blobs === undefined ? {} : { blobs }),
            map,
            plugins: [testShimPlugin(file), ...vite.plugins],
            fetch: fetchImpl,
            env: env ?? { mode, values: {} },
            ...(virtualModules === undefined ? {} : { virtualModules }),
            ...(engine === undefined ? {} : { engine }),
          });
      const raw = bundled.artifacts[artifactKeyForEntry("test")];
      if (raw === undefined) {
        const first =
          bundled.diagnostics[0]?.message ?? `${file}: bundle produced no code`;
        throw new Error(first);
      }
      // The lite entry names its siblings by served `/dist/` URL, which a
      // blob-URL evaluation cannot fetch (no service worker answers it):
      // remap every sibling artifact the bundle emitted to a blob URL
      // minted from its bytes, transitively, before evaluating the entry.
      const siblingBlobs = new Map<string, string>();
      if (lite) {
        for (const [name, bytes] of Object.entries(bundled.artifacts)) {
          if (!name.startsWith("dist/_mod/")) continue;
          siblingBlobs.set(
            `/${name}`,
            URL.createObjectURL(new Blob([bytes], { type: "text/javascript" })),
          );
        }
      }
      let code = raw;
      if (siblingBlobs.size > 0) {
        const rewritten: Record<string, string> = {};
        for (const [name, bytes] of Object.entries(bundled.artifacts)) {
          let out = bytes;
          for (const [served, blob] of siblingBlobs) {
            if (out.includes(served)) out = out.split(served).join(blob);
          }
          rewritten[name] = out;
        }
        code = rewritten[artifactKeyForEntry("test")] ?? raw;
      }
      const url = URL.createObjectURL(
        new Blob([code], { type: "text/javascript" }),
      );
      try {
        // The entry is bundle output minted as a Blob URL at runtime: no
        // static import can name it, so the shape below is narrowed, not cast.
        const loaded: unknown = await import(url);
        const exposed: TestModuleShape = isTestModuleShape(loaded)
          ? loaded
          : {};
        const suiteTaker = exposed.__takeSuites;
        const take = isSuiteTaker(suiteTaker) ? suiteTaker : null;
        const hookTaker = exposed.__takeHooks;
        const takeHooks = isHookTaker(hookTaker) ? hookTaker : null;
        const entries: ReadonlyArray<TestEntry> = take === null ? [] : take();
        const hooks =
          takeHooks === null
            ? { beforeEach: [], afterEach: [], beforeAll: [], afterAll: [] }
            : takeHooks();
        // A failing `beforeAll` fails the whole file with one `bundle`-style
        // entry: no case ran, so there is no per-case slot to hang it on.
        try {
          for (const hook of hooks.beforeAll) await hook();
        } catch (error) {
          throw new Error(`beforeAll: ${errorMessage(error)}`);
        }
        try {
          for (const entry of entries) {
            // A cancelled task stops at the next case boundary instead of
            // running the remaining suite into a task the caller abandoned.
            if (signal?.aborted === true) {
              throw new Error("task cancelled");
            }
            const started = performance.now();
            try {
              for (const hook of hooks.beforeEach) await hook();
              // A hung case fails at 10s instead of hanging the task: race
              // the case against a timer (and the abort signal, so cancel
              // settles without waiting out the timeout).
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                  reject(new Error("test timed out after 10000ms"));
                }, 10_000);
                const onAbort = (): void => {
                  clearTimeout(timer);
                  reject(new Error("task cancelled"));
                };
                signal?.addEventListener("abort", onAbort, { once: true });
                void Promise.resolve()
                  .then(() => entry.fn())
                  .then(
                    () => {
                      clearTimeout(timer);
                      signal?.removeEventListener("abort", onAbort);
                      resolve();
                    },
                    (error: unknown) => {
                      clearTimeout(timer);
                      signal?.removeEventListener("abort", onAbort);
                      reject(error);
                    },
                  );
              });
              const durationMs = performance.now() - started;
              cases.push({
                suite: entry.suite,
                name: entry.name,
                passed: true,
                durationMs,
              });
              filePassed += 1;
            } catch (error) {
              const durationMs = performance.now() - started;
              cases.push({
                suite: entry.suite,
                name: entry.name,
                passed: false,
                durationMs,
                error: errorMessage(error),
              });
              fileFailed += 1;
            } finally {
              for (const hook of hooks.afterEach) {
                try {
                  await hook();
                } catch {
                  /* a failing afterEach must not mask the case outcome */
                }
              }
            }
          }
        } finally {
          for (const hook of hooks.afterAll) {
            try {
              await hook();
            } catch {
              /* a failing afterAll must not mask the case outcomes */
            }
          }
        }
      } finally {
        URL.revokeObjectURL(url);
        for (const blob of siblingBlobs.values()) URL.revokeObjectURL(blob);
      }
    } catch (error) {
      cases.push({
        suite: "",
        name: `${file} bundle`,
        passed: false,
        durationMs: 0,
        error: errorMessage(error),
      });
      fileFailed += 1;
    }
    passed += filePassed;
    failed += fileFailed;
    reports.push({ file, passed: filePassed, failed: fileFailed, cases });
  }
  return { passed, failed, files: reports };
}

export type { TestGlobals };
