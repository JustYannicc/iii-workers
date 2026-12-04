import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import { greetLive, welcomeLive } from "./greet.ts";

// The engine address comes from III_URL; with none set the SDK uses the local default.
const worker = layer({
  description: "Proves a worker can register with the engine and be called.",
  name: "signalbox-hello",
});

runMain(serve(greetLive, welcomeLive).pipe(Layer.provide(worker)));
