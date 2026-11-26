import type { TransformResult } from "@rolldown/browser";

export function fieldOf(
  value: unknown,
  key: string | symbol,
  receiver?: unknown,
): unknown {
  if (typeof value !== "object" && typeof value !== "function")
    return undefined;
  if (value === null) return undefined;
  let current: unknown = value;
  while (
    typeof current === "function" ||
    (typeof current === "object" && current !== null)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (typeof descriptor.get === "function") {
        return descriptor.get.call(receiver ?? value);
      }
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

export function isCallable(
  value: unknown,
): value is (...args: Array<unknown>) => unknown {
  return typeof value === "function";
}

export function applyFn(
  fn: Function,
  thisArg: unknown,
  args: Array<unknown>,
): unknown {
  return fn.apply(thisArg, args);
}

export function spreadRecord(value: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}

export function isTransformResult(value: unknown): value is TransformResult {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return true;
  return typeof value === "object";
}

export function hookHandler(value: unknown): unknown {
  if (typeof value === "function") return value;
  if (typeof value === "object" && value !== null) {
    const handler: unknown = fieldOf(value, "handler");
    if (typeof handler === "function") return handler;
  }
  return undefined;
}

export function hasHookHandler(value: unknown): boolean {
  return hookHandler(value) !== undefined;
}
