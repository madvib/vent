// packages/vent/tests/support_matrix.test.ts — matrix enforcement.
// Given the support matrix, When checked, Then every supported row names
// a proof file that exists, every refused code is a real DiagnosticCode,
// and every shim/builtin/native key has a row — so new capabilities
// cannot land without matrix coverage.
import { test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SUPPORT_MATRIX,
  VENT_RUNTIME_GUIDE,
} from "../src/bundle/support_matrix.ts";
import {
  DIAGNOSTIC_CODES,
  NATIVE_ONLY_KEYS,
  POLYFILLABLE_KEYS,
  REFUSED_BUILTIN_KEYS,
} from "../src/bundle/compatibility.ts";
import type { DiagnosticCode } from "../src/bundle/compatibility.ts";

const PKG_ROOT = new URL("../", import.meta.url).pathname;
const MONOREPO_ROOT = new URL("../../../", import.meta.url).pathname;
const IN_MONOREPO = existsSync(join(MONOREPO_ROOT, "packages/vent/package.json"));

const proofExists = (proof: string): boolean => {
  if (proof.startsWith("packages/vent/")) {
    return existsSync(join(PKG_ROOT, proof.slice("packages/vent/".length)));
  }
  if (existsSync(join(PKG_ROOT, proof))) return true;
  if (IN_MONOREPO) return existsSync(join(MONOREPO_ROOT, proof));
  // External monorepo browser harness proofs are verified in the host repo.
  return proof.startsWith("tests/");
};

const CODES: ReadonlyArray<DiagnosticCode> = [
  "unsupported-node-builtin",
  "unsupported-native-addon",
  "unsupported-server-plugin",
  "secret-env",
  "uninlined-env",
  "resolve-error",
  "missing-entry",
  "bundle-error",
  "plugin-warning",
];

test("every supported row names a proof file that exists", () => {
  const missing: Array<string> = [];
  for (const row of SUPPORT_MATRIX) {
    if (row.status !== "supported") continue;
    if (!proofExists(row.proof))
      missing.push(`${row.feature} -> ${row.proof}`);
  }
  if (missing.length > 0)
    throw new Error(`missing proof files: ${missing.join("; ")}`);
});

test("every refused row names a real DiagnosticCode", () => {
  const bad: Array<string> = [];
  for (const row of SUPPORT_MATRIX) {
    if (row.status !== "refused") continue;
    if (!CODES.some((code) => code === row.proof))
      bad.push(`${row.feature} -> ${row.proof}`);
  }
  if (bad.length > 0) throw new Error(`unknown codes: ${bad.join("; ")}`);
});

test("every shim key has a supported matrix row", () => {
  const features = SUPPORT_MATRIX.map((row) => row.feature);
  const missing = POLYFILLABLE_KEYS.filter(
    (key) => !features.some((f) => f.includes(key)),
  );
  if (missing.length > 0)
    throw new Error(`shims without rows: ${missing.join(",")}`);
});

test("every refused builtin and native entry has a refused row", () => {
  const features = SUPPORT_MATRIX.map((row) => row.feature);
  const missingBuiltin = REFUSED_BUILTIN_KEYS.filter(
    (key) => !features.some((f) => f.includes(key)),
  );
  const missingNative = NATIVE_ONLY_KEYS.filter(
    (key) => !features.some((f) => f.includes(key)),
  );
  const missing = [...missingBuiltin, ...missingNative];
  if (missing.length > 0)
    throw new Error(`refusals without rows: ${missing.join(",")}`);
});

test("README.md stays in sync with runtime guide, builtins, native addons, and diagnostic codes", () => {
  const readmePath = join(PKG_ROOT, "README.md");
  if (!existsSync(readmePath)) {
    throw new Error("missing README.md");
  }
  const readme = readFileSync(readmePath, "utf8");
  const requiredTokens: ReadonlyArray<string> = [
    ...POLYFILLABLE_KEYS,
    ...REFUSED_BUILTIN_KEYS,
    ...NATIVE_ONLY_KEYS,
    ...DIAGNOSTIC_CODES,
    ...VENT_RUNTIME_GUIDE.devServer.entryOrder,
    ...VENT_RUNTIME_GUIDE.pluginContract.honoredHooks,
    ...VENT_RUNTIME_GUIDE.pluginContract.refusedHooks,
  ];
  const missing = requiredTokens.filter((token) => !readme.includes(token));
  if (missing.length > 0) {
    throw new Error(
      `packages/vent/README.md is missing tokens: ${missing.join(", ")}`,
    );
  }
});
