// packages/vent/src/page/resolve_shared.ts — shared guards for the page registry adapter.
//
// Extracted from resolve.ts without behavior change.

export function isObjectRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
