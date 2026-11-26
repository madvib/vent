// packages/vent/src/bundle/node_vfs_render.ts — virtual `node:fs` ids and browser module templates.
//
// `VIRTUAL_NODE_FS_ID` / `VIRTUAL_NODE_FS_PROMISES_ID` identify the Rolldown
// virtual modules; `resolveVirtualNodeFs` maps `node:fs` spellings to them and
// `renderVirtualNodeFsModule` / `renderVirtualNodeFsPromisesModule` emit the
// sandboxed browser sources. The template is plain code — no Rolldown, no DOM,
// no OPFS imports.

/** Rolldown virtual id carrying a snapshot of the workspace file map. */
export const VIRTUAL_NODE_FS_ID = "\0vent-node-fs";

/** Rolldown virtual id re-exporting the promises surface. */
export const VIRTUAL_NODE_FS_PROMISES_ID = "\0vent-node-fs-promises";

export function resolveVirtualNodeFs(source: string): string | null {
  if (
    source === VIRTUAL_NODE_FS_ID ||
    source === "node:fs" ||
    source === "fs" ||
    source === "/node/fs.mjs" ||
    source === "https://esm.sh/node/fs.mjs"
  ) {
    return VIRTUAL_NODE_FS_ID;
  }
  if (
    source === VIRTUAL_NODE_FS_PROMISES_ID ||
    source === "node:fs/promises" ||
    source === "fs/promises" ||
    source === "/node/fs/promises.mjs" ||
    source === "https://esm.sh/node/fs/promises.mjs"
  ) {
    return VIRTUAL_NODE_FS_PROMISES_ID;
  }
  return null;
}

export function renderVirtualNodeFsPromisesModule(): string {
  return `import fs from ${JSON.stringify(VIRTUAL_NODE_FS_ID)};
export const { readFile, writeFile, appendFile, stat, lstat, readdir, mkdir, rm, unlink, realpath, access, copyFile, rename } = fs.promises;
export default fs.promises;
`;
}

export { renderVirtualNodeFsModule } from "./node_vfs_render_fs.ts";
