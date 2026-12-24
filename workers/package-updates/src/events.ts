// Tells an open Workers page in iii's console that its notes are old. The state worker says when the
// updater wrote, the engine when somebody new listens.
import { Effect, Layer, Schema } from "effect";
import {
  EvlogLogger,
  implement,
  isObserved,
  observe,
  raise,
  serve,
} from "iii-effect";

import { lookAgain, onChanged, Report } from "./contracts.ts";
import { decodeWritten, reportOf, SLOT } from "./status.ts";

const same = Schema.toEquivalence(Schema.NullOr(Report));

export const onChangedLive = implement(onChanged, (event) =>
  Effect.succeed(event)
);

const lookAgainLive = implement(lookAgain, ({ input: write }) =>
  Effect.gen(function* tellWhoListens() {
    if (write === undefined) {
      yield* raise(onChanged, { cause: "observer" });
      return {};
    }
    // What status answers, not what was stored: a change nobody can read is none.
    const changed = !same(
      reportOf(decodeWritten(write.old_value)),
      reportOf(decodeWritten(write.new_value))
    );
    const log = yield* EvlogLogger;
    log.set({ updates: { changed } });
    if (changed && (yield* isObserved(onChanged))) {
      yield* raise(onChanged, { cause: "report" });
    }
    return {};
  })
);

/** The two observers behind the event, active once this layer is built. */
export const watching = Layer.effectDiscard(
  Effect.gen(function* watchReport() {
    yield* observe(
      {
        capture: [],
        filters: {
          "input.function_id": { $eq: onChanged.id },
          "input.state": { $eq: "active" },
        },
        function_id: "engine::on-observers-changed",
      },
      lookAgain,
      { id: `${lookAgain.id}@observers` }
    );
    yield* observe(
      {
        capture: ["input"],
        filters: {
          "input.key": { $eq: SLOT.key },
          "input.scope": { $eq: SLOT.scope },
        },
        function_id: "state::on-changed",
      },
      lookAgain,
      { id: `${lookAgain.id}@state` }
    );
  })
).pipe(Layer.provideMerge(serve(lookAgainLive)));
