import { test } from "bun:test";
import { classifySpecifier } from "../src/bundle/compatibility.ts";
import {
  probePackageSpec,
  probeWorkspaceCompatibility,
} from "../src/bundle/probe.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

test("relative workspace imports are allowed", () => {
  const verdict = classifySpecifier("./utils.ts", "src/App.tsx");
  equal(verdict.kind, "allowed");
});

test("root-relative workspace imports are allowed", () => {
  const verdict = classifySpecifier("/src/main.ts", "src/App.tsx");
  equal(verdict.kind, "allowed");
});

test("registry URLs are allowed", () => {
  const verdict = classifySpecifier(
    "https://esm.sh/valibot@1.5.0",
    "src/App.tsx",
  );
  equal(verdict.kind, "allowed");
});

test("node:path shims to the esm.sh node build", () => {
  const verdict = classifySpecifier("node:path", "src/app.ts");
  if (verdict.kind !== "polyfill") {
    throw new Error(`Expected polyfill, got ${verdict.kind}`);
  }
  equal(verdict.url, "https://esm.sh/node/path.mjs");
});

test("bare path imports shim to the esm.sh node build", () => {
  const verdict = classifySpecifier("path", "https://esm.sh/some-pkg@1.0.0");
  if (verdict.kind !== "polyfill") {
    throw new Error(`Expected polyfill, got ${verdict.kind}`);
  }
  equal(verdict.url, "https://esm.sh/node/path.mjs");
});

test("node:querystring shims to the esm.sh node build", () => {
  for (const spec of [
    "node:querystring",
    "querystring",
    "/node/querystring.mjs",
  ]) {
    const verdict = classifySpecifier(spec, "https://esm.sh/unplugin@3.4.0");
    if (verdict.kind !== "polyfill") {
      throw new Error(`Expected ${spec} polyfill, got ${verdict.kind}`);
    }
    equal(verdict.url, "https://esm.sh/node/querystring.mjs");
  }
});

test("node:fs shims to the workspace-sandboxed VFS", () => {
  for (const spec of ["node:fs", "fs"]) {
    const verdict = classifySpecifier(spec, "src/app.ts");
    if (verdict.kind !== "polyfill") {
      throw new Error(`Expected ${spec} polyfill, got ${verdict.kind}`);
    }
    equal(verdict.url, "vent://vfs/node:fs");
  }
});

test("node:fs/promises shims to the workspace-sandboxed VFS", () => {
  const verdict = classifySpecifier("node:fs/promises", "src/app.ts");
  if (verdict.kind !== "polyfill") {
    throw new Error(`Expected polyfill, got ${verdict.kind}`);
  }
  equal(verdict.url, "vent://vfs/node:fs/promises");
});

test("esm.sh node fs spellings shim to the workspace VFS", () => {
  const fsVerdict = classifySpecifier("/node/fs.mjs", "src/app.ts");
  if (fsVerdict.kind !== "polyfill") {
    throw new Error(`Expected polyfill, got ${fsVerdict.kind}`);
  }
  equal(fsVerdict.url, "vent://vfs/node:fs");
  const promisesVerdict = classifySpecifier(
    "/node/fs/promises.mjs",
    "src/app.ts",
  );
  if (promisesVerdict.kind !== "polyfill") {
    throw new Error(`Expected polyfill, got ${promisesVerdict.kind}`);
  }
  equal(promisesVerdict.url, "vent://vfs/node:fs/promises");
});

test("process shims to the local inert build", () => {
  for (const spec of ["node:process", "process", "/node/process.mjs"]) {
    const verdict = classifySpecifier(spec, "src/app.ts");
    if (verdict.kind !== "polyfill") {
      throw new Error(`Expected ${spec} polyfill, got ${verdict.kind}`);
    }
    equal(verdict.url, "vent://node/process");
  }
});

test("bare net refuses identically to node: prefixed escapes", () => {
  for (const spec of ["net", "child_process"]) {
    const verdict = classifySpecifier(spec, "src/app.ts");
    if (verdict.kind !== "refused") {
      throw new Error(`Expected ${spec} to refuse, got ${verdict.kind}`);
    }
    equal(verdict.diagnostic.code, "unsupported-node-builtin");
  }
});

test("electron refuses as a native addon", () => {
  const verdict = classifySpecifier("electron", "src/app.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-native-addon");
});

test("node:crypto refuses as host-bound builtin", () => {
  const verdict = classifySpecifier("node:crypto", "src/auth.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-node-builtin");
});

test("node:http refuses as host-bound builtin", () => {
  const verdict = classifySpecifier("node:http", "src/server.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-node-builtin");
});

test("node:os refuses as host-bound builtin", () => {
  const verdict = classifySpecifier("node:os", "src/env.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-node-builtin");
});

test("node:vm refuses as host-bound builtin", () => {
  const verdict = classifySpecifier("node:vm", "src/run.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-node-builtin");
});

