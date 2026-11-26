// packages/vent/src/page/boot.ts — the page entry the bootstrap shell loads.
//
// Self-starting: creates the client, waits for the first bundle to land in
// OPFS, then mounts the compiled entry in-page when `#app` is present without
// a module script tag. When a host shell (`[data-vent-host]`) is present, the
// host mounts its own workbench and owns the preview host.
import { ventClient } from "./client.ts";
import { DIST_URL_PREFIX } from "../sw/paths.ts";

const client = ventClient();

// Published inside `boot()` only after the bootstrap-shell reload check so a
// caller awaiting `window.__vent.ready` never grabs the handle on a transient
// shell document that is about to reload itself.
function hasVentHost(): boolean {
  return document.querySelector("[data-vent-host]") !== null;
}

let releaseMountedEntry: (() => void) | null = null;

interface EntryModuleShape {
  readonly mount?: unknown;
  readonly default?: unknown;
}

function isEntryModuleShape(value: unknown): value is EntryModuleShape {
  return typeof value === "object" && value !== null;
}

function isMountFn(value: unknown): value is (host: HTMLElement) => unknown {
  return typeof value === "function";
}

function isCleanupFn(value: unknown): value is () => void {
  return typeof value === "function";
}

function isVentMessage(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function mountEntryInPage(container: HTMLElement): Promise<void> {
  await client.ready;
  let code: string | null = null;
  try {
    const read = await client.workspaceRead({ path: "vent/dist/app.js" });
    if ("text" in read) code = read.text;
  } catch {
    return;
  }
  if (code === null) return;
  releaseMountedEntry?.();
  releaseMountedEntry = null;
  container.innerHTML = "";
  if (container.id === "") container.id = "app";
  // Blob-executed code cannot name root-relative specifiers (`blob:` is a
  // non-hierarchical scheme, so `/dist/…` fails resolution before any
  // fetch): absolutize linked-module references to the host origin. The
  // worker serves them; the bytes stay portable in the partition.
  const executable = code.replace(
    /\/dist\/_mod\/[A-Za-z0-9-]+\.js/g,
    (ref) => `${location.origin}${ref}`,
  );
  const blob = new Blob([executable], { type: "text/javascript" });
  const url = `${URL.createObjectURL(blob)}#t=${Date.now()}`;
  try {
    // The entry is bundle output minted as a Blob URL at runtime: no
    // static import can name it, so the shape below is narrowed, not cast.
    const loaded: unknown = await import(/* @vite-ignore */ url);
    const exposed: EntryModuleShape = isEntryModuleShape(loaded) ? loaded : {};
    const mount = isMountFn(exposed.mount)
      ? exposed.mount
      : isMountFn(exposed.default)
        ? exposed.default
        : null;
    const cleanup = mount?.(container);
    if (isCleanupFn(cleanup)) {
      releaseMountedEntry = cleanup;
    } else if (isVentMessage(cleanup)) {
      const dispose = cleanup["dispose"];
      if (isCleanupFn(dispose)) {
        releaseMountedEntry = (): void => {
          dispose();
        };
      }
    }
    clearErrorOverlay();
  } finally {
    URL.revokeObjectURL(url);
  }
}

function watchUpdates(): void {
  // A later bundle (an editor edit, another tab's rebuild) remounts the app
  // in place when the page hosts `#app` directly; a workspace document that
  // loaded its bundle via a module script still reloads for fresh bytes (the
  // boot's own initial rebuild never broadcasts, so the first update seen
  // here is always newer).
  if ("serviceWorker" in navigator && window.top === window) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data: unknown = event.data;
      if (isVentMessage(data) && data["kind"] === "vent-hmr-update") {
        // Multi-embed isolation: a `vent-hmr-update` naming another
        // `?id=` workspace is not ours — ignore it so sibling embeds sharing
        // one Service Worker never cross-remount.
        const incoming = data["workspaceId"];
        if (
          typeof incoming === "string" &&
          incoming !== "" &&
          incoming !== client.workspaceId
        ) {
          return;
        }
        const host = document.getElementById("app");
        if (host !== null && !hasVentHost()) {
          void mountEntryInPage(host);
        } else {
          window.location.reload();
        }
      }
    });
  }
}

const OVERLAY_ID = "vent-error-overlay";

function firstStackLine(stack: string | undefined): string {
  if (stack === undefined) return "";
  const lines = stack.split("\n");
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
}

