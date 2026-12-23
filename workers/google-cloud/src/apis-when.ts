// When the needed APIs are looked at by themselves. Everything that may change what is needed (an
// account connected, a Google service registered, the start, the schedule) only asks for a look; one
// fiber takes the asks, a burst of them as one, and tells the person what the look found for them.
import { accountChanged, registerService } from "connect/contracts";
import { Clock, Duration, Effect, Layer, Queue, Ref, Schedule } from "effect";
import { asUnit, observe, saidOnce, sayingChanges } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import { ensureApis, lookAgain } from "./apis.contracts.ts";
import { ask, lookOnce, Looks } from "./apis.ts";
import { NEEDED_APIS } from "./needed-apis.ts";
import { settings } from "./settings.ts";
import { tellPerson } from "./tell.ts";

/** How long asks are gathered: every Google worker registers as the engine starts. */
const GATHER = Duration.seconds(5);

/** The net under the events: asks for a look when none settled for checkEveryMinutes. */
export const tick = schedule(
  {
    cron: "*/5 * * * *",
    description:
      "Asks for a look at the needed Google APIs when the last one is checkEveryMinutes old.",
    id: "google-cloud::apis::tick",
  },
  () =>
    Effect.gen(function* ticking() {
      const { settled } = yield* Looks;
      const { checkEveryMinutes } = yield* settings.get;
      const last = yield* Ref.get(settled);
      const now = yield* Clock.currentTimeMillis;
      if (last === undefined || now - last >= checkEveryMinutes * 60_000) {
        yield* ask;
      }
    })
);

const turn = Effect.gen(function* turn() {
  const { asks } = yield* Looks;
  yield* Queue.take(asks);
  yield* Effect.sleep(GATHER);
  yield* Queue.clear(asks);
  yield* lookOnce(false).pipe(
    Effect.tap(tellPerson),
    asUnit(`${ensureApis.id}#by-itself`, {}),
    saidOnce("looking at the needed Google APIs")
  );
});

// Both sources are connect's, which may start after this worker, so each is tried until it holds.
const hears = (
  what: string,
  source: Parameters<typeof observe>[0],
  id: string
) =>
  observe(source, lookAgain, { id }).pipe(
    sayingChanges(`observing ${what}`),
    Effect.retry(Schedule.spaced("30 seconds")),
    // What happened before the observer held is looked at now.
    Effect.andThen(ask),
    Effect.forkScoped
  );

/** Looks at the start, whenever something may need another API, and on every ask of the tick. */
export const keeping = Layer.effectDiscard(
  Effect.gen(function* keep() {
    yield* hears(
      "connect's account changes",
      {
        filters: { "input.status": { $eq: "connected" } },
        function_id: accountChanged.id,
      },
      `${lookAgain.id}@account`
    );
    // Connect raises no event for its services; a worker's registration is the call that adds one.
    yield* hears(
      "connect's service registrations",
      {
        filters: { "input.id": { $in: [...NEEDED_APIS.keys()] } },
        function_id: registerService.id,
      },
      `${lookAgain.id}@service`
    );
    yield* ask;
    yield* turn.pipe(Effect.forever, Effect.forkScoped);
  })
);
