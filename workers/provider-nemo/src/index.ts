import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { transcribeLive } from "./handler.ts";
import { endpoint } from "./recognition.ts";
import { registration } from "./router.ts";

const server = endpoint(process.env.NEMO_ASR_PORT, process.env.NEMO_ASR_MODEL);
const worker = layer({
  connections: manifest.connections,
  description: "Transcribe speech with a local NeMo-Speech.cpp recognizer.",
  name: manifest.name,
  version: manifest.version,
});
runMain(
  server
    ? Layer.merge(
        serve(transcribeLive(server)),
        registration(server.model)
      ).pipe(Layer.provide(worker))
    : Layer.effectDiscard(
        Effect.die(
          new Error(
            "Set NEMO_ASR_PORT and NEMO_ASR_MODEL for the local speech recognizer."
          )
        )
      )
);
