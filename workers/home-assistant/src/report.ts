// Every state change Home Assistant reports, passed to the home layer in batches: what arrived
// within a fifth of a second, at most a thousand to a call. The layer decides which to raise as
// smart-home::on-change; nothing is filtered here. A failed report is logged and the next one goes on.
// The report names no backend: the layer takes it from the calling worker, this one.
import { Effect, Layer, Stream } from "effect";
import { call, sayOnChange } from "iii-effect";
import { reportChanges } from "smart-home/provider";
import type { Change } from "smart-home/shapes";

import { HomeAssistant } from "./ha/backend.ts";
import { changeOf } from "./model.ts";

/** What the reporting stream says when it fails or works again, once per change. */
const REPORTING = "reporting state changes to the home layer";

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
          yield* sayOnChange(REPORTING, undefined);
        }).pipe(
          // Said once per code, not for every batch: a layer that refuses (HOME_BACKENDS does not
          // name this worker) or is down would otherwise log several lines a second. The code
          // alone: a refusal's message may quote the changes.
          Effect.catch((error) =>
            sayOnChange(
              REPORTING,
              error._tag === "CallFailed" ? error.code : error._tag
            )
          )
        )
      ),
      Effect.forkScoped
    );
  })
);
