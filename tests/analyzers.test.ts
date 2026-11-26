import { describe, expect, it } from "bun:test";
import {
  fromMemorySource,
  type Diagnostic,
  type WorkspaceAnalyzer,
} from "../src/mod.ts";
import { ventClient } from "../src/page/client.ts";

describe("composed Vent diagnostic pipeline", () => {
  it("runs registered WorkspaceAnalyzers on rebuild and diagnoseBuffer, replaces stale findings, and surfaces in vent_diag", async () => {
    const client = ventClient({
      storage: "memory",
      bundler: "off",
      source: fromMemorySource({
        "index.html": `<div id="app"></div>`,
        "src/App.tsx": `export const App = () => <div class="text-lg">Hi</div>;\n`,
      }),
    });
    await client.ready;

    let callCount = 0;
    const analyzer: WorkspaceAnalyzer = {
      name: "mock-spin",
      async analyze(ctx) {
        callCount += 1;
        const targets =
          ctx.path !== undefined
            ? [ctx.path]
            : (await ctx.listPaths()).filter((p) => p.endsWith(".tsx"));
        const out: Array<Diagnostic> = [];
        for (const path of targets) {
          const text = await ctx.readText(path);
          if (text === undefined) continue;
          const idx = text.indexOf("text-lg");
          if (idx >= 0) {
            out.push({
              path,
              severity: "error",
              code: "spin/closed-vocabulary",
              message:
                "`text-lg` is not in the vocabulary. Did you mean `type-lead`?",
              remediation: "Use `type-lead` instead.",
              source: "mock-spin",
              line: 1,
              column: idx + 1,
              from: idx,
              to: idx + "text-lg".length,
              fix: {
                from: idx,
                to: idx + "text-lg".length,
                insert: "type-lead",
              },
            });
          }
        }
        return out;
      },
    };

    const unregister = client.registerAnalyzer(analyzer);
    await client.rebuild({ silent: true });
    expect(callCount).toBe(1);

    const firstDiag = await client.diagQuery({});
    const list1 = [...firstDiag.diagnostics];
    expect(list1).toHaveLength(1);
    expect(list1[0]?.code).toBe("spin/closed-vocabulary");
    expect(list1[0]?.source).toBe("mock-spin");
    expect(list1[0]?.line).toBe(1);
    expect(list1[0]?.fix?.insert).toBe("type-lead");

    // Unsaved buffer edit fixes text-lg -> replaces stale finding without duplicates
    await client.diagnoseBuffer({
      path: "src/App.tsx",
      text: `export const App = () => <div class="type-lead">Hi</div>;\n`,
    });
    const afterFix = await client.diagQuery({});
    expect(afterFix.diagnostics).toHaveLength(0);

    // Direct diagIngress({ replace }) atomically swaps per (source, path)
    await client.diagIngress({
      diagnostics: [
        {
          path: "src/App.tsx",
          severity: "warn",
          code: "ext/1",
          message: "first",
          source: "ext",
        },
      ],
    });
    await client.diagIngress({
      replace: { source: "ext", path: "src/App.tsx" },
      diagnostics: [
        {
          path: "src/App.tsx",
          severity: "warn",
          code: "ext/2",
          message: "second",
          source: "ext",
        },
      ],
    });
    const afterIngress = await client.diagQuery({});
    expect(afterIngress.diagnostics.map((d) => d.code)).toEqual(["ext/2"]);

    unregister();
  });
});
