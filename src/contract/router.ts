// packages/vent/src/contract/router.ts — the oRPC router over ventContract.
//
// One handler per procedure delegating to a live `VentPageClient`. The client
// is the same-realm direct implementation the editor uses; this router is a
// second transport over it, not a rewrite. Handlers reshape the client's
// readonly results into the contract's mutable wire shapes; `createRouterClient`
// validates the reshaped output, so a client drift fails loudly here. The
// router never throws domain failures: contract outputs carry no error codes,
// so refusals arrive as data (diagnostics, pruned lists, missing pins).
import { implement } from "@orpc/server";
import { createRouterClient } from "@orpc/server";
import type { RouterClient } from "@orpc/server";
import type {
  Diagnostic,
  PackageProbeResult,
} from "../bundle/compatibility.ts";
import type { VentPageClient } from "../page/client.ts";
import { ventContract } from "./contract.ts";

export interface VentRouterContext {
  readonly client: VentPageClient;
}

const base = implement(ventContract).$context<VentRouterContext>();

function mutable<T>(values: ReadonlyArray<T>): Array<T> {
  return [...values];
}

function mutableDiagnostics(values: ReadonlyArray<Diagnostic>) {
  return values.map((entry) => ({
    path: entry.path,
    severity: entry.severity,
    code: entry.code,
    message: entry.message,
    ...(entry.remediation === undefined
      ? {}
      : { remediation: entry.remediation }),
    ...(entry.source === undefined ? {} : { source: entry.source }),
    ...(entry.line === undefined ? {} : { line: entry.line }),
    ...(entry.column === undefined ? {} : { column: entry.column }),
    ...(entry.endLine === undefined ? {} : { endLine: entry.endLine }),
    ...(entry.endColumn === undefined ? {} : { endColumn: entry.endColumn }),
    ...(entry.from === undefined ? {} : { from: entry.from }),
    ...(entry.to === undefined ? {} : { to: entry.to }),
    ...(entry.fix === undefined
      ? {}
      : {
          fix: {
            from: entry.fix.from,
            to: entry.fix.to,
            insert: entry.fix.insert,
          },
        }),
  }));
}

function mutableProbe(probe: PackageProbeResult) {
  return {
    spec: probe.spec,
    name: probe.name,
    version: probe.version,
    status: probe.status,
    seams: probe.seams.map((seam) => ({
      kind: seam.kind,
      specifier: seam.specifier,
      detail: seam.detail,
    })),
    diagnostics: mutableDiagnostics(probe.diagnostics),
  };
}

