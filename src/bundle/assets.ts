// packages/vent/src/bundle/assets.ts — workspace asset classification + URLs.
//
// Data and pure minters with zero toolchain imports: the bundler (`bundle.ts`,
// `single_thread.ts`) stubs imported assets through `assetStub`, and a preview
// host mints blob MIME lookups through `ASSET_MIME` — both without dragging
// Rolldown/sucrase into the importer's graph (the embed host chunk gate
// forbids static toolchain edges).

/** The mime a binary asset's data URL carries. */
export const ASSET_MIME: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ico": "image/x-icon",
};

/** Whether a path is a module the browser can run, rather than an asset. */
export const ASSET_STUB_RE =
  /\.(css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|wasm|mp4|webm|mp3|wav)$/;

export function isAssetStubPath(path: string): boolean {
  return ASSET_STUB_RE.test(path) && !path.endsWith(".css");
}

export function isModulePath(path: string): boolean {
  return !ASSET_STUB_RE.test(path);
}

/** Encodes base64 without node:Buffer — document realm only. */
export function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * A workspace asset file as a `data:` URL: the preview child is an opaque
 * `doc.write` document the SW never controls, so root-relative refs it can
 * only see as bundle/HTML strings (`<use href="/icons.svg#…">`) inline at
 * mount time instead of fetching. One minter beside the bundler's
 * `assetStub` (which emits a module); this emits the bare URL.
 */
export function assetDataUrl(
  path: string,
  bytes: Uint8Array,
  encode: (bytes: Uint8Array) => string = base64Encode,
): string {
  const dot = path.lastIndexOf(".");
  const mime =
    dot === -1
      ? "application/octet-stream"
      : (ASSET_MIME[path.slice(dot)] ?? "application/octet-stream");
  return `data:${mime};base64,${encode(bytes)}`;
}

/**
 * An asset as a module: it exports its own bytes as a data URL, so a module
 * that imports an image gets its URL and the bundle still builds. Shared
 * with the single-threaded linker, which must stub assets identically —
 * feeding raw SVG bytes to the JSX transform compiles them into
 * `React.createElement` calls against a bare `react` import (see the
 * `javascript.svg` corpus finding).
 */
export function assetStub(
  path: string,
  text: string,
  blob: Uint8Array | undefined,
  encode: (bytes: Uint8Array) => string = base64Encode,
): string {
  const bytes = blob ?? new TextEncoder().encode(text);
  return `export default ${JSON.stringify(assetDataUrl(path, bytes, encode))};\n`;
}

/**
 * A relative import naming `node_modules/` addresses the registry, not a
 * workspace file: tarballs never ship `node_modules/`, so a climb like
 * `../node_modules/todomvc-app-css/index.css` is the workspace's copy of a
 * registry file. Returns the bare remainder after the LAST segment (nested
 * `node_modules/` nest), else null.
 */
export function mapNodeModulesClimb(
  source: string,
  _importer: string,
): string | null {
  const marker = "node_modules/";
  const cut = source.lastIndexOf(marker);
  if (cut === -1) return null;
  const rest = source.slice(cut + marker.length);
  return rest === "" ? null : rest;
}

/**
 * Scopes workspace stylesheet selectors to the app mount container so a
 * workspace `body` selector keeps painting `<body>` standalone while only
 * styling `#app` or the preview host when a host shell is mounted.
 */
export function scopeWorkspaceCss(css: string): string {
  const scope = "#app, [data-vent-preview]";
  const pattern = new RegExp(
    "(^|[\\s,{}>+~])(body|html|:root)(?=[\\s,{.:#>+~\\[|$])",
    "g",
  );
  return css.replace(
    pattern,
    (_match: string, prefix: string, token: string): string => {
      const guard = ":not(:has([data-vent-host]))";
      const guarded =
        token === "body"
          ? `body${guard}`
          : token === "html"
            ? `html${guard}`
            : `:root${guard}`;
      return `${prefix}${guarded}, ${scope}`;
    },
  );
}

/** Emits the DOM `<style data-vent-css>` ESM module Rolldown bundles for CSS imports. */
export function cssStyleInjectionModule(id: string, scopedCss: string): string {
  const idJson = JSON.stringify(id);
  const cssJson = JSON.stringify(scopedCss);
  return `if (typeof document !== "undefined") {\n  let el = document.querySelector("style[data-vent-css=" + JSON.stringify(${idJson}) + "]");\n  if (!el) {\n    el = document.createElement("style");\n    el.setAttribute("data-vent-css", ${idJson});\n    document.head.appendChild(el);\n  }\n  el.textContent = ${cssJson};\n}\nexport default ${cssJson};\n`;
}