test("probePackageSpec returns seam with vfs-sandbox for workspace node:fs", () => {
  const probe = probePackageSpec({
    spec: "node:fs",
    name: "node:fs",
    version: null,
    map: { imports: { "node:fs": "vent://vfs/node:fs" } },
    missing: [],
    entryText: 'export const readFileSync = () => "";',
  });
  equal(probe.status, "seam");
  const kinds = probe.seams.map((seam) => seam.kind);
  if (!kinds.includes("vfs-sandbox")) {
    throw new Error(`Expected a vfs-sandbox seam, got ${kinds.join(",")}`);
  }
});

test("lightningcss refuses as a native addon", () => {
  const verdict = classifySpecifier("lightningcss", "src/style.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-native-addon");
});

test("fsevents refuses as a native addon", () => {
  const verdict = classifySpecifier("fsevents", "src/watch.ts");
  if (verdict.kind !== "refused") {
    throw new Error(`Expected refused, got ${verdict.kind}`);
  }
  equal(verdict.diagnostic.code, "unsupported-native-addon");
});

test("probePackageSpec returns supported for pure ESM", () => {
  const probe = probePackageSpec({
    spec: "valibot@1.0.0",
    name: "valibot",
    version: "1.0.0",
    map: { imports: { valibot: "https://esm.sh/valibot@1.0.0" } },
    missing: [],
    entryText: "export const object = () => ({});",
  });
  equal(probe.status, "supported");
  equal(probe.seams.length, 0);
});

test("probePackageSpec returns seam with node-polyfill", () => {
  const probe = probePackageSpec({
    spec: "path-browserify@1.0.1",
    name: "node:path",
    version: null,
    map: {
      imports: { "node:path": "https://esm.sh/node/path.mjs" },
    },
    missing: [],
    entryText: 'export const join = () => "";',
  });
  equal(probe.status, "seam");
  const kinds = probe.seams.map((seam) => seam.kind);
  if (!kinds.includes("node-polyfill")) {
    throw new Error(`Expected a node-polyfill seam, got ${kinds.join(",")}`);
  }
});

test("probePackageSpec returns seam with cjs-interop", () => {
  const probe = probePackageSpec({
    spec: "is-even@1.0.0",
    name: "is-even",
    version: "1.0.0",
    map: { imports: { "is-even": "https://esm.sh/is-even@1.0.0" } },
    missing: [],
    entryText: "var isEven = (module.exports = (n) => n % 2 === 0);",
  });
  equal(probe.status, "seam");
  const kinds = probe.seams.map((seam) => seam.kind);
  if (!kinds.includes("cjs-interop")) {
    throw new Error(`Expected a cjs-interop seam, got ${kinds.join(",")}`);
  }
});

test("probePackageSpec refuses node:crypto with remediation", () => {
  const probe = probePackageSpec({
    spec: "node:crypto",
    name: "node:crypto",
    version: null,
    map: { imports: {} },
    missing: [],
    entryText: "",
  });
  equal(probe.status, "refused");
  equal(probe.diagnostics[0]?.code, "unsupported-node-builtin");
  if (
    probe.diagnostics[0]?.remediation === undefined ||
    !probe.diagnostics[0]?.remediation.includes("Web Platform")
  ) {
    throw new Error("Expected a Web Platform remediation hint");
  }
});

test("probePackageSpec refuses lightningcss as native addon", () => {
  const probe = probePackageSpec({
    spec: "lightningcss@1.0.0",
    name: "lightningcss",
    version: "1.0.0",
    map: { imports: {} },
    missing: [],
    entryText: "",
  });
  equal(probe.status, "refused");
  equal(probe.diagnostics[0]?.code, "unsupported-native-addon");
});

test("probePackageSpec refuses unresolved specs with resolve-error", () => {
  const probe = probePackageSpec({
    spec: "nope-missing@9.9.9",
    name: "nope-missing",
    version: null,
    map: { imports: {} },
    missing: ["nope-missing@9.9.9"],
    entryText: "",
  });
  equal(probe.status, "refused");
  equal(probe.diagnostics[0]?.code, "resolve-error");
  if (
    probe.diagnostics[0]?.remediation === undefined ||
    !probe.diagnostics[0]?.remediation.includes("browser-resolvable")
  ) {
    throw new Error("Expected a browser-resolvable remediation hint");
  }
});

test("workspace probe refuses files without an entry", () => {
  const probe = probeWorkspaceCompatibility({
    "main.go": "package main\n",
    "README.md": "a Go-only tree",
  });
  equal(probe.status, "refused");
  equal(probe.diagnostics[0]?.code, "missing-entry");
});

test("workspace probe leaves an empty workspace unstarted", () => {
  const probe = probeWorkspaceCompatibility({});
  equal(probe.status, "supported");
  equal(probe.diagnostics.length, 0);
});

test("workspace probe refuses npm: range aliases", () => {
  const probe = probeWorkspaceCompatibility({
    "package.json": JSON.stringify({
      dependencies: { "@trpc/client": "npm:@trpc/client" },
    }),
    "src/main.ts": "export const x = 1;\n",
  });
  equal(probe.status, "refused");
  if (!probe.diagnostics.some((d) => d.code === "unsupported-range")) {
    throw new Error("Expected an unsupported-range diagnostic");
  }
});
