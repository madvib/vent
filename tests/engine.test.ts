/// <reference types="bun" />
// packages/vent/tests/engine.test.ts — engine resolution is explicit.
//
// Given a requested engine and an isolation state, When resolved, Then
// lite always resolves lite, rolldown resolves rolldown except on a
// non-isolated page (where it throws — the caller converts to the
// isolation diagnostic), and auto follows the headers. Pure decision,
// no runtime.
import { test } from "bun:test";
import { resolveEngine } from "../src/bundle/bundle.ts";

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(
      `${what}: expected ${String(expected)}, got ${String(actual)}`,
    );
  }
}

test("lite resolves lite everywhere", () => {
  equal(resolveEngine("lite", true), "lite", "isolated");
  equal(resolveEngine("lite", false), "lite", "non-isolated");
  equal(resolveEngine("lite", undefined), "lite", "unknown");
});

test("rolldown resolves rolldown except non-isolated", () => {
  equal(resolveEngine("rolldown", true), "rolldown", "isolated");
  equal(resolveEngine("rolldown", undefined), "rolldown", "unknown");
  let threw = "";
  try {
    resolveEngine("rolldown", false);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }
  if (!threw.includes("cross-origin isolated")) {
    throw new Error(`non-isolated rolldown threw wrong: ${threw}`);
  }
});

test("auto follows isolation", () => {
  equal(resolveEngine("auto", true), "rolldown", "isolated");
  equal(resolveEngine("auto", false), "lite", "non-isolated");
  equal(resolveEngine("auto", undefined), "rolldown", "unknown");
});
