// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer, Schedule } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { statusLive, sweep } from "./outbox.ts";
import { receiptLive, withdrawLive } from "./receipts.ts";
import { notifyLive } from "./send.ts";
import { checkNamespace } from "./store.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Tells the person something on a chat they already read, with a title, a body, how urgent it is, a link and actions.",
  name: manifest.name,
  version: manifest.version,
});

const phone = () =>
  Layer.unwrap(
    checkNamespace.pipe(
      Effect.retry({ times: 5, schedule: Schedule.spaced("1 second") }),
      Effect.as(
        Layer.merge(
          serve(notifyLive, statusLive, receiptLive, withdrawLive),
          sweep().layer
        )
      )
    )
  );
runMain(
  (process.env.NOTIFY_BACKEND === "ntfy"
    ? phone()
    : serve(notifyLive, statusLive, receiptLive, withdrawLive)
  ).pipe(Layer.provide(worker))
);
