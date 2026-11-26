// packages/vent/src/contract/contract.ts — the browser ops contract.
//
// Every procedure the page realm serves the editor (and agent surface),
// declared once with valibot schemas in the repo's `oc` idiom. The page
// realm implements these over `OpfsStore`; the editor consumes them
// through the typed client. Paths carry no parameters: the workspace path is
// contract input, not a URL segment.

import { oc } from "@orpc/contract";
import * as v from "valibot";
import {
  COMPAT_SEAM_KINDS,
  PACKAGE_COMPAT_STATUSES,
} from "../bundle/compatibility.ts";

const pathInput = v.strictObject({ path: v.string() });

/** One workspace file on the wire: UTF-8 text, or base64 for binary bytes. */
const seedFile = v.union([
  v.strictObject({ path: v.string(), text: v.string() }),
  v.strictObject({ path: v.string(), b64: v.pipe(v.string(), v.minLength(1)) }),
]);

const diagnosticFix = v.strictObject({
  from: v.number(),
  to: v.number(),
  insert: v.string(),
});

const diagnostic = v.strictObject({
  path: v.string(),
  severity: v.picklist(["error", "warn"]),
  code: v.string(),
  message: v.string(),
  remediation: v.optional(v.string()),
  source: v.optional(v.string()),
  line: v.optional(v.number()),
  column: v.optional(v.number()),
  endLine: v.optional(v.number()),
  endColumn: v.optional(v.number()),
  from: v.optional(v.number()),
  to: v.optional(v.number()),
  fix: v.optional(diagnosticFix),
});

const diagReplace = v.strictObject({
  source: v.string(),
  path: v.optional(v.string()),
});

const emptyInput = v.strictObject({});
const specInput = v.strictObject({ spec: v.string() });
const messageInput = v.strictObject({
  message: v.string(),
  author: v.optional(v.string()),
});
const optionalPathInput = v.strictObject({ path: v.optional(v.string()) });
const targetInput = v.strictObject({ target: v.string() });
const specsInput = v.strictObject({ specs: v.array(v.string()) });

/**
 * The contract's input schemas by procedure: the single source the oRPC
 * contract validates against and the WebMCP tool defs derive their
 * `inputSchema` from — one schema, two transports, never a hand copy.
 */
export const ventInputSchemas = {
  workspaceRead: pathInput,
  workspaceWrite: seedFile,
  workspaceRemove: pathInput,
  workspaceRename: v.strictObject({ from: v.string(), to: v.string() }),
  workspaceList: emptyInput,
  modeGet: emptyInput,
  modeSet: v.strictObject({ mode: v.picklist(["development", "production"]) }),
  environmentGet: emptyInput,
  envGet: v.strictObject({ name: v.string() }),
  diagQuery: emptyInput,
  diagIngress: v.strictObject({
    diagnostics: v.array(diagnostic),
    generation: v.optional(v.number()),
    replace: v.optional(diagReplace),
  }),
  resolveAdd: specInput,
  resolveProbe: specInput,
  capabilitiesGet: emptyInput,
  resolveRemove: specsInput,
  testDiscover: emptyInput,
  taskSubmit: v.strictObject({
    kind: v.string(),
    payload: v.optional(v.unknown()),
  }),
  taskPoll: v.strictObject({ taskId: v.string() }),
  taskCancel: v.strictObject({ taskId: v.string() }),
} as const;

const compatSeam = v.strictObject({
  kind: v.picklist(COMPAT_SEAM_KINDS),
  specifier: v.string(),
  detail: v.string(),
});

const packageProbe = v.strictObject({
  spec: v.string(),
  name: v.string(),
  version: v.nullable(v.string()),
  status: v.picklist(PACKAGE_COMPAT_STATUSES),
  seams: v.array(compatSeam),
  diagnostics: v.array(diagnostic),
});

const packageClassRule = v.strictObject({
  status: v.picklist(PACKAGE_COMPAT_STATUSES),
  summary: v.string(),
  criteria: v.array(v.string()),
  examples: v.array(v.string()),
  agentAdvice: v.string(),
});

const supportRow = v.strictObject({
  feature: v.string(),
  status: v.picklist(["supported", "refused", "unsupported"]),
  proof: v.string(),
});

const runtimeGuide = v.strictObject({
  packageClasses: v.array(packageClassRule),
  shimmedBuiltins: v.array(v.string()),
  refusedBuiltins: v.array(v.string()),
  refusedNativeAddons: v.array(v.string()),
  devServer: v.strictObject({
    entryOrder: v.array(v.string()),
    mountModes: v.array(v.string()),
    assetImports: v.array(v.string()),
    workerEntries: v.string(),
    hmrAndErrors: v.string(),
  }),
  pluginContract: v.strictObject({
    configFiles: v.array(v.string()),
    virtualViteExports: v.array(v.string()),
    honoredHooks: v.array(v.string()),
    configContextShims: v.array(v.string()),
    refusedHooks: v.array(v.string()),
  }),
  matrix: v.array(supportRow),
});

