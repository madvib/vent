// packages/vent/src/page/client_tasks.ts — test and task RPC handlers.
//
// Extracted from client.ts without behavior change.

import type { TestRunOutcome } from "../agent/test_runner.ts";
import { isObjectRecord, isTextPath } from "./client_shared.ts";
import { isWorkspaceSourcePath } from "../opfs/opfs.ts";
import { readLock, type ImportMap } from "../resolve/mod.ts";
import type { ClientState } from "./client_state.ts";
import type { VentPageClient } from "./client_types.ts";

export type TasksRpc = Pick<
  VentPageClient,
  "testDiscover" | "testRun" | "taskSubmit" | "taskPoll" | "taskCancel"
>;

export function createTasksRpc(state: ClientState): TasksRpc {
  const registryFetch = state.registryFetch;
  const hostModules = state.hostModules;
  const tasks = state.tasks;
  return {
    testDiscover: async () => {
      const active = state.requireStore();
      const paths = await active.list();
      return {
        tests: paths.filter(
          (path) =>
            path.endsWith(".test.ts") ||
            path.endsWith(".test.js") ||
            path.endsWith(".spec.ts"),
        ),
      };
    },
    testRun: async (input) => {
      const active = state.requireStore();
      const listed =
        input.files === undefined
          ? (await active.list()).filter(
              (path) =>
                path.endsWith(".test.ts") ||
                path.endsWith(".test.js") ||
                path.endsWith(".spec.ts"),
            )
          : [...input.files];
      const testFiles: Record<string, string> = {};
      const testBlobs: Record<string, Uint8Array> = {};
      for (const path of await active.list()) {
        if (!isWorkspaceSourcePath(path) || path === "vent.lock.json") {
          continue;
        }
        if (isTextPath(path)) {
          const text = await active.readText(path);
          if (text.ok) testFiles[path] = text.value;
        } else {
          const bytes = await active.read(path);
          if (bytes.ok) {
            testBlobs[path] = bytes.value;
            testFiles[path] = "";
          }
        }
      }
      let map: ImportMap = { imports: {} };
      const lockText = await active.readText("vent.lock.json");
      if (lockText.ok) {
        try {
          const locked = readLock(JSON.parse(lockText.value));
          if (locked.ok) map = locked.value.map;
        } catch {
          /* an unreadable lock runs tests without registry modules */
        }
      }
      const { runWorkspaceTests } = await import("../agent/test_runner.ts");
      return runWorkspaceTests(
        listed,
        testFiles,
        map,
        registryFetch,
        state.mode,
        testBlobs,
        state.bundleEnv(),
        undefined,
        hostModules,
        state.engineMode,
      );
    },
    taskSubmit: async (input) => {
      state.nextTask += 1;
      const taskId = `task-${state.nextTask}`;
      tasks.set(taskId, { status: "queued" });
      if (input.kind !== "test") {
        tasks.set(taskId, {
          status: "failed",
          result: { code: "unsupported-task-kind", kind: input.kind },
        });
        return { taskId };
      }
      const controller = new AbortController();
      tasks.set(taskId, { status: "running", abort: controller });
      void (async (): Promise<void> => {
        try {
          const active = state.requireStore();
          const payloadFiles: unknown = isObjectRecord(input.payload)
            ? input.payload["files"]
            : undefined;
          const listed = Array.isArray(payloadFiles)
            ? payloadFiles.filter(
                (entry): entry is string => typeof entry === "string",
              )
            : (await active.list()).filter(
                (path) =>
                  path.endsWith(".test.ts") ||
                  path.endsWith(".test.js") ||
                  path.endsWith(".spec.ts"),
              );
          const files: Record<string, string> = {};
          const blobs: Record<string, Uint8Array> = {};
          for (const path of await active.list()) {
            if (!isWorkspaceSourcePath(path) || path === "vent.lock.json") {
              continue;
            }
            if (isTextPath(path)) {
              const text = await active.readText(path);
              if (text.ok) files[path] = text.value;
            } else {
              const bytes = await active.read(path);
              if (bytes.ok) {
                blobs[path] = bytes.value;
                files[path] = "";
              }
            }
          }
          let map: ImportMap = { imports: {} };
          const lockText = await active.readText("vent.lock.json");
          if (lockText.ok) {
            try {
              const locked = readLock(JSON.parse(lockText.value));
              if (locked.ok) map = locked.value.map;
            } catch {
              /* an unreadable lock runs tests without registry modules */
            }
          }
          const { runWorkspaceTests } = await import("../agent/test_runner.ts");
          const outcome: TestRunOutcome = await runWorkspaceTests(
            listed,
            files,
            map,
            registryFetch,
            state.mode,
            blobs,
            state.bundleEnv(),
            controller.signal,
            hostModules,
            state.engineMode,
          );
          // A cancel that landed mid-run owns the final state: the aborted
          // run must not flip `cancelled` back to `done`/`failed`.
          if (controller.signal.aborted) return;
          tasks.set(taskId, {
            status: outcome.failed === 0 ? "done" : "failed",
            result: outcome,
          });
        } catch (error) {
          if (controller.signal.aborted) return;
          tasks.set(taskId, {
            status: "failed",
            result: error instanceof Error ? error.message : String(error),
          });
        }
      })();
      return { taskId };
    },
    taskPoll: async (input) => {
      const task = tasks.get(input.taskId);
      if (task === undefined) return { status: "cancelled" as const };
      if (task.status === "queued") {
        tasks.set(input.taskId, { status: "done", result: null });
        return { status: "done" as const, result: null };
      }
      if (task.status === "done" || task.status === "failed") {
        return {
          status: task.status,
          result: task.result ?? null,
        };
      }
      return { status: task.status };
    },
    taskCancel: async (input) => {
      const task = tasks.get(input.taskId);
      if (task === undefined) return { cancelled: false };
      if (task.status === "queued" || task.status === "running") {
        try {
          task.abort?.abort();
        } catch {
          /* aborting an already-settled controller still cancels */
        }
        tasks.set(input.taskId, { status: "cancelled" });
        return { cancelled: true };
      }
      return { cancelled: false };
    },
  };
}
