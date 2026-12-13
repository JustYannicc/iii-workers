// When the follower looks at the server: every poll_seconds, and only while a Plex server account
// is connected in connect. Whether one is, connect is asked once at start, again when it says an
// account changed (connect::accounts::on-changed) and when the engine connection comes back;
// never on the interval. Without one, nothing is asked and nothing is logged. A server that does
// not answer is looked at less often, doubling up to the cap changes() uses.
import { accountChanged, listAccounts } from "connect/contracts";
import { Duration, Effect, Latch, Layer, Schedule, Stream } from "effect";
import { call, implement, observe, reconnects } from "iii-effect";

import { checkPlays, onAccountChanged } from "./contracts.ts";
import { server } from "./service.ts";
import { settings } from "./settings.ts";

/** The longest wait between looks at a server that does not answer, as changes() has it. */
const MAX_BACKOFF = Duration.minutes(30);
/** While poll_seconds is 0, how often the setting is read again. */
const OFF_RECHECK = Duration.minutes(1);

/** The wait after `failures` looks in a row the server did not answer. */
const nextWait = (every: Duration.Duration, failures: number) =>
  failures === 0
    ? every
    : Duration.min(
        Duration.times(every, 2 ** Math.min(failures, 8)),
        MAX_BACKOFF
      );

export const makePolling = () => {
  // Open while a Plex server account is connected: the loop waits on it, asking nobody.
  const connected = Latch.makeUnsafe(false);

  /** Asks connect once whether a Plex server account is connected, and opens or closes the latch. */
  const learn = call(listAccounts, { service: server.id }).pipe(
    Effect.map(({ accounts }) =>
      accounts.some(({ status }) => status === "connected")
    ),
    Effect.tap((now) => (now ? connected.open : connected.close))
  );

  const accountChangedLive = implement(onAccountChanged, ({ input }) =>
    input.service === server.id
      ? learn.pipe(
          // connect did not answer: what was known stands, and the next change asks again.
          Effect.catch(() => Effect.succeed(connected.isOpen())),
          Effect.map((following) => ({ following }))
        )
      : Effect.succeed({ following: connected.isOpen() })
  );

  // While connect is not up there is nothing to follow: ask again later, quietly.
  const quietly = Schedule.exponential("2 seconds").pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, MAX_BACKOFF))
    )
  );

  const told = Effect.gen(function* hear() {
    yield* observe(
      {
        capture: ["input"],
        filters: { "input.service": { $eq: server.id } },
        function_id: accountChanged.id,
      },
      onAccountChanged,
      { id: onAccountChanged.id }
    ).pipe(
      Effect.tapError(({ message }) =>
        Effect.logDebug(
          `connect's account changes are not heard yet: ${message}`
        )
      ),
      Effect.retry(quietly)
    );
    // An account linked before the observer was active, or while the engine was away.
    yield* learn.pipe(Effect.retry(quietly), Effect.ignore);
    yield* Effect.forkScoped(
      reconnects.pipe(Stream.runForEach(() => Effect.ignore(learn)))
    );
  });

  const loop = Effect.gen(function* poll() {
    let following = false;
    let failures = 0;
    for (;;) {
      if (!connected.isOpen()) {
        following = false;
        failures = 0;
      }
      yield* connected.await;
      const { poll_seconds } = yield* settings.get;
      if (poll_seconds === 0) {
        following = false;
        yield* Effect.sleep(OFF_RECHECK);
        continue;
      }
      if (!following) {
        following = true;
        yield* Effect.logInfo(
          `following plays on the Plex server every ${poll_seconds} seconds`
        );
      }
      const looked = yield* call(checkPlays, {}, { timeout: "5 minutes" }).pipe(
        Effect.result
      );
      failures = looked._tag === "Success" ? 0 : failures + 1;
      const wait = nextWait(Duration.seconds(poll_seconds), failures);
      if (looked._tag === "Failure") {
        yield* Effect.logWarning(
          `the Plex server could not be checked: ${looked.failure.message}; next look in ${Duration.format(wait)}`
        );
      }
      yield* Effect.sleep(wait);
    }
  });

  /** Hears connect, then follows while a Plex server account is connected. */
  const polling = Layer.effectDiscard(
    Effect.gen(function* start() {
      yield* Effect.forkScoped(told);
      yield* Effect.forkScoped(loop);
    })
  );

  return { accountChangedLive, polling };
};
