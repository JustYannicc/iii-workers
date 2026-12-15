// The whole path, proved on the engine: as a worker of its own, this one creates a probe secret
// under a name of the run's own (it may: a worker creates a secret with itself as the only reader),
// checks the record says this worker keeps it, reads it back, rotates it, reads it again, deletes
// it, and waits until every 1Password item made for it is gone. The values are random and never
// leave this function. Each run spends about six 1Password requests, so only `iii call` runs it
// (the name the CLI registers under by default, `iii-cli:…`), one run at a time, and a run that
// fails part way deletes the probe it made, and nothing else, before it answers.
import { randomBytes } from "node:crypto";

import { Data, Duration, Effect, Schema } from "effect";
import {
  call,
  callerIs,
  CurrentInvocation,
  defineFunction,
  EvlogLogger,
  implement,
} from "iii-effect";

import { probeItems, probeNames } from "./backend.ts";
import { ROUND_TRIP_PREFIX, roundTrip } from "./contracts.ts";

const WORKER = "onepassword";
/** How long the items made for the probe may take to go, once the secret is deleted. */
const ITEMS_GONE_WITHIN = Duration.seconds(20);
/** The name `iii call` registers under by default: `iii-cli:` and the command. */
const CLI_PREFIX = "iii-cli:";

/**
 * Whether a run is going. One process serves this function, so a flag here is the whole lock: a
 * second call while one runs is answered `busy`, spending nothing.
 */
let running = false;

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

/** A probe name no other run has: the prefix and a random part. */
const probeName = () =>
  `${ROUND_TRIP_PREFIX}_${randomBytes(8).toString("hex").toUpperCase()}`;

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

/**
 * The steps, then the probe deleted if a step failed after this run made it, then the wait for its
 * items. A name of the run's own means nothing is deleted that this run did not create.
 */
const once = Effect.gen(function* runOnce() {
  const log = yield* EvlogLogger;
  const name = probeName();
  const secret = `secret://${name}`;
  probeItems.clear();
  probeNames.clear();
  probeNames.add(name);
  // Set once the create is confirmed: only a probe this run is known to own is deleted. A create
  // that failed without an answer may have made one; its name is the run's own, left for a person.
  let made = false;
  const steps = Effect.gen(function* steps() {
    const first = probeValue();
    const created = yield* call(compareAndSet, {
      consumers: [WORKER],
      expected: null,
      name,
      value: first,
    }).pipe(Effect.mapError(failed("create")));
    yield* expect("create", created.swapped);
    made = true;
    const record = yield* call(getSecret, { name }).pipe(
      Effect.mapError(failed("kept-by"))
    );
    yield* expect("kept-by", record?.backend === WORKER);
    const read = yield* call(resolveSecret, { ref: secret }).pipe(
      Effect.mapError(failed("read"))
    );
    yield* expect("read", read.value === first);
    const second = probeValue();
    const rotated = yield* call(compareAndSet, {
      consumers: [WORKER],
      expected: first,
      name,
      value: second,
    }).pipe(Effect.mapError(failed("rotate")));
    yield* expect("rotate", rotated.swapped);
    const reread = yield* call(resolveSecret, { ref: secret }).pipe(
      Effect.mapError(failed("read-rotated"))
    );
    yield* expect("read-rotated", reread.value === second);
    const gone = yield* call(deleteSecret, { name }).pipe(
      Effect.mapError(failed("delete"))
    );
    made = !gone.deleted;
    yield* expect("delete", gone.deleted);
  });
  const outcome = yield* steps.pipe(
    Effect.map((): Outcome => ({ step: "done" })),
    Effect.catchTag("StepFailed", ({ code, step }) =>
      Effect.succeed<Outcome>({ code, step })
    )
  );
  if (made) {
    const cleared = yield* call(deleteSecret, { name }).pipe(
      Effect.map(({ deleted }) => (deleted ? "deleted" : "none")),
      Effect.catchTag("CallFailed", (failure) => Effect.succeed(failure.code))
    );
    log.set({ round_trip: { cleanup: cleared } });
  }
  const remaining = yield* itemsLeft;
  probeNames.clear();
  const ok = outcome.step === "done" && remaining === 0;
  const step =
    outcome.step === "done" && remaining > 0 ? "items-gone" : outcome.step;
  log.set({ round_trip: { items_left: remaining, ok, step } });
  const answer = { itemsLeft: remaining, ok, step };
  return outcome.code === undefined
    ? answer
    : { ...answer, code: outcome.code };
});

export const roundTripLive = implement(roundTrip, () =>
  Effect.gen(function* run() {
    const log = yield* EvlogLogger;
    const fromCli = yield* callerIs((worker) => worker.startsWith(CLI_PREFIX));
    if (!fromCli) {
      const named = (yield* CurrentInvocation)?.caller?.worker;
      log.set({ round_trip: { refused: named ?? "unnamed" } });
      return {
        code: "CALLER_REFUSED",
        itemsLeft: 0,
        ok: false,
        step: "caller",
      };
    }
    if (running) {
      log.set({ round_trip: { step: "busy" } });
      return { itemsLeft: 0, ok: false, step: "busy" };
    }
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        running = true;
      }),
      () => once,
      () =>
        Effect.sync(() => {
          running = false;
        })
    );
  })
);