// The only DOM the boot adds outside `#app`: a fixed-position overlay naming
// the runtime error and its first stack line, with a dismiss button. The next
// successful entry mount removes it; edits that fix the fault clear it
// through the same path the app re-renders on.
function showErrorOverlay(message: string, stack: string | undefined): void {
  if (hasVentHost()) return;
  let overlay = document.getElementById(OVERLAY_ID);
  if (overlay === null) {
    overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute("data-testid", OVERLAY_ID);
    overlay.setAttribute(
      "style",
      "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;" +
        "background:#1a0505;color:#ffb4b4;font:12px/1.5 monospace;" +
        "padding:8px 12px;border-top:2px solid #ff5555;" +
        "white-space:pre-wrap;word-break:break-word;",
    );
    const dismiss = document.createElement("button");
    dismiss.textContent = "dismiss";
    dismiss.setAttribute("data-testid", "vent-error-dismiss");
    dismiss.setAttribute(
      "style",
      "float:right;background:#3a0a0a;color:#ffb4b4;border:1px solid #ff5555;",
    );
    dismiss.addEventListener("click", () => {
      document.getElementById(OVERLAY_ID)?.remove();
    });
    overlay.appendChild(dismiss);
    const body = document.createElement("div");
    body.setAttribute("data-testid", "vent-error-text");
    overlay.appendChild(body);
    document.body.appendChild(overlay);
  }
  const body = overlay.querySelector('[data-testid="vent-error-text"]');
  const first = firstStackLine(stack);
  const text = first === "" ? message : `${message}\n${first}`;
  if (body !== null) body.textContent = text;
  else overlay.textContent = text;
}

export function clearErrorOverlay(): void {
  if (typeof document === "undefined") return;
  document.getElementById(OVERLAY_ID)?.remove();
}

function watchErrors(): void {
  window.addEventListener("error", (event) => {
    const message = event.message !== "" ? event.message : "uncaught error";
    const stack = event.error instanceof Error ? event.error.stack : undefined;
    showErrorOverlay(message, stack);
  });
  window.addEventListener(
    "unhandledrejection",
    (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const message =
        reason instanceof Error
          ? reason.message !== ""
            ? reason.message
            : "unhandled rejection"
          : typeof reason === "string" && reason !== ""
            ? reason
            : "unhandled rejection";
      const stack = reason instanceof Error ? reason.stack : undefined;
      showErrorOverlay(message, stack);
    },
  );
}

async function waitForControl(): Promise<void> {
  // The shell does not serve `/dist/*`; only the SW does, from OPFS. Wait
  // for SW control before touching the bundle so the first load never 404s
  // it. A missing SW still boots after timeout.
  if ("serviceWorker" in navigator) {
    const deadline = Date.now() + 15000;
    while (
      navigator.serviceWorker.controller === null &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function boot(): Promise<void> {
  // When a host shell (`[data-vent-host]`) owns this document, the host
  // entry mounts its own UI and renders `<App />` in-page itself, so the
  // standalone app boot below must not compete for `#app`.
  if (hasVentHost()) return;
  await client.ready;
  watchErrors();
  watchUpdates();
  await waitForControl();
  // Claiming does not re-run the shell's HTML, so the first load may still
  // be the bootstrap shell: one session-bounded reload lets the SW serve the
  // workspace's own index.html with runtime + bundle injected. After `ready`
  // the bundle is complete and the SW controls this origin, so the reloaded
  // document reads complete bytes from OPFS instead of a torn write.
  const bootKey =
    window.location.search === ""
      ? "vent-booted"
      : `vent-booted:${window.location.search}`;
  const hasBundleScript =
    document.querySelector(`script[src^="${DIST_URL_PREFIX}"]`) !== null;
  if (
    !hasBundleScript &&
    document.getElementById("app") === null &&
    sessionStorage.getItem(bootKey) === null
  ) {
    sessionStorage.setItem(bootKey, "1");
    window.location.reload();
    return;
  }
  const ventGlobal: unknown = window;
  if (isVentMessage(ventGlobal)) {
    ventGlobal["__vent"] = client;
  }
  const host = document.getElementById("app");
  if (host !== null) {
    if (!hasBundleScript) {
      await mountEntryInPage(host);
    }
    return;
  }
  if (!hasBundleScript) {
    const fallback = document.createElement("script");
    fallback.type = "module";
    fallback.src = `${DIST_URL_PREFIX}app.js`;
    document.body.appendChild(fallback);
  }
}

void boot();
