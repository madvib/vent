// packages/vent/tests/contract.test.ts — contract binding.
// Given a recording stub VentPageClient, When every procedure is called
// through `createVentContractClient`, Then each delegates input-through and
// output-back exactly once.
import { test } from "bun:test";
import { createVentContractClient } from "../src/contract/router.ts";
import { ventContract } from "../src/contract/contract.ts";
import type { VentProcedureName } from "../src/contract/contract.ts";
import type { VentPageClient } from "../src/page/client.ts";
import type { Diagnostic } from "../src/bundle/compatibility.ts";
import type { PackageProbeResult } from "../src/bundle/compatibility.ts";
import {
  VENT_RUNTIME_GUIDE,
  type VentRuntimeGuide,
} from "../src/bundle/support_matrix.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function deepEqual(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`Expected ${e}, got ${a}`);
  }
}

function isProcedureName(name: string): name is VentProcedureName {
  return name in ventContract;
}

const NAMES: ReadonlyArray<VentProcedureName> =
  Object.keys(ventContract).filter(isProcedureName);

function stubClient(
  calls: Array<{ name: string; input: unknown }>,
): VentPageClient {
  const record = (name: string, input: unknown): void => {
    calls.push({ name, input });
  };

  return {
    ready: Promise.resolve(),
    rebuild: () => Promise.resolve(),
    workspaceId: "",
    getBundlerMode: () => "lazy" as const,
    setBundlerMode: () => Promise.resolve(),
    getEngine: () => "auto" as const,
    setEngine: () => Promise.resolve(),
    resolvedEngine: () => "rolldown" as const,
    isBundlerLoaded: () => false,
    timings: () => null,
    workspaceRead: (input) => {
      record("workspaceRead", input);
      return Promise.resolve({ path: input.path, text: "hello" });
    },
    workspaceWrite: (input) => {
      record("workspaceWrite", input);
      return Promise.resolve({ path: input.path, bytes: 5 });
    },
    workspaceList: (input) => {
      record("workspaceList", input);
      return Promise.resolve({ paths: ["a.ts"] });
    },
    workspaceRemove: (input) => {
      record("workspaceRemove", input);
      return Promise.resolve({ path: input.path, removed: true });
    },
    workspaceRename: (input) => {
      record("workspaceRename", input);
      return Promise.resolve({ ...input, bytes: 5 });
    },
    modeGet: (input) => {
      record("modeGet", input);
      return Promise.resolve({ mode: "development" as const });
    },
    modeSet: (input) => {
      record("modeSet", input);
      return Promise.resolve({ mode: input.mode });
    },
    environmentGet: (input) => {
      record("environmentGet", input);
      return Promise.resolve({ values: { A: "1" } });
    },
    envGet: (input) => {
      record("envGet", input);
      return Promise.resolve({ value: "1" });
    },
    diagQuery: (input) => {
      record("diagQuery", input);
      const diagnostic: Diagnostic = {
        path: "src/main.ts",
        severity: "error",
        code: "resolve-error",
        message: "missing pin",
        remediation: "add the package",
      };
      return Promise.resolve({ diagnostics: [diagnostic] });
    },
    diagIngress: (input) => {
      record("diagIngress", input);
      return Promise.resolve({ received: input.diagnostics.length });
    },
    registerAnalyzer: () => () => undefined,
    diagnoseBuffer: () => Promise.resolve([]),
    onDiagnosticsChange: () => () => undefined,
    resolveRemove: (input) => {
      record("resolveRemove", input);
      return Promise.resolve({ pruned: ["left-pad"] });
    },
    resolveAdd: (input) => {
      record("resolveAdd", input);
      const compatibility: PackageProbeResult = {
        spec: input.spec,
        name: input.spec.split("@")[0] ?? input.spec,
        version: null,
        status: "supported",
        seams: [],
        diagnostics: [],
      };
      return Promise.resolve({
        added: input.spec,
        missing: [],
        compatibility,
      });
    },
    resolveProbe: (input) => {
      record("resolveProbe", input);
      const compatibility: PackageProbeResult = {
        spec: input.spec,
        name: input.spec.split("@")[0] ?? input.spec,
        version: null,
        status: "supported",
        seams: [],
        diagnostics: [],
      };
      return Promise.resolve(compatibility);
    },
    capabilitiesGet: (input) => {
      record("capabilitiesGet", input);
      return Promise.resolve(VENT_RUNTIME_GUIDE satisfies VentRuntimeGuide);
    },
    testDiscover: (input) => {
      record("testDiscover", input);
      return Promise.resolve({ tests: ["src/a.test.ts"] });
    },
    testRun: (input) => {
      record("testRun", input);
      return Promise.resolve({ passed: 1, failed: 0, files: [] });
    },
    taskSubmit: (input) => {
      record("taskSubmit", input);
      return Promise.resolve({ taskId: "t1" });
    },
    taskPoll: (input) => {
      record("taskPoll", input);
      return Promise.resolve({ status: "done" as const, result: { ok: true } });
    },
    taskCancel: (input) => {
      record("taskCancel", input);
      return Promise.resolve({ cancelled: true });
    },
  };
}

