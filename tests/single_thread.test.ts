// packages/vent/tests/single_thread.test.ts — single-threaded bundler tests.
// Linking behavior: reference emission, refusal contracts, linearity and
// cycle handling. Framework compilation itself (real presets + refresh) is
// proven by the browser embed-hmr suite, not here.
import { test } from "bun:test";
import type { Diagnostic } from "../src/bundle/compatibility.ts";
import {
  bundleEntrySingleThreaded,
  compileWorkspaceModules,
  inlineModuleClosure,
  type SingleThreadBundleContext,
} from "../src/bundle/single_thread.ts";

function contains(haystack: string, needle: string, what: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(`Expected ${what} to contain ${needle}:\n${haystack}`);
  }
}

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${what} to be ${String(expected)}, got ${String(actual)}`,
    );
  }
}

function linkerContext(
  entry: string,
  files: Record<string, string>,
  diagnostics: Array<Diagnostic>,
  jobUnresolved: Array<string>,
  onRefused: () => void,
): SingleThreadBundleContext {
  return {
    entry,
    files,
    userPlugins: [],
    envTransform: () => null,
    resolveRegistryId: () => Promise.resolve(null),
    scopeCss: (css: string) => css,
    resolveRelative: (
      spec: string,
      importer: string | undefined,
    ): string | null => {
      if (!spec.startsWith(".")) return null;
      const base = (importer ?? "").split("/");
      base.pop();
      for (const part of spec.split("/")) {
        if (part === "." || part === "") continue;
        else if (part === "..") base.pop();
        else base.push(part);
      }
      return base.join("/");
    },
    pickStub: (
      all: Readonly<Record<string, string>>,
      candidate: string,
    ): string | null => (Object.hasOwn(all, candidate) ? candidate : null),
    base64Encode: (bytes: Uint8Array): string =>
      Buffer.from(bytes).toString("base64"),
    mode: "development",
    diagnostics,
    jobUnresolved,
    onRefused,
  };
}

test("virtual modules resolve from context before workspace paths", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const code = await bundleEntrySingleThreaded({
    entry: "src/main.ts",
    files: {
      "src/main.ts": `import { answer } from "@demo/virtual";\nconsole.log(answer);\n`,
    },
    userPlugins: [],
    envTransform: () => null,
    resolveRegistryId: () => Promise.resolve(null),
    scopeCss: (css) => css,
    resolveRelative: () => null,
    pickStub: () => null,
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    mode: "development",
    diagnostics,
    jobUnresolved,
    onRefused: () => undefined,
    virtualModules: { "@demo/virtual": `export const answer = 42;\n` },
  });
  contains(code, "data:text/javascript;base64,", "data url module");
  contains(code, 'from "data:text/javascript;base64,', "rewritten import");
  equal(jobUnresolved.length, 0, "unresolved count");
});

test("linker rewrites minified imports without inter-keyword spaces", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const code = await bundleEntrySingleThreaded({
    entry: "src/main.ts",
    files: {
      // Registry builds minify to `import{…}from"…"` (no spaces): the old
      // `\s+from\s+` scan skipped them, leaving bare specifiers that fail
      // under data-URL import.
      "src/main.ts": `import{walk as t}from"zimmerframe";\nconsole.log(t);\n`,
    },
    userPlugins: [],
    envTransform: () => null,
    resolveRegistryId: (source) =>
      Promise.resolve(
        source === "zimmerframe" ? "https://example.com/zimmerframe.js" : null,
      ),
    scopeCss: (css) => css,
    resolveRelative: () => null,
    pickStub: () => null,
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    mode: "development",
    diagnostics,
    jobUnresolved,
    onRefused: () => undefined,
  });
  contains(
    code,
    'from"https://example.com/zimmerframe.js"',
    "rewritten bare import",
  );
  equal(jobUnresolved.length, 0, "unresolved count");
});

test("linker refuses workspace-relative imports with no local target", async () => {
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  let refused = false;
  let message = "";
  try {
    await bundleEntrySingleThreaded({
      entry: "src/main.js",
      files: {
        "src/main.js": `import App from "./App.svelte";\nconsole.log(App);\n`,
      },
      userPlugins: [],
      envTransform: () => null,
      resolveRegistryId: () => Promise.resolve(null),
      scopeCss: (css) => css,
      resolveRelative: (spec, importer) => {
        if (!spec.startsWith(".")) return null;
        const base = (importer ?? "").split("/");
        base.pop();
        for (const part of spec.split("/")) {
          if (part === "." || part === "") continue;
          else if (part === "..") base.pop();
          else base.push(part);
        }
        return base.join("/");
      },
      pickStub: (files, candidate) =>
        Object.hasOwn(files, candidate) ? candidate : null,
      base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
      mode: "development",
      diagnostics,
      jobUnresolved,
      onRefused: () => {
        refused = true;
      },
    });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  // A verbatim passthrough would bundle clean and fail in the child realm;
  // the refusal surfaces at bundle time with the importing module named.
  equal(refused, true, "refused flag");
  equal(message.includes("./App.svelte"), true, "error names the specifier");
  equal(diagnostics.length, 1, "diagnostic count");
  equal(diagnostics[0]?.code, "resolve-error", "diagnostic code");
});

test("linker rewrites workspace-local imports to served module URLs", async () => {
  // Sibling of the virtual-module pin above: virtual leaves stay inlined
  // (data URLs), but workspace-local imports link by reference — each
  // module compiles once and importers name its `/dist/_mod/…` URL.
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/main.ts",
      {
        "src/main.ts": `import { answer } from "./answer.ts";\nconsole.log(answer);\n`,
        "src/answer.ts": `export const answer = 42;\n`,
      },
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const main = graph.modules["src/main.ts"] ?? "";
  const childUrl = graph.urls["src/answer.ts"] ?? "";
  equal(childUrl.startsWith("/dist/_mod/"), true, "child served URL");
  contains(main, childUrl, "rewritten local import");
  equal(main.includes("data:text/javascript"), false, "no inlined child");
  equal(diagnostics.length, 0, "diagnostic count");
  equal(jobUnresolved.length, 0, "unresolved count");
});

test("linker output is linear in chain depth", async () => {
  // 600-deep chain: inlining pasted every suffix into every importer
  // (exponential bytes, OOM at pixi depth). Reference linking emits each
  // module once; output stays within an order of input.
  const files: Record<string, string> = {};
  for (let i = 0; i < 600; i += 1) {
    const next = i + 1;
    files[`src/m${i}.ts`] =
      next < 600
        ? `import { v${next} } from "./m${next}.ts";\nexport const v${i} = v${next} + 1;\n`
        : `export const v${i} = 0;\n`;
  }
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/m0.ts",
      files,
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const inputBytes = Object.values(files).join("").length;
  const outputBytes = Object.values(graph.modules).join("").length;
  equal(
    outputBytes < inputBytes * 10,
    true,
    `linear output: ${outputBytes} < ${inputBytes * 10}`,
  );
  equal(diagnostics.length, 0, "diagnostic count");
  equal(jobUnresolved.length, 0, "unresolved count");
}, 30_000);

test("linker deduplicates diamond dependencies", async () => {
  // 1 index → 100 mids → 1 shared leaf: inlining pasted the leaf 100×.
  // Reference linking emits the leaf once; every mid names its URL.
  const files: Record<string, string> = {
    "src/index.ts": `import "./mid0.ts";\nconsole.log("idx");\n`,
    "src/shared.ts": `export const sharedLeafMarker = "leaf-bytes-0123456789";\n`,
  };
  for (let i = 0; i < 100; i += 1) {
    files[`src/mid${i}.ts`] =
      `import { sharedLeafMarker } from "./shared.ts";\nconsole.log(sharedLeafMarker);\n` +
      (i === 0 ? "" : `import "./mid${i - 1}.ts";\n`);
  }
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/index.ts",
      files,
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const joined = Object.values(graph.modules).join("\n");
  const occurrences = joined.split("leaf-bytes-0123456789").length - 1;
  equal(occurrences, 1, "shared leaf bytes appear once");
  const leafUrl = graph.urls["src/shared.ts"] ?? "";
  equal(leafUrl.startsWith("/dist/_mod/"), true, "leaf served URL");
  contains(graph.modules["src/mid50.ts"] ?? "", leafUrl, "mid references leaf");
  equal(diagnostics.length, 0, "diagnostic count");
  equal(jobUnresolved.length, 0, "unresolved count");
});

test("linker links import cycles by reference", async () => {
  // `a ↔ b`: a data-URL cycle member's URL cannot exist until its own
  // rewrite completes (the svelte-compiler hang class). Reference URLs
  // are names, not bytes, so cycles link without detection code.
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/a.ts",
      {
        "src/a.ts": `import { b } from "./b.ts";\nexport const a = "a:" + b;\n`,
        "src/b.ts": `import { a } from "./a.ts";\nexport const b = "b";\nconsole.log(a);\n`,
      },
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const urlA = graph.urls["src/a.ts"] ?? "";
  const urlB = graph.urls["src/b.ts"] ?? "";
  contains(graph.modules["src/a.ts"] ?? "", urlB, "a references b");
  contains(graph.modules["src/b.ts"] ?? "", urlA, "b references a");
  equal(diagnostics.length, 0, "diagnostic count");
  equal(jobUnresolved.length, 0, "unresolved count");
});
test("inline closure produces self-contained modules for the update client", async () => {
  // The update client imports `_hmr/` artifacts as data URLs in an
  // uncontrolled child: every `_mod/` reference inlines recursively, so
  // the output carries no fetchable specifier.
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/main.ts",
      {
        "src/main.ts": `import { left } from "./left.ts";\nconsole.log(left);\n`,
        "src/left.ts": `import { shared } from "./shared.ts";\nexport const left = "L" + shared;\n`,
        "src/shared.ts": `export const shared = "S";\n`,
      },
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const base64Encode = (bytes: Uint8Array): string =>
    Buffer.from(bytes).toString("base64");
  const inlined = inlineModuleClosure(graph, "src/main.ts", base64Encode);
  equal(inlined.includes("/dist/_mod/"), false, "no module references");
  contains(inlined, "data:text/javascript;base64,", "inlined closure");
  contains(inlined, "L", "transitive bytes present");
  equal(diagnostics.length, 0, "diagnostic count");
  equal(jobUnresolved.length, 0, "unresolved count");
});

test("inline closure refuses import cycles", async () => {
  // A cycle has no finite inline form: the bundler catches this and drops
  // hot-apply for the build (remount fallback), instead of hanging.
  const diagnostics: Array<Diagnostic> = [];
  const jobUnresolved: Array<string> = [];
  const graph = await compileWorkspaceModules(
    linkerContext(
      "src/a.ts",
      {
        "src/a.ts": `import { b } from "./b.ts";\nexport const a = "a";\nconsole.log(b);\n`,
        "src/b.ts": `import { a } from "./a.ts";\nexport const b = "b";\nconsole.log(a);\n`,
      },
      diagnostics,
      jobUnresolved,
      () => undefined,
    ),
  );
  const base64Encode = (bytes: Uint8Array): string =>
    Buffer.from(bytes).toString("base64");
  let message = "";
  try {
    inlineModuleClosure(graph, "src/a.ts", base64Encode);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  equal(message.includes("cycle"), true, "names the cycle");
});
