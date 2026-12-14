// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { homeAssistantLive } from "./ha/backend.ts";
import { connectAccount } from "./ha/connect.ts";
import { webSocketTransport } from "./ha/wire.ts";
import { reportStateChanges } from "./report.ts";
import { homeAssistant } from "./service.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Home Assistant as a backend of the home layer, over its WebSocket API.",
  name: manifest.name,
  version: manifest.version,
});

// Home Assistant's address and token come from Connect, read at every connection; until a person
// links an account, every call fails with needs_connect_account.
const backend = homeAssistantLive.pipe(
  Layer.provide(connectAccount),
  Layer.provide(webSocketTransport)
);

runMain(
  Layer.mergeAll(functions, reportStateChanges, homeAssistant.registered).pipe(
    Layer.provide(backend),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
