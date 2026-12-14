// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (what they
// watch, follow and have saved), so it keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  describeFollowingLive,
  describeMembershipChangeLive,
  nebulaLive,
  sending,
  spending,
  watchingLive,
} from "./functions.ts";
import { WORKER_DESCRIPTION } from "./refusals.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description: WORKER_DESCRIPTION,
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(
      ...watchingLive,
      ...nebulaLive,
      describeMembershipChangeLive,
      describeFollowingLive
    ),
    spending,
    sending
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
