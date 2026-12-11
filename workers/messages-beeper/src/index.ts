import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// Every answer holds a person's chats and other people's messages. The SDK would copy each
// function's input and output into the engine's traces, which anyone who can read traces sees.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

// It reaches Beeper Desktop through connect, as the connected Beeper account, so it runs
// anywhere on the engine; it never holds Beeper's token.
const worker = layer({
  description:
    "A person's chats on every network Beeper connects, through the Beeper Desktop API, as a backend of messages.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(...functions), events, service.registered).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
