// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events } from "./events.ts";
import { functions } from "./functions.ts";
import { watchingHealth } from "./health.ts";
import { machineLayer } from "./machine.ts";
import { registered } from "./registration.ts";
import { settings } from "./settings.ts";
import { sweeping, watchingTabs } from "./sign-in-registry.ts";
import { sitesRegistered } from "./sites.ts";

// It reaches the homeserver and the bridges on this machine's loopback, with the tokens named in
// its environment and resolved through iii's secrets; the bridges keep the networks' sessions.
const worker = layer({
  connections: manifest.connections,
  description:
    "A person's own chats on WhatsApp and other networks, through bridges running on this machine, as a backend of messages.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(...functions),
    events,
    sweeping,
    watchingHealth,
    watchingTabs,
    registered,
    sitesRegistered
  ).pipe(
    Layer.provide(settings.layer),
    Layer.provide(machineLayer),
    Layer.provide(worker)
  )
);
