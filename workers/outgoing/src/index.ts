// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { Bucket, bucket } from "./bucket.ts";
import { putLive } from "./put.ts";
import { settings } from "./settings.ts";
import { sweepLive } from "./sweep.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Puts a file of an agent's own chat or browser tab where another worker can send it.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(putLive), sweepLive).pipe(
    Layer.provide(
      Layer.succeed(Bucket, bucket(process.env.OUTGOING_BUCKET ?? "outgoing"))
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