test("contract names every procedure the client implements", () => {
  const clientMethods: ReadonlyArray<string> = [
    "workspaceRead",
    "workspaceWrite",
    "workspaceList",
    "workspaceRemove",
    "workspaceRename",
    "modeGet",
    "modeSet",
    "environmentGet",
    "envGet",
    "diagQuery",
    "diagIngress",
    "resolveRemove",
    "resolveAdd",
    "resolveProbe",
    "capabilitiesGet",
    "testDiscover",
    "taskSubmit",
    "taskPoll",
    "taskCancel",
  ];
  deepEqual([...NAMES].sort(), [...clientMethods].sort());
  equal(NAMES.length, 19);
  equal(clientMethods.length, 19);
});

// The drift assertion lives here, not in prose: if a procedure lacks a
// client method, this type fails to compile.
const drift: Record<VentProcedureName, keyof VentPageClient> = {
  workspaceRead: "workspaceRead",
  workspaceWrite: "workspaceWrite",
  workspaceRemove: "workspaceRemove",
  workspaceRename: "workspaceRename",
  workspaceList: "workspaceList",
  modeGet: "modeGet",
  modeSet: "modeSet",
  environmentGet: "environmentGet",
  envGet: "envGet",
  diagQuery: "diagQuery",
  diagIngress: "diagIngress",
  resolveAdd: "resolveAdd",
  resolveProbe: "resolveProbe",
  capabilitiesGet: "capabilitiesGet",
  resolveRemove: "resolveRemove",
  testDiscover: "testDiscover",
  taskSubmit: "taskSubmit",
  taskPoll: "taskPoll",
  taskCancel: "taskCancel",
};
void drift;

