import type { SupportRow } from "./support_matrix.ts";

export const SUPPORT_MATRIX_A: ReadonlyArray<SupportRow> = [
  {
    feature: "bare ESM imports",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "subpath exports",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "CJS default import",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "CJS named import",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "dual-format package renders",
    status: "supported",
    proof: "tests/browser/toolchain-boundary.test.ts",
  },
  {
    feature: "CJS-only package renders",
    status: "supported",
    proof: "tests/browser/toolchain-boundary.test.ts",
  },
  {
    feature: "standalone browser build renders",
    status: "supported",
    proof: "tests/browser/toolchain-boundary.test.ts",
  },
  {
    feature: "unresolvable spec refuses",
    status: "refused",
    proof: "resolve-error",
  },
  {
    feature: "plugin config hooks (alias, conditions)",
    status: "supported",
    proof: "tests/browser/toolchains-stress.test.ts",
  },
  {
    feature: "plugin configResolved (root, mode, command)",
    status: "supported",
    proof: "tests/browser/toolchains-stress.test.ts",
  },
  {
    feature: "server-only plugin refused",
    status: "refused",
    proof: "unsupported-server-plugin",
  },
  {
    feature: "mixed server/build plugin warns",
    status: "supported",
    proof: "packages/vent/tests/vite_compat.test.ts",
  },
  {
    feature: "package compatibility probe",
    status: "supported",
    proof: "packages/vent/tests/contract.test.ts",
  },
  {
    feature: "CSS import injects styles",
    status: "supported",
    proof: "tests/browser/toolchains-stress.test.ts",
  },
  {
    feature: "SVG/asset import as data URL",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "?raw text import",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "?url data-URL import",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "wasm instantiate from import",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "dynamic import() inlined",
    status: "supported",
    proof: "tests/browser/npm-stress.test.ts",
  },
  {
    feature: "import.meta.env inline",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "test lifecycle hooks",
    status: "supported",
    proof: "tests/browser/agent-and-tests.test.ts",
  },
  {
    feature: "test per-case timeout",
    status: "supported",
    proof: "tests/browser/agent-and-tests.test.ts",
  },
  {
    feature: "taskCancel aborts the run",
    status: "supported",
    proof: "tests/browser/agent-and-tests.test.ts",
  },
  {
    feature: "unknown task kinds refuse",
    status: "supported",
    proof: "tests/browser/agent-and-tests.test.ts",
  },
  {
    feature: "resolveAdd pins a dep",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "workspaceRename moves files",
    status: "supported",
    proof: "tests/browser/fs-ops.test.ts",
  },
  {
    feature: "workspaceRemove deletes files",
    status: "supported",
    proof: "tests/browser/fs-ops.test.ts",
  },
  {
    feature: "runtime error overlay",
    status: "supported",
    proof: "tests/browser/dev-server.test.ts",
  },
  {
    feature: "multi-entry builds",
    status: "supported",
    proof: "tests/browser/dev-server.test.ts",
  },
  {
    feature: "full-reload HMR on edit",
    status: "supported",
    proof: "tests/browser/toolchains-stress.test.ts",
  },
  {
    feature: "node:path shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "bare path shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:url shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:events shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:buffer shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:util shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:assert shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:module shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:querystring / querystring shim",
    status: "supported",
    proof: "packages/vent/tests/compatibility.test.ts",
  },
  {
    feature: "node:process shim",
    status: "supported",
    proof: "tests/browser/real-apps.test.ts",
  },
  {
    feature: "process shim",
    status: "supported",
    proof: "tests/browser/real-apps.test.ts",
  },
  {
    feature: "url shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "events shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "buffer shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "util shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "assert shim",
    status: "supported",
    proof: "tests/browser/resolve-stress.test.ts",
  },
  {
    feature: "node:fs builtin (workspace-sandboxed VFS)",
    status: "supported",
    proof: "packages/vent/tests/node_vfs.test.ts",
  },
  {
    feature: "node:fs/promises builtin (workspace-sandboxed VFS)",
    status: "supported",
    proof: "packages/vent/tests/node_vfs.test.ts",
  },
];
