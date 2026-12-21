import { Clock, Context, Effect, Layer, Option, Schedule } from "effect";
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

export const managedPool = Layer.effect(TeamPool)(
  Effect.gen(function* pollStatus() {
    const readings = poolReadings();
    const poll = Effect.gen(function* readStatus() {
      const result = yield* call(status, {}, { timeout: "2 seconds" }).pipe(
        Effect.timeout("2 seconds"),
        saidOnce("Managed worker status poll", { say: "kind" })
      );
      readings.update(
        yield* Clock.monotonicTimeNanos,
        Option.getOrUndefined(result)
      );
    });
    yield* poll.pipe(
      Effect.repeat(Schedule.fixed("5 seconds")),
      Effect.forkScoped
    );
    return {
      current: Clock.monotonicTimeNanos.pipe(
        Effect.map((now) => readings.at(now))
      ),
    };
  })
);