test("every procedure delegates input-through and output-back", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const stub = stubClient(calls);
  const client = createVentContractClient(stub);
  const ctx = { context: { client: stub } } as const;
  deepEqual(await client.workspaceRead({ path: "a.ts" }, ctx), {
    path: "a.ts",
    text: "hello",
  });
  deepEqual(await client.workspaceWrite({ path: "a.ts", text: "hello" }, ctx), {
    path: "a.ts",
    bytes: 5,
  });
  deepEqual(await client.workspaceRemove({ path: "a.ts" }, ctx), {
    path: "a.ts",
    removed: true,
  });
  deepEqual(await client.workspaceRename({ from: "a.ts", to: "b.ts" }, ctx), {
    from: "a.ts",
    to: "b.ts",
    bytes: 5,
  });
  deepEqual(await client.workspaceList({}, ctx), { paths: ["a.ts"] });
  deepEqual(await client.modeGet({}, ctx), { mode: "development" });
  deepEqual(await client.modeSet({ mode: "production" }, ctx), {
    mode: "production",
  });
  deepEqual(await client.environmentGet({}, ctx), { values: { A: "1" } });
  deepEqual(await client.envGet({ name: "A" }, ctx), { value: "1" });
  deepEqual(await client.diagQuery({}, ctx), {
    diagnostics: [
      {
        path: "src/main.ts",
        severity: "error",
        code: "resolve-error",
        message: "missing pin",
        remediation: "add the package",
      },
    ],
  });
  deepEqual(
    await client.diagIngress(
      {
        diagnostics: [
          {
            path: "src/main.ts",
            severity: "error",
            code: "resolve-error",
            message: "missing pin",
          },
        ],
      },
      ctx,
    ),
    { received: 1 },
  );
  deepEqual(await client.resolveAdd({ spec: "left-pad@1.3.0" }, ctx), {
    added: "left-pad@1.3.0",
    missing: [],
    compatibility: {
      spec: "left-pad@1.3.0",
      name: "left-pad",
      version: null,
      status: "supported",
      seams: [],
      diagnostics: [],
    },
  });
  deepEqual(await client.resolveProbe({ spec: "left-pad@1.3.0" }, ctx), {
    spec: "left-pad@1.3.0",
    name: "left-pad",
    version: null,
    status: "supported",
    seams: [],
    diagnostics: [],
  });
  deepEqual(await client.capabilitiesGet({}, ctx), {
    packageClasses: VENT_RUNTIME_GUIDE.packageClasses.map((rule) => ({
      status: rule.status,
      summary: rule.summary,
      criteria: [...rule.criteria],
      examples: [...rule.examples],
      agentAdvice: rule.agentAdvice,
    })),
    shimmedBuiltins: [...VENT_RUNTIME_GUIDE.shimmedBuiltins],
    refusedBuiltins: [...VENT_RUNTIME_GUIDE.refusedBuiltins],
    refusedNativeAddons: [...VENT_RUNTIME_GUIDE.refusedNativeAddons],
    devServer: {
      entryOrder: [...VENT_RUNTIME_GUIDE.devServer.entryOrder],
      mountModes: [...VENT_RUNTIME_GUIDE.devServer.mountModes],
      assetImports: [...VENT_RUNTIME_GUIDE.devServer.assetImports],
      workerEntries: VENT_RUNTIME_GUIDE.devServer.workerEntries,
      hmrAndErrors: VENT_RUNTIME_GUIDE.devServer.hmrAndErrors,
    },
    pluginContract: {
      configFiles: [...VENT_RUNTIME_GUIDE.pluginContract.configFiles],
      virtualViteExports: [
        ...VENT_RUNTIME_GUIDE.pluginContract.virtualViteExports,
      ],
      honoredHooks: [...VENT_RUNTIME_GUIDE.pluginContract.honoredHooks],
      configContextShims: [
        ...VENT_RUNTIME_GUIDE.pluginContract.configContextShims,
      ],
      refusedHooks: [...VENT_RUNTIME_GUIDE.pluginContract.refusedHooks],
    },
    matrix: VENT_RUNTIME_GUIDE.matrix.map((row) => ({
      feature: row.feature,
      status: row.status,
      proof: row.proof,
    })),
  });
  deepEqual(await client.resolveRemove({ specs: ["left-pad"] }, ctx), {
    pruned: ["left-pad"],
  });
  deepEqual(await client.testDiscover({}, ctx), { tests: ["src/a.test.ts"] });
  deepEqual(await client.taskSubmit({ kind: "test" }, ctx), { taskId: "t1" });
  deepEqual(await client.taskPoll({ taskId: "t1" }, ctx), {
    status: "done",
    result: { ok: true },
  });
  deepEqual(await client.taskCancel({ taskId: "t1" }, ctx), {
    cancelled: true,
  });
  equal(calls.length, 19);
  const seen = new Set(calls.map((entry) => entry.name));
  equal(seen.size, 19);
});
