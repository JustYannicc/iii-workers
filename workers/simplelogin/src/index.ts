import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. Aliases, mailboxes and contacts are the person's addresses and who they
// write to, so this worker keeps payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "SimpleLogin email aliases as functions: an alias for a site in one call, aliases, contacts and reverse aliases, mailboxes, domains, settings and plan, for any SimpleLogin account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
