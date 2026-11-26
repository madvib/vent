// packages/vent/tests/virtual_modules.test.ts — host-injected runtime modules.
//
// Given a workspace whose app and test import a host-provided bare specifier,
// When built and tested through `ventClient`, Then both the bundle and the
// test run resolve the module in-memory with zero network fetches.
import { test } from "bun:test";
import { ventClient } from "../src/page/client.ts";
import { fromMemorySource } from "../src/opfs/opfs.ts";

const BRIDGE = "@host/bridge";
const BRIDGE_SOURCE = `export const greet = (n) => \`hi \${n}\`;\n`;

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(
      `${what}: expected ${String(expected)}, got ${String(actual)}`,
    );
  }
}

function workspace() {
  return fromMemorySource({
    "package.json": JSON.stringify({ dependencies: {} }),
    "src/main.ts": `import { greet } from "${BRIDGE}";\nconsole.log(greet("ada"));\n`,
    "src/app.test.ts": `import { describe, test, expect } from "vitest";\nimport { greet } from "${BRIDGE}";\ndescribe("bridge", () => {\n  test("greets", () => {\n    expect(greet("ada")).toBe("hi ada");\n  });\n});\n`,
  });
}

test("host modules bundle and test with zero network fetches", async () => {
  let fetches = 0;
  const client = ventClient({
    storage: "memory",
    engine: "lite",
    virtualModules: { [BRIDGE]: BRIDGE_SOURCE },
    source: workspace(),
    fetch: () => {
      fetches += 1;
      return Promise.reject(new Error("network forbidden"));
    },
  });
  await client.ready;
  await client.rebuild();
  const diagnostics = await client.diagQuery({});
  const errors = diagnostics.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (errors.length > 0) {
    throw new Error(
      `expected zero error diagnostics, got: ${JSON.stringify(errors)}`,
    );
  }
  equal(fetches, 0, "registry fetches");
  const outcome = await client.testRun({});
  equal(outcome.failed, 0, "failed cases");
  equal(outcome.passed, 1, "passed cases");
});
