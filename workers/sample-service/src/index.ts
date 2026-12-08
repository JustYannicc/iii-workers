import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { listItemsLive } from "./functions.ts";
import { service } from "./service.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. A service worker returns what it reads from a person's account, so it
// keeps payloads out; only a worker whose inputs and outputs hold nothing private leaves this out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Sample Service's items as functions, for any Sample Service account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(serve(listItemsLive), service.registered).pipe(
    Layer.provide(worker)
  )
);
