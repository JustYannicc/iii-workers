// The main look and held positions wait independently. Each look commits
// through the same record, so neither can overwrite the other's progress.
import { Clock, Duration, Effect, Latch, Layer, Option } from "effect";
import { call, saidOnce } from "iii-effect";

import * as c from "./contracts.ts";
import { readRecord } from "./raising.ts";
import { settings } from "./settings.ts";

/** How often the bridges' invitations are accepted while new messages are not passed on. */
const INVITATIONS_MS = 300_000;

/** Whether a look ended with nothing to wait for: the next one may start at once. */
const clean = (looked: Option.Option<typeof c.look.output.Type>) =>
  Option.isSome(looked) &&
  looked.value.codes.every((code) => code === "logins_unread");

// Check existing deadlines on restart. A new hold can wake an idle timer or
// bring a later deadline forward without interrupting the main long poll.
const retryHeld = (changed: Latch.Latch) =>
  Effect.forever(
    Effect.gen(function* retrying() {
      yield* changed.close;
      const { events: on, retrySeconds } = yield* settings.get;
      const read = on
        ? yield* readRecord.pipe(saidOnce("messages-bridges held positions"))
        : Option.none();
      if (Option.isNone(read)) {
        yield* Effect.sleep(Duration.seconds(retrySeconds));
        return;
      }
      const held =
        read.value.found === "record"
          ? read.value.current.record.held
          : undefined;
      if (held === undefined || held.length === 0) {
        // Another worker can commit a hold without opening this latch.
        yield* changed.await.pipe(
          Effect.timeoutOption(Duration.seconds(retrySeconds))
        );
        return;
      }
      const now = yield* Clock.currentTimeMillis;
      const wait = Math.min(...held.map((each) => each.retry_at ?? now)) - now;
      if (wait > 0) {
        yield* changed.await.pipe(Effect.timeoutOption(Duration.millis(wait)));
        return;
      }
      const looked = yield* call(c.look, { only: "held" }).pipe(
        saidOnce("messages-bridges held look")
      );
      if (!clean(looked)) {
        yield* Effect.sleep(Duration.seconds(retrySeconds));
      }
    })
  );

/**
 * While events are switched on, one look after another. A clean look usually waited at the
 * homeserver already (its long-poll, `syncSeconds`), but one may answer at once (something
 * waiting, or a homeserver that does not hold the poll), so the next look starts no sooner than
 * `lookGapSeconds` after this one started; after any other look, the worker waits `retrySeconds`.
 * A failed look is said once each time what it fails with changes (`saidOnce`), never swallowed.
 */
export const events = Layer.effectDiscard(
  Effect.gen(function* starting() {
    const changed = yield* Latch.make();
    let accepted = Number.NEGATIVE_INFINITY;
    yield* Effect.forkScoped(retryHeld(changed));
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* following() {
          const {
            events: on,
            lookGapSeconds,
            retrySeconds,
          } = yield* settings.get;
          const started = yield* Clock.currentTimeMillis;
          // A chat is listed and read only once its invitation is accepted, passed on or not.
          if (!on && started - accepted >= INVITATIONS_MS) {
            accepted = started;
            yield* call(c.look, { only: "invitations" }).pipe(
              saidOnce("messages-bridges invitations")
            );
          }
          const looked = on
            ? yield* call(c.look, { only: "main" }).pipe(
                saidOnce("messages-bridges look")
              )
            : Option.none();
          if (
            Option.isSome(looked) &&
            looked.value.codes.some(
              (code) => code === "logins_unread" || code === "full"
            )
          ) {
            yield* changed.open;
          }
          if (!clean(looked)) {
            yield* Effect.sleep(Duration.seconds(retrySeconds));
            return;
          }
          const took = (yield* Clock.currentTimeMillis) - started;
          const rest = lookGapSeconds * 1000 - took;
          if (rest > 0) {
            yield* Effect.sleep(Duration.millis(rest));
          }
        })
      )
    );
  })
);
