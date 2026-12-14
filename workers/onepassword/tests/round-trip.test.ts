// The round trip over a stand-in secrets worker: every step in order, and the first that fails.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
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
    return Effect.succeed(stored(secrets));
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

const run = async (secrets: Secrets) => {
  const worker = serve(roundTripLive).pipe(
    // No probe item is made here, so 1Password itself is never asked.
    Layer.provide(layerOver(undefined)),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) =>
          functionId.startsWith("secrets::")
            ? answer(
                secrets,
                functionId,
                Schema.decodeUnknownSync(Asked)(payload)
              )
            : proceed,
        name: manifest.name,
      })
    )
  );
  return await Effect.runPromise(
    call(roundTrip, {}).pipe(Effect.provide(worker))
  );
};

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

test("a value kept anywhere but here fails at kept-by, and the probe is still deleted next run", async () => {
  const secrets: Secrets = { asked: [], keptBy: undefined, value: undefined };
  const first = await run(secrets);
  assert.equal(first.ok, false);
  assert.equal(first.step, "kept-by");
  assert.notEqual(secrets.value, undefined, "this run stopped before deleting");
  secrets.keptBy = "onepassword";
  secrets.asked.length = 0;
  const second = await run(secrets);
  assert.deepEqual(second, { itemsLeft: 0, ok: true, step: "done" });
  assert.equal(secrets.asked[1], "delete", "the leftover probe goes first");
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
});
