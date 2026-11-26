// packages/vent/src/bundle/node_vfs.ts — the workspace-sandboxed `node:fs`.
//
// `node:fs` (and `node:fs/promises`) do not reach the host disk: they read the
// workspace file map the bundler already holds, and mutate it through the
// workspace write/remove callbacks the client wires to OPFS. Every path stays
// inside the workspace root `/`; `..` climbs above root, `appdata/`, and host
// OS roots (`/etc/`, `/proc/`, `/tmp/`, drive letters) throw `EACCES` (or
// `ENOENT`/`false` in config context, where compilers probe absent disks).
//
// Two doors into the same sandbox: `createWorkspaceNodeFs` for direct tests in
// bun, and `renderVirtualNodeFsModule` / `renderVirtualNodeFsPromisesModule`
// for Rolldown's `load` hook (`\0vent-node-fs`, `\0vent-node-fs-promises`).
// Both doors enforce identical normalization; generated code is a plain
// template — no Rolldown, no DOM, no OPFS imports.
//
// Implementation lives in the `node_vfs_*` siblings; this module keeps the
// public surface (virtual ids, resolver, sandbox factory, renderers) stable.

export { createWorkspaceNodeFs } from "./node_vfs_fs.ts";
export type { WorkspaceNodeFs, WorkspaceNodeFsOptions } from "./node_vfs_fs.ts";
export {
  renderVirtualNodeFsModule,
  renderVirtualNodeFsPromisesModule,
  resolveVirtualNodeFs,
  VIRTUAL_NODE_FS_ID,
  VIRTUAL_NODE_FS_PROMISES_ID,
} from "./node_vfs_render.ts";
