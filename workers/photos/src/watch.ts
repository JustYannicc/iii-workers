// Hearing of photos added outside photos::add (a phone backing up, the library's own app): while
// something observes photos::on-added, every `watchSeconds` each library is looked at
// (photos::libraries::look, look.ts), which raises the event for photos it had not seen.
//
// Looking finds most photos, not all (the README names the cases). An event is raised at least
// once, but for one given up after raiseAttempts raises that may have landed, which is reported
// with its event_id; observers deduplicate on event_id. The engine tells each observer of each
// raise once and does not retry one that fails or is away, so an observer that must not miss a
// photo reconciles with photos::list.
import { Cause, Effect, Layer, Record } from "effect";
import { call } from "iii-effect";

import { look, onAdded } from "./contracts.ts";
import { settings } from "./settings.ts";
import { functionsInfo } from "./versions.ts";

const observed = call(functionsInfo, { function_ids: [onAdded.id] }).pipe(
  Effect.map(({ functions }) =>
    functions.some((each) => (each.observer_count ?? 0) > 0)
  )
);

/** One poll: nothing unless something observes photos::on-added. Answers how many it raised. */
export const poll = Effect.gen(function* polled() {
  const watched = yield* observed.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `photos: could not ask the engine who observes photos::on-added: ${Cause.pretty(cause)}`
      ).pipe(Effect.as(false))
    )
  );
  // Not before settings photos accepts are read: the defaults may name other libraries.
  if (!watched || !(yield* settings.loaded)) {
    return 0;
  }
  const { libraries } = yield* settings.get;
  const counts = yield* Effect.forEach(Record.keys(libraries), (library) =>
    call(look, { library }).pipe(
      Effect.map(({ raised }) => raised),
      // Anything, a defect included: one library never stops the others or the next poll.
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `photos: could not look at ${library} for new photos: ${Cause.pretty(cause)}`
        ).pipe(Effect.as(0))
      )
    )
  );
  return counts.reduce((sum, each) => sum + each, 0);
}).pipe(Effect.withSpan("photos.watch"));

// A change of watchSeconds is noticed within this long.
const SLICE = 60;

/** Polls for as long as the worker runs, every `watchSeconds`; 0 turns it off. */
export const watching = Layer.effectDiscard(
  Effect.gen(function* loop() {
    let waited = 0;
    while (true) {
      yield* Effect.sleep(`${SLICE} seconds`);
      waited += SLICE;
      const { watchSeconds } = yield* settings.get;
      if (watchSeconds > 0 && waited >= watchSeconds) {
        waited = 0;
        yield* poll.pipe(Effect.catchCause(() => Effect.void));
      }
    }
  }).pipe(Effect.forkScoped)
);
