// The whole path, proved on the engine: as a worker of its own, this one creates a probe secret
// (it may: a worker creates a secret with itself as the only reader), checks the record says this
// worker keeps it, reads it back, rotates it, reads it again, deletes it, and waits until every
// 1Password item made for it is gone. The values are random and never leave this function.
import { randomBytes } from "node:crypto";

import { Data, Duration, Effect, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { probeItems } from "./backend.ts";
import { ROUND_TRIP_NAME, roundTrip } from "./contracts.ts";

const SECRET = `secret://${ROUND_TRIP_NAME}`;
const WORKER = "onepassword";
/** How long the items made for the probe may take to go, once the secret is deleted. */
const ITEMS_GONE_WITHIN = Duration.seconds(20);

const getSecret = defineFunction({
  description: "A secret's metadata, or null.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      backend: Schema.optionalKey(Schema.String),
      name: Schema.String,
    })
  ),
});

const compareAndSet = defineFunction({
  description: "Replace a secret if its value is still the one expected.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

const resolveSecret = defineFunction({
  description: "The value behind a reference, for a reader.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

const deleteSecret = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** A step that did not hold: which one, and the code it got. */
class StepFailed extends Data.TaggedError("StepFailed")<{
  readonly step: string;
  readonly code?: string | undefined;
}> {}

/** How the steps ended: `done`, or the first that failed and the code it got. */
interface Outcome {
  readonly step: string;
  readonly code?: string | undefined;
}

const failed = (step: string) => (error: { readonly code: string }) =>
  new StepFailed({ code: error.code, step });

const expect = (step: string, holds: boolean) =>
  holds ? Effect.void : Effect.fail(new StepFailed({ step }));

const probeValue = () => `iiiverify-${randomBytes(18).toString("hex")}`;

/**
 * How many items made for the probe this worker has not deleted yet, waiting up to
 * ITEMS_GONE_WITHIN: secrets drops a rotated-out item and a deleted secret's item in the
 * background, after its commit.
 */
const itemsLeft = Effect.gen(function* waitForItems() {
  const deadline = Date.now() + Duration.toMillis(ITEMS_GONE_WITHIN);
  while (probeItems.size > 0 && Date.now() < deadline) {
    yield* Effect.sleep(Duration.millis(250));
  }
  return probeItems.size;
});

export const roundTripLive = implement(roundTrip, () =>
  Effect.gen(function* run() {
    const log = yield* EvlogLogger;
    probeItems.clear();
    const steps = Effect.gen(function* steps() {
      // A probe an interrupted run left is this worker's to delete: it is its only reader.
      const left = yield* call(getSecret, { name: ROUND_TRIP_NAME }).pipe(
        Effect.mapError(failed("clear"))
      );
      if (left !== null) {
        yield* call(deleteSecret, { name: ROUND_TRIP_NAME }).pipe(
          Effect.mapError(failed("clear"))
        );
      }
      const first = probeValue();
      const created = yield* call(compareAndSet, {
        consumers: [WORKER],
        expected: null,
        name: ROUND_TRIP_NAME,
        value: first,
      }).pipe(Effect.mapError(failed("create")));
      yield* expect("create", created.swapped);
      const record = yield* call(getSecret, { name: ROUND_TRIP_NAME }).pipe(
        Effect.mapError(failed("kept-by"))
      );
      yield* expect("kept-by", record?.backend === WORKER);
      const read = yield* call(resolveSecret, { ref: SECRET }).pipe(
        Effect.mapError(failed("read"))
      );
      yield* expect("read", read.value === first);
      const second = probeValue();
      const rotated = yield* call(compareAndSet, {
        consumers: [WORKER],
        expected: first,
        name: ROUND_TRIP_NAME,
        value: second,
      }).pipe(Effect.mapError(failed("rotate")));
      yield* expect("rotate", rotated.swapped);
      const reread = yield* call(resolveSecret, { ref: SECRET }).pipe(
        Effect.mapError(failed("read-rotated"))
      );
      yield* expect("read-rotated", reread.value === second);
      const gone = yield* call(deleteSecret, { name: ROUND_TRIP_NAME }).pipe(
        Effect.mapError(failed("delete"))
      );
      yield* expect("delete", gone.deleted);
    });
    const outcome = yield* steps.pipe(
      Effect.map((): Outcome => ({ step: "done" })),
      Effect.catchTag("StepFailed", ({ code, step }) =>
        Effect.succeed<Outcome>({ code, step })
      )
    );
    const remaining = yield* itemsLeft;
    const ok = outcome.step === "done" && remaining === 0;
    const step =
      outcome.step === "done" && remaining > 0 ? "items-gone" : outcome.step;
    log.set({ round_trip: { items_left: remaining, ok, step } });
    const answer = { itemsLeft: remaining, ok, step };
    return outcome.code === undefined
      ? answer
      : { ...answer, code: outcome.code };
  })
);
