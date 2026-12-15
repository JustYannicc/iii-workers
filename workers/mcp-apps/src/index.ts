// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, observe, runMain, serve } from "iii-effect";
import { HttpRequest, routeObserverId } from "iii-effect-adapters/http-api";

import manifest from "../package.json" with { type: "json" };
import { MCP_PATH, mcp } from "./contracts.ts";
import {
  approvalResolvedLive,
  heldCallsLayer,
  observeResolutions,
} from "./held.ts";
import { mcpLive } from "./mcp.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Offers each app's functions that have a view to MCP hosts, one MCP address per app.",
  name: manifest.name,
  version: manifest.version,
});

// POST /mcp/:app on iii's http worker reaches mcp-apps::mcp. The observer's id is stable, so a door
// that restarts takes its route back.
const route = Layer.effectDiscard(
  observe(
    {
      args: { method: "POST", path: MCP_PATH },
      function_id: "http::on-request",
    },
    mcp,
    {
      id: routeObserverId({
        description: mcp.description,
        id: mcp.id,
        input: HttpRequest,
        method: "POST",
        path: MCP_PATH,
      }),
    }
  ).pipe(Effect.orDie)
);

runMain(
  Layer.mergeAll(route, observeResolutions).pipe(
    Layer.provideMerge(serve(mcpLive, approvalResolvedLive)),
    Layer.provide(Layer.mergeAll(settings.layer, heldCallsLayer)),
    Layer.provide(worker)
  )
);
