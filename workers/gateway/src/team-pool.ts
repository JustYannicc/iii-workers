import { Clock, Context, Effect, Layer, Option } from "effect";
import { call, saidOnce } from "iii-effect";
import { status } from "managed-contract/status";
import type { Reason, Status } from "managed-contract/status";

export type TeamPoolState =
  | { readonly configured: false }
  | {
      readonly configured: true;
      readonly ready: boolean;
      readonly reason?: typeof Reason.Type;
    };

export class TeamPool extends Context.Service<
  TeamPool,
  { readonly current: Effect.Effect<TeamPoolState> }
>()("gateway/TeamPool") {}

export const notConfigured: Layer.Layer<TeamPool> = Layer.succeed(TeamPool, {
  current: Effect.succeed<TeamPoolState>({ configured: false }),
});

// Polling only vetoes handover. Even a fresh reading cannot replace the
// per-connection peer check or the worker's own admission decision.
export const poolReadings = () => {
  let last: { at: bigint; value: typeof Status.Type } | undefined;
  return {
    update(at: bigint, value: typeof Status.Type | undefined) {
      last = value === undefined ? undefined : { at, value };
    },
    at(now: bigint): TeamPoolState {
      if (!last || now - last.at > 10_000_000_000n) {
        return { configured: true, ready: false };
      }
      const { ready, reason } = last.value;
      return reason === undefined
        ? { configured: true, ready }
        : { configured: true, ready, reason };
    },
  };
};

const roundMs = 5000;
const soonMs = 500;
const maxSoon = 120;

/**
 * How long to wait for the next question. A pool that says it is not ready can
 * be back a moment later, and nothing gets through until it is asked again. A
 * full check of a pool reads its database, so soon questions are counted: a
 * ready answer gives two back, and a pool that stays away uses them up once.
 * A pool that is too busy is left alone for a whole round: asking and letting
 * requests in again at once only keeps it busy.
 */
const nextQuestion = () => {
  let soon = maxSoon;
  return ({ ready, reason }: Partial<typeof Status.Type>, tookMs: number) => {
    if (reason === "busy") {
      return Math.max(0, roundMs - tookMs);
    }
    if (ready === true) {
      soon = Math.min(maxSoon, soon + 2);
    } else if (soon > 0) {
      soon -= 1;
      // The worker can still be busy with a check that was too slow to answer.
      return Math.max(soonMs, tookMs);
    }
    return Math.max(0, roundMs - tookMs);
  };
};

export const managedPool = Layer.effect(TeamPool)(
  Effect.gen(function* pollStatus() {
    const readings = poolReadings();
    const waitMs = nextQuestion();
    const poll = Effect.gen(function* readStatus() {
      const asked = yield* Clock.monotonicTimeNanos;
      const result = yield* call(status, {}, { timeout: "2 seconds" }).pipe(
        Effect.timeout("2 seconds"),
        saidOnce("Managed worker status poll", { say: "kind" })
      );
      const answered = yield* Clock.monotonicTimeNanos;
      const value = Option.getOrUndefined(result);
      readings.update(answered, value);
      yield* Effect.sleep(
        waitMs(value ?? {}, Number(answered - asked) / 1_000_000)
      );
    });
    yield* poll.pipe(Effect.forever, Effect.forkScoped);
    return {
      current: Clock.monotonicTimeNanos.pipe(
        Effect.map((now) => readings.at(now))
      ),
    };
  })
);
