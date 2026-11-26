// packages/vent/src/sw/ops_app.ts — the Hono core over vent's contract.
//
// A single Hono application composed from the packages' contracts, mounted
// in the page realm beside the live client: the oRPC handler plus the
// health route and the miss envelope. Config-mounted routes register with
// full paths through `VentConfig.server.mount`. The app answers `fetch`
// directly in-process — handlers call the bound client with zero hops —
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import type { VentPageClient } from "../page/client.ts";
import { ventRouter, type VentRouterContext } from "../contract/router.ts";
import { OPS_PREFIX } from "./paths.ts";

export { OPS_PREFIX };

/** A config-mounted route or middleware registration. Full paths only. */
export type VentServerMount = (app: Hono) => void;

/**
 * Creates the ops app: the oRPC handler over `ventRouter`, the health
 * route, and the miss envelope. `client` is the live page client —
 * handlers call it directly, never through a relay. Mounts run last so
 * config routes can observe (never shadow) the contract procedures.
 */
export function createVentApp(deps: {
  readonly client: VentPageClient;
  readonly mounts?: ReadonlyArray<VentServerMount> | undefined;
}): Hono {
  const handler = new RPCHandler(ventRouter);
  const app = new Hono();
  // Health is a route, not a procedure: it is not in the contract and has
  // no typed client method. Registered first, because the procedure
  // catch-all below would otherwise claim the path and find no procedure
  // named health.
  app.get(`${OPS_PREFIX}/health`, (c) => c.json({ ok: true }));
  app.all(`${OPS_PREFIX}/*`, async (c) => {
    const context: VentRouterContext = { client: deps.client };
    const { matched, response } = await handler.handle(c.req.raw, {
      prefix: OPS_PREFIX,
      context,
    });
    if (matched) return response;
    return c.json({ ok: false, code: "unknown-route", route: c.req.path }, 404);
  });
  for (const mount of deps.mounts ?? []) mount(app);
  app.notFound((c) =>
    c.json({ ok: false, code: "unknown-route", route: c.req.path }, 404),
  );
  app.onError((error, c) =>
    c.json(
      {
        ok: false,
        code: "internal",
        message: error instanceof Error ? error.message : String(error),
      },
      500,
    ),
  );
  return app;
}