export const ventRouter = base.router({
  workspaceRead: base.workspaceRead.handler(({ input, context }) =>
    context.client.workspaceRead(input),
  ),
  workspaceWrite: base.workspaceWrite.handler(({ input, context }) =>
    context.client.workspaceWrite(input),
  ),
  workspaceRemove: base.workspaceRemove.handler(({ input, context }) =>
    context.client.workspaceRemove(input),
  ),
  workspaceRename: base.workspaceRename.handler(({ input, context }) =>
    context.client.workspaceRename(input),
  ),
  workspaceList: base.workspaceList.handler(async ({ input, context }) => {
    const out = await context.client.workspaceList(input);
    return { paths: mutable(out.paths) };
  }),
  modeGet: base.modeGet.handler(({ input, context }) =>
    context.client.modeGet(input),
  ),
  modeSet: base.modeSet.handler(({ input, context }) =>
    context.client.modeSet(input),
  ),
  environmentGet: base.environmentGet.handler(async ({ input, context }) => {
    const out = await context.client.environmentGet(input);
    return { values: { ...out.values } };
  }),
  envGet: base.envGet.handler(async ({ input, context }) => {
    const out = await context.client.envGet(input);
    const value: unknown = out.value;
    return typeof value === "string" ? { value } : { value: null };
  }),
  diagQuery: base.diagQuery.handler(async ({ input, context }) => {
    const out = await context.client.diagQuery(input);
    return {
      diagnostics: mutableDiagnostics(out.diagnostics),
    };
  }),
  diagIngress: base.diagIngress.handler(async ({ input, context }) => {
    const out = await context.client.diagIngress({
      diagnostics: mutableDiagnostics(input.diagnostics),
      ...(input.generation === undefined
        ? {}
        : { generation: input.generation }),
      ...(input.replace === undefined
        ? {}
        : {
            replace: {
              source: input.replace.source,
              ...(input.replace.path === undefined
                ? {}
                : { path: input.replace.path }),
            },
          }),
    });
    return { received: out.received };
  }),
  resolveAdd: base.resolveAdd.handler(async ({ input, context }) => {
    const out = await context.client.resolveAdd(input);
    return {
      added: out.added,
      missing: mutable(out.missing),
      compatibility: mutableProbe(out.compatibility),
    };
  }),
  resolveProbe: base.resolveProbe.handler(async ({ input, context }) => {
    const out = await context.client.resolveProbe(input);
    return mutableProbe(out);
  }),
  capabilitiesGet: base.capabilitiesGet.handler(async ({ input, context }) => {
    const out = await context.client.capabilitiesGet(input);
    return {
      packageClasses: out.packageClasses.map((rule) => ({
        status: rule.status,
        summary: rule.summary,
        criteria: mutable(rule.criteria),
        examples: mutable(rule.examples),
        agentAdvice: rule.agentAdvice,
      })),
      shimmedBuiltins: mutable(out.shimmedBuiltins),
      refusedBuiltins: mutable(out.refusedBuiltins),
      refusedNativeAddons: mutable(out.refusedNativeAddons),
      devServer: {
        entryOrder: mutable(out.devServer.entryOrder),
        mountModes: mutable(out.devServer.mountModes),
        assetImports: mutable(out.devServer.assetImports),
        workerEntries: out.devServer.workerEntries,
        hmrAndErrors: out.devServer.hmrAndErrors,
      },
      pluginContract: {
        configFiles: mutable(out.pluginContract.configFiles),
        virtualViteExports: mutable(out.pluginContract.virtualViteExports),
        honoredHooks: mutable(out.pluginContract.honoredHooks),
        configContextShims: mutable(out.pluginContract.configContextShims),
        refusedHooks: mutable(out.pluginContract.refusedHooks),
      },
      matrix: out.matrix.map((row) => ({
        feature: row.feature,
        status: row.status,
        proof: row.proof,
      })),
    };
  }),
  resolveRemove: base.resolveRemove.handler(async ({ input, context }) => {
    const out = await context.client.resolveRemove({
      specs: mutable(input.specs),
    });
    return { pruned: mutable(out.pruned) };
  }),
  testDiscover: base.testDiscover.handler(async ({ input, context }) => {
    const out = await context.client.testDiscover(input);
    return { tests: mutable(out.tests) };
  }),
  taskSubmit: base.taskSubmit.handler(({ input, context }) =>
    context.client.taskSubmit(
      input.payload === undefined
        ? { kind: input.kind }
        : { kind: input.kind, payload: input.payload },
    ),
  ),
  taskPoll: base.taskPoll.handler(async ({ input, context }) => {
    const out = await context.client.taskPoll(input);
    return out.result === undefined
      ? { status: out.status }
      : { status: out.status, result: out.result };
  }),
  taskCancel: base.taskCancel.handler(({ input, context }) =>
    context.client.taskCancel(input),
  ),
});

export type VentRouter = typeof ventRouter;

export type VentContractClient = RouterClient<VentRouter, VentRouterContext>;

export function createVentRouter(): VentRouter {
  return ventRouter;
}

export function createVentContractClient(
  client: VentPageClient,
): VentContractClient {
  return createRouterClient(ventRouter, {
    context: { client },
  });
}
