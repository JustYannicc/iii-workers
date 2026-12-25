// One look at a thing, kept from doing harm to the others: a defect in the worker's look, or a look
// that never ends, is that thing's failure alone.
import { Clock, Duration, Effect } from "effect";

import { WatchRefused, WatchUnreadable } from "./watch-contract.ts";
import type { LookFailure } from "./watch-options.ts";
import type { Judge, Seen } from "./watch-record.ts";
import { askedForRest } from "./watch-rest.ts";
import type { resting } from "./watch-rest.ts";

const MOST_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOOK_LIMIT = Duration.seconds(30);
// A caller waits 30 s for its answer unless it says otherwise; writing takes some of that.
const ANSWER_LIMIT = Duration.seconds(25);

export const lookWithin =
  <Thing, Snapshot, E extends LookFailure, R>(
    prefix: string,
    look: (
      thing: Thing,
      before: Seen<Snapshot> | undefined
    ) => Effect.Effect<Seen<Snapshot>, E, R>
  ) =>
  (thing: Thing, before: Seen<Snapshot> | undefined) =>
    look(thing, before).pipe(
      Effect.mapError((failure): LookFailure => failure),
      Effect.timeoutOrElse({
        duration: LOOK_LIMIT,
        orElse: () =>
          Effect.fail<LookFailure>({
            _tag: "ServiceUnavailable",
            message: `no answer within ${Duration.format(LOOK_LIMIT)}`,
          }),
      }),
      Effect.catchDefect((defect) =>
        Effect.logError(`${prefix}: a look broke`, defect).pipe(
          Effect.andThen(
            Effect.fail<LookFailure>({
              message: "the worker could not make sense of the answer",
            })
          )
        )
      )
    );

/**
 * What a call asks of the service about a thing: refused while the service wants to be left alone
 * about it, and a failure says from when on that is.
 */
export const askingFor =
  <Thing>(rests: ReturnType<typeof resting<Thing>>) =>
  <A, E extends LookFailure, R>(thing: Thing, ask: Effect.Effect<A, E, R>) =>
    Effect.gen(function* askForCall() {
      const rest = rests.msOf(thing, yield* Clock.currentTimeMillis);
      if (rest > 0) {
        return yield* new WatchUnreadable({ reason: askedForRest(rest) });
      }
      return yield* ask.pipe(
        Effect.tapError((failure) =>
          Effect.gen(function* noteWait() {
            rests.note(thing, yield* Clock.currentTimeMillis, failure);
          })
        ),
        Effect.mapError(
          (failure) => new WatchUnreadable({ reason: failure.message })
        )
      );
    });

/**
 * Fails once a call made at `askedAt` has taken too long: its caller may have given up, and what an
 * answer nobody reads names as untold would count as told.
 */
export const inTime = (askedAt: number) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      now - askedAt > Duration.toMillis(ANSWER_LIMIT)
        ? Effect.fail(
            new WatchUnreadable({
              reason: "the service took too long: call watch again",
            })
          )
        : Effect.void
    )
  );

/**
 * What a `watch` finds, and whether that is another thing than was there `before`. One that is
 * done may only be done under the id `before` gave it: a project was deleted, and another has its
 * path now. So a chat without a running watch gets what it named looked up as well.
 */
export const lookToStart = <Snapshot, E, R>({
  ask,
  before,
  done,
  isRunning,
}: {
  readonly ask: (
    before: Seen<Snapshot> | undefined
  ) => Effect.Effect<Seen<Snapshot>, E, R>;
  readonly before: Seen<Snapshot> | undefined;
  readonly done: Judge<Snapshot>["done"];
  readonly isRunning: boolean;
}) =>
  Effect.gen(function* lookOnce() {
    const seen = yield* ask(before);
    const end = done(seen.snapshot);
    if (isRunning || before === undefined || end === undefined) {
      return { isOther: false, seen };
    }
    const named = yield* ask(undefined).pipe(Effect.orElseSucceed(() => seen));
    return done(named.snapshot) === end
      ? { isOther: false, seen }
      : { isOther: true, seen: named };
  });

/** Refuses an end that has passed or is too far away, and says what time it is. */
export const endIn = (expiresAt: string) =>
  Effect.gen(function* checkEnd() {
    const now = yield* Clock.currentTimeMillis;
    const until = Date.parse(expiresAt);
    if (!(until > now && until <= now + MOST_DAYS * DAY_MS)) {
      return yield* new WatchRefused({
        // An agent often doesn't know what day it is.
        reason: `expires_at must be in the future and at most ${MOST_DAYS} days ahead; it is ${new Date(now).toISOString()} now`,
      });
    }
  });
