// packages/vent/src/bundle/node_vfs_fs_ctx.ts — shared state for the `node:fs` sandbox builders.

import { fieldOf } from "./node_vfs_paths.ts";

function toDisplayPath(path: unknown): string {
  if (typeof path === "string") return path;
  const href: unknown = fieldOf(path, "href");
  if (typeof href === "string") return href;
  return String(path);
}

export interface WorkspaceFsCtx {
  readonly store: Map<string, string>;
  readonly configContext: boolean;
  readonly compilerProbes: ReadonlyArray<string>;
  readonly options: {
    readonly onWrite?: (path: string, text: string) => void;
    readonly onRemove?: (path: string) => void;
    readonly onRead?: (path: string) => void;
  };
}

export { toDisplayPath };
