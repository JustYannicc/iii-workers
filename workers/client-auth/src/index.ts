// Keeps every function's input and output out of the engine's traces, whatever the environment says:
// rbac-proxy hands client-auth::authenticate the upgrade's headers, the bearer among them.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { deploymentLayer } from "./deployment.ts";
import {
  authenticateLive,
  checkLive,
  refuseObserverLive,
  selfLive,
  statusLive,
} from "./handlers.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Checks a client's key for rbac-proxy and says which functions it may call.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(
    authenticateLive,
    selfLive,
    checkLive,
    refuseObserverLive,
    statusLive
  ).pipe(Layer.provide(deploymentLayer), Layer.provide(worker))
);
