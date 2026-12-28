// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer, Schedule } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { chatNoticeLive } from "./chat-notice.ts";
import { noticesLive } from "./notices.ts";
import { decisionOrigin } from "./ntfy.ts";
import { report, statusLive, sweep } from "./outbox.ts";
import { receiptLive, withdrawLive } from "./receipts.ts";
import { notifyLive } from "./send.ts";
import { statusChangedLive, statusUpdates } from "./status-change.ts";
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
    Effect.gen(function* configure() {
      if (decisionOrigin(process.env.INBOX_DECIDE_URL ?? "") === undefined) {
        return yield* Effect.fail(
          "INBOX_DECIDE_URL must be an HTTPS origin for device alerts"
        );
      }
      yield* checkNamespace.pipe(
        Effect.retry({ times: 5, schedule: Schedule.spaced("1 second") })
      );
      return Layer.merge(
        serve(
          notifyLive,
          statusLive,
          statusChangedLive,
          receiptLive,
          withdrawLive,
          noticesLive,
          chatNoticeLive
        ),
        sweep().layer
      ).pipe(Layer.provide(statusUpdates(report)));
    })
  );
runMain(
  (process.env.NOTIFY_BACKEND === "ntfy"
    ? phone()
    : serve(
        notifyLive,
        statusLive,
        statusChangedLive,
        receiptLive,
        withdrawLive,
        noticesLive,
        chatNoticeLive
      )
  ).pipe(Layer.provide(worker))
);
