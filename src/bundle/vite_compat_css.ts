import type { TransformResult } from "@rolldown/browser";
import { cssStyleInjectionModule, scopeWorkspaceCss } from "./assets.ts";
import { isSfcPath } from "./probe.ts";
import {
  fieldOf,
  isCallable,
  isTransformResult,
  spreadRecord,
} from "./vite_compat_guards.ts";

export const PLUGIN_CSS_SUFFIX = "\0vent-plugin-css";

export function isPluginCssId(id: string): boolean {
  if (id.endsWith(PLUGIN_CSS_SUFFIX)) return false;
  const qIndex = id.indexOf("?");
  const path = qIndex === -1 ? id : id.slice(0, qIndex);
  const query = qIndex === -1 ? "" : id.slice(qIndex + 1);
  return path.endsWith(".css") && query !== "raw" && query !== "url";
}

export const WRAPPED_HOOK_KEYS: ReadonlyArray<string> = [
  "transform",
  "resolveId",
  "load",
];

export function wrapResolvedCssId(resolved: unknown): unknown {
  if (typeof resolved === "string") {
    return isPluginCssId(resolved)
      ? `${resolved}${PLUGIN_CSS_SUFFIX}`
      : resolved;
  }
  if (typeof resolved === "object" && resolved !== null) {
    const id: unknown = fieldOf(resolved, "id");
    if (typeof id === "string" && isPluginCssId(id)) {
      return { ...spreadRecord(resolved), id: `${id}${PLUGIN_CSS_SUFFIX}` };
    }
  }
  return resolved;
}

export function wrapLoadedCssResult(
  loaded: unknown,
  originalId: string,
): unknown {
  if (typeof loaded === "string") {
    return cssStyleInjectionModule(originalId, scopeWorkspaceCss(loaded));
  }
  if (typeof loaded === "object" && loaded !== null) {
    const code: unknown = fieldOf(loaded, "code");
    if (typeof code === "string") {
      return {
        ...spreadRecord(loaded),
        code: cssStyleInjectionModule(originalId, scopeWorkspaceCss(code)),
      };
    }
  }
  return loaded;
}

export function mapMaybePromise<T>(
  value: T,
  map: (resolved: unknown) => unknown,
): unknown {
  const then: unknown = fieldOf(value, "then");
  if (isCallable(then)) return then.call(value, map);
  return map(value);
}

export function withSfcModuleType(out: unknown, id: string): TransformResult {
  if (typeof out === "string") {
    if (isSfcPath(id) && !id.endsWith(".ts")) {
      return { code: out, moduleType: "ts" };
    }
    return out;
  }
  if (
    typeof out === "object" &&
    out !== null &&
    isSfcPath(id) &&
    !id.endsWith(".ts") &&
    fieldOf(out, "moduleType") === undefined &&
    typeof fieldOf(out, "code") === "string"
  ) {
    const outCode: unknown = fieldOf(out, "code");
    if (typeof outCode !== "string") return null;
    return { code: outCode, map: null, moduleType: "ts" };
  }
  return isTransformResult(out) ? out : null;
}