export const ventContract = {
  workspaceRead: oc.input(pathInput).output(seedFile).route({
    method: "POST",
    path: "/vent/workspace-read",
    summary: "Read a workspace file",
  }),

  workspaceWrite: oc
    .input(seedFile)
    .output(v.strictObject({ path: v.string(), bytes: v.number() }))
    .route({
      method: "POST",
      path: "/vent/workspace-write",
      summary: "Write a workspace file",
    }),

  workspaceRemove: oc
    .input(pathInput)
    .output(v.strictObject({ path: v.string(), removed: v.boolean() }))
    .route({
      method: "POST",
      path: "/vent/workspace-remove",
      summary: "Remove a workspace file",
    }),

  workspaceRename: oc
    .input(v.strictObject({ from: v.string(), to: v.string() }))
    .output(
      v.strictObject({ from: v.string(), to: v.string(), bytes: v.number() }),
    )
    .route({
      method: "POST",
      path: "/vent/workspace-rename",
      summary: "Rename a workspace file",
    }),

  workspaceList: oc
    .input(v.strictObject({}))
    .output(v.strictObject({ paths: v.array(v.string()) }))
    .route({
      method: "POST",
      path: "/vent/workspace-list",
      summary: "List workspace files",
    }),

  modeGet: oc
    .input(v.strictObject({}))
    .output(v.strictObject({ mode: v.picklist(["development", "production"]) }))
    .route({
      method: "POST",
      path: "/vent/mode-get",
      summary: "Read the build mode",
    }),

  modeSet: oc
    .input(v.strictObject({ mode: v.picklist(["development", "production"]) }))
    .output(v.strictObject({ mode: v.picklist(["development", "production"]) }))
    .route({
      method: "POST",
      path: "/vent/mode-set",
      summary: "Set the build mode",
    }),

  environmentGet: oc
    .input(v.strictObject({}))
    .output(v.strictObject({ values: v.record(v.string(), v.string()) }))
    .route({
      method: "POST",
      path: "/vent/environment-get",
      summary: "Read exposed environment values",
    }),

  envGet: oc
    .input(v.strictObject({ name: v.string() }))
    .output(v.strictObject({ value: v.nullable(v.string()) }))
    .route({
      method: "POST",
      path: "/vent/env-get",
      summary: "Read one exposed environment value",
    }),

  diagQuery: oc
    .input(v.strictObject({}))
    .output(v.strictObject({ diagnostics: v.array(diagnostic) }))
    .route({
      method: "POST",
      path: "/vent/diag-query",
      summary: "Read build diagnostics",
    }),

  diagIngress: oc
    .input(
      v.strictObject({
        diagnostics: v.array(diagnostic),
        generation: v.optional(v.number()),
        replace: v.optional(diagReplace),
      }),
    )
    .output(v.strictObject({ received: v.number() }))
    .route({
      method: "POST",
      path: "/vent/diag-ingress",
      summary: "Report diagnostics",
    }),

  resolveAdd: oc
    .input(v.strictObject({ spec: v.string() }))
    .output(
      v.strictObject({
        added: v.string(),
        missing: v.array(v.string()),
        compatibility: packageProbe,
      }),
    )
    .route({
      method: "POST",
      path: "/vent/resolve-add",
      summary: "Resolve and pin one dependency spec",
    }),

  resolveProbe: oc
    .input(v.strictObject({ spec: v.string() }))
    .output(packageProbe)
    .route({
      method: "POST",
      path: "/vent/resolve-probe",
      summary:
        "Probe a dependency spec for browser compatibility without modifying the workspace",
    }),

  capabilitiesGet: oc.input(v.strictObject({})).output(runtimeGuide).route({
    method: "POST",
    path: "/vent/capabilities-get",
    summary:
      "Read the Vent compatibility taxonomy, dev-server rules, plugin contract, and support matrix",
  }),

  resolveRemove: oc
    .input(v.strictObject({ specs: v.array(v.string()) }))
    .output(v.strictObject({ pruned: v.array(v.string()) }))
    .route({
      method: "POST",
      path: "/vent/resolve-remove",
      summary: "Remove dependency specs and prune the lock",
    }),

  testDiscover: oc
    .input(v.strictObject({}))
    .output(v.strictObject({ tests: v.array(v.string()) }))
    .route({
      method: "POST",
      path: "/vent/test-discover",
      summary: "Discover workspace tests",
    }),

  taskSubmit: oc
    .input(
      v.strictObject({ kind: v.string(), payload: v.optional(v.unknown()) }),
    )
    .output(v.strictObject({ taskId: v.string() }))
    .route({
      method: "POST",
      path: "/vent/task-submit",
      summary: "Submit a workspace task",
    }),

  taskPoll: oc
    .input(v.strictObject({ taskId: v.string() }))
    .output(
      v.strictObject({
        status: v.picklist([
          "queued",
          "running",
          "done",
          "failed",
          "cancelled",
        ]),
        result: v.optional(v.unknown()),
      }),
    )
    .route({
      method: "POST",
      path: "/vent/task-poll",
      summary: "Poll a workspace task",
    }),

  taskCancel: oc
    .input(v.strictObject({ taskId: v.string() }))
    .output(v.strictObject({ cancelled: v.boolean() }))
    .route({
      method: "POST",
      path: "/vent/task-cancel",
      summary: "Cancel a workspace task",
    }),

} as const;

export type VentContract = typeof ventContract;
export type VentProcedureName = keyof VentContract;
