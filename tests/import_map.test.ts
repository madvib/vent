import { test } from "bun:test";
import { normalizeImportTargets } from "../src/bundle/bundle.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

const FILES: Readonly<Record<string, string>> = {
  "src/process-shim.ts": "export const env = {};\n",
};

test("a root-relative target naming a workspace file becomes that file's key", () => {
  const imports = normalizeImportTargets(
    { process: "/src/process-shim.ts" },
    FILES,
  );
  equal(imports["process"], "src/process-shim.ts");
});

test("a target naming no workspace file keeps its URL shape", () => {
  const imports = normalizeImportTargets(
    { process: "/vendor/process.ts" },
    FILES,
  );
  equal(imports["process"], "/vendor/process.ts");
});

test("URL and bare targets pass through unchanged", () => {
  const imports = normalizeImportTargets(
    {
      solid: "https://esm.sh/solid-js@1.9.17",
      "solid-js": "https://esm.sh/solid-js@1.9.17",
      local: "some-package",
    },
    FILES,
  );
  equal(imports["solid"], "https://esm.sh/solid-js@1.9.17");
  equal(imports["local"], "some-package");
});

test("non-string entries are dropped", () => {
  const imports = normalizeImportTargets(
    { good: "/src/process-shim.ts", bad: 3, worse: null },
    FILES,
  );
  equal(Object.keys(imports).join(","), "good");
});
