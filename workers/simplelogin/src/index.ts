// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. Aliases, mailboxes and contacts are the person's addresses and who they
// write to, so this worker keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events, forgetting } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "SimpleLogin email aliases as functions: an alias for a site in one call, aliases, contacts and reverse aliases, mailboxes, domains, settings and plan, for any SimpleLogin account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the events and the polls behind them, and the description connect needs,
// registered when the worker starts. The settings layer sits between them and the connection.
runMain(
  Layer.mergeAll(
    functions,
    ...events.map((event) => event.layer),
    forgetting,
    service.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
