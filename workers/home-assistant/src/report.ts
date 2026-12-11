// Every state change Home Assistant reports, passed to the home layer in batches: what arrived
// within a fifth of a second, at most a thousand to a call. The layer decides which to raise as
// home::on-change; nothing is filtered here. A failed report is logged and the next one goes on.
// The report names no backend: the layer takes it from the calling worker, this one.
import { Effect, Layer, Stream } from "effect";
import { reportChanges } from "home/provider";
import type { Change } from "home/shapes";
import { call } from "iii-effect";

import { HomeAssistant } from "./ha/backend.ts";
import { changeOf } from "./model.ts";

const BATCH = 1000;
const WINDOW = "200 millis";

export const reportStateChanges = Layer.effectDiscard(
  Effect.gen(function* report() {
    const ha = yield* HomeAssistant;
    yield* ha.changes.pipe(
      Stream.groupedWithin(BATCH, WINDOW),
      Stream.runForEach((events) =>
        Effect.gen(function* send() {
          const reg = yield* ha.registry;
          const changes = events
            .map((event) => changeOf(reg, event))
            .filter((change): change is Change => change !== null);
          if (changes.length > 0) {
            yield* call(reportChanges, { changes });
          }
        }).pipe(
          // The reason by its code alone: a refusal's message may quote the changes.
          Effect.catch((error) =>
            Effect.logWarning(
              `${events.length} state changes were not reported to the home layer: ${
                error._tag === "CallFailed" ? error.code : error.reason
              }`
            )
          )
        )
      ),
      Effect.forkScoped
    );
  })
);
