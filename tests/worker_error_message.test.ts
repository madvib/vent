// packages/vent/tests/worker_error_message.test.ts — worker error normalizer.
// Given bundler-worker rejections (emnapi normalizes non-Error values),
// When formatted, Then nested carriers unwrap and every path names the phase.
import { expect, test } from "bun:test";
import { workerErrorMessage } from "../src/bundle/bundle.ts";

test("error surfaces its message with the phase", () => {
  expect(workerErrorMessage(new Error("boom"), "phase")).toBe("phase: boom");
});

test("nested error carrier unwraps to the inner message", () => {
  expect(workerErrorMessage({ error: { message: "inner" } }, "phase")).toBe(
    "phase: inner",
  );
});

test("flat message carrier surfaces its message", () => {
  expect(workerErrorMessage({ message: "m" }, "phase")).toBe("phase: m");
});

test("string rejection surfaces verbatim", () => {
  expect(workerErrorMessage("raw", "phase")).toBe("phase: raw");
});

test("empty carriers fall back to the worker-fault diagnostic", () => {
  const expected =
    "phase: bundler worker fault (no diagnostic from the worker)";
  expect(workerErrorMessage({}, "phase")).toBe(expected);
  expect(workerErrorMessage(null, "phase")).toBe(expected);
  expect(workerErrorMessage(undefined, "phase")).toBe(expected);
});

test("empty error message falls back, not blank phase", () => {
  expect(workerErrorMessage(new Error(""), "phase")).toBe(
    "phase: bundler worker fault (no diagnostic from the worker)",
  );
});
