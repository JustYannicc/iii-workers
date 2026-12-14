// The round trip over a stand-in secrets worker: every step in order, and the first that fails.
import assert from "node:assert/strict";

import { Duration, Effect, Layer, Schema } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { ROUND_TRIP_NAME, roundTrip } from "../src/contracts.ts";
import { roundTripLive } from "../src/round-trip.ts";
import { layerOver } from "../src/store.ts";

/** The fields of a call the stand-in reads. */
const Asked = Schema.Struct({
  expected: Schema.optionalKey(Schema.NullOr(Schema.String)),
  value: Schema.optionalKey(Schema.String),
});

/** What the stand-in keeps, how it answers, and what it was asked. */
interface Secrets {
  value: string | undefined;
  keptBy: string | undefined;
  readonly asked: string[];
  readonly refuse?: string;
  /** How long `get` takes to answer, so a second call can arrive while one runs. */
  readonly slowGet?: number;
}

const stored = (secrets: Secrets) => {
  if (secrets.value === undefined) {
    return null;
  }
  const record = { name: ROUND_TRIP_NAME };
  return secrets.keptBy === undefined
    ? record
    : { ...record, backend: secrets.keptBy };
};

const answer = (
  secrets: Secrets,
  functionId: string,
  input: typeof Asked.Type
) => {
  const op = functionId.replace("secrets::", "");
  secrets.asked.push(op);
  if (op === secrets.refuse) {
    return Effect.fail(
      new CallFailed({ code: "SECRET_FORBIDDEN", functionId, message: "no" })
    );
  }
  if (op === "get") {
    return Effect.succeed(stored(secrets)).pipe(
      Effect.delay(Duration.millis(secrets.slowGet ?? 0))
    );
  }
  if (op === "compare-and-set") {
    const swapped = (input.expected ?? undefined) === secrets.value;
    if (swapped) {
      secrets.value = String(input.value);
    }
    return Effect.succeed({ swapped });
  }
  if (op === "resolve") {
    return Effect.succeed({ name: ROUND_TRIP_NAME, value: secrets.value });
  }
  const deleted = secrets.value !== undefined;
  secrets.value = undefined;
  return Effect.succeed({ deleted });
};

/** `iii call`, as the CLI registers by default. */
const CLI = { worker: "iii-cli:call" };

/** The stand-in engine: secrets answered by `secrets`, calls from outside named as `caller`. */
const engineFor = (
  secrets: Secrets,
  caller: { readonly worker: string } | null
): NonNullable<Parameters<typeof testLayer>[0]> => {
  const engine = {
    intercept: (
      { functionId, payload }: { functionId: string; payload: unknown },
      proceed: Effect.Effect<unknown, CallFailed>
    ) =>
      functionId.startsWith("secrets::")
        ? answer(secrets, functionId, Schema.decodeUnknownSync(Asked)(payload))
        : proceed,
    name: manifest.name,
  };
  if (caller === null) {
    return engine;
  }
  return { ...engine, caller };
};

const workerFor = (
  secrets: Secrets,
  caller: { readonly worker: string } | null
) =>
  serve(roundTripLive).pipe(
    // No probe item is made here, so 1Password itself is never asked.
    Layer.provide(layerOver(undefined)),
    Layer.provideMerge(testLayer(engineFor(secrets, caller)))
  );

const run = async (
  secrets: Secrets,
  caller: { readonly worker: string } | null = CLI
) =>
  await Effect.runPromise(
    call(roundTrip, {}).pipe(Effect.provide(workerFor(secrets, caller)))
  );

test("every step holds: created, kept here, read, rotated, read again, deleted", async () => {
  const secrets: Secrets = {
    asked: [],
    keptBy: "onepassword",
    value: undefined,
  };
  assert.deepEqual(await run(secrets), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
  assert.deepEqual(secrets.asked, [
    "get",
    "compare-and-set",
    "get",
    "resolve",
    "compare-and-set",
    "resolve",
    "delete",
  ]);
  assert.equal(secrets.value, undefined, "nothing is left");
});

test("a value kept anywhere but here fails at kept-by, and the probe is deleted before the answer", async () => {
  const secrets: Secrets = { asked: [], keptBy: undefined, value: undefined };
  const first = await run(secrets);
  assert.equal(first.ok, false);
  assert.equal(first.step, "kept-by");
  assert.equal(secrets.asked.at(-1), "delete");
  assert.equal(secrets.value, undefined, "nothing is left");
});

test("a probe an interrupted run left goes first", async () => {
  const secrets: Secrets = {
    asked: [],
    keptBy: "onepassword",
    value: "iiiverify-left",
  };
  assert.deepEqual(await run(secrets), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
  assert.equal(secrets.asked[1], "delete", "the leftover probe goes first");
});

test("only iii call runs it: another worker, or no named caller, is refused and nothing is asked", async () => {
  const callers = [{ worker: "gateway" }, { worker: "onepassword" }, null];
  const runs = callers.map(async (caller) => {
    const secrets: Secrets = {
      asked: [],
      keptBy: "onepassword",
      value: undefined,
    };
    return { answer: await run(secrets, caller), asked: secrets.asked };
  });
  for (const { answer: refused, asked } of await Promise.all(runs)) {
    assert.deepEqual(refused, {
      code: "CALLER_REFUSED",
      itemsLeft: 0,
      ok: false,
      step: "caller",
    });
    assert.deepEqual(asked, []);
  }
});

test("a second run while one is going answers busy and spends nothing", async () => {
  const secrets: Secrets = {
    asked: [],
    keptBy: "onepassword",
    slowGet: 50,
    value: undefined,
  };
  const [first, second] = await Effect.runPromise(
    Effect.all(
      [
        call(roundTrip, {}),
        call(roundTrip, {}).pipe(Effect.delay(Duration.millis(10))),
      ],
      { concurrency: 2 }
    ).pipe(Effect.provide(workerFor(secrets, CLI)))
  );
  assert.deepEqual(first, { itemsLeft: 0, ok: true, step: "done" });
  assert.deepEqual(second, { itemsLeft: 0, ok: false, step: "busy" });
  assert.equal(
    secrets.asked.filter((op) => op === "compare-and-set").length,
    2,
    "only the first run created and rotated"
  );
  // Once it is done, the next run goes.
  assert.deepEqual(await run({ ...secrets, asked: [], slowGet: 0 }), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
});

test("a refused step says which and with what code", async () => {
  const secrets: Secrets = {
    asked: [],
    keptBy: "onepassword",
    refuse: "compare-and-set",
    value: undefined,
  };
  assert.deepEqual(await run(secrets), {
    code: "SECRET_FORBIDDEN",
    itemsLeft: 0,
    ok: false,
    step: "create",
  });
  assert.equal(secrets.asked.at(-1), "delete", "the probe is cleared after");
});
