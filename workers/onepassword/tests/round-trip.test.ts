// The round trip over a stand-in secrets worker: every step in order, the first that fails, and
// a probe name of each run's own, so a run deletes nothing it did not make.
import assert from "node:assert/strict";

import { Duration, Effect, Layer, Schema } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { ROUND_TRIP_PREFIX, roundTrip } from "../src/contracts.ts";
import { roundTripLive } from "../src/round-trip.ts";
import { layerOver } from "../src/store.ts";

/** The fields of a call the stand-in reads. */
const Asked = Schema.Struct({
  expected: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
});

/** What the stand-in keeps, by name, how it answers, and what it was asked. */
interface Secrets {
  readonly values: Map<string, string>;
  keptBy: string | undefined;
  /** Each call, as `<op> <name>`. */
  readonly asked: string[];
  readonly refuse?: string;
  /** How long `get` takes to answer, so a second call can arrive while one runs. */
  readonly slowGet?: number;
}

const secretsWith = (
  more: Partial<Omit<Secrets, "asked" | "values">> = {},
  values: Record<string, string> = {}
): Secrets => ({
  asked: [],
  keptBy: "onepassword",
  values: new Map(Object.entries(values)),
  ...more,
});

const stored = (secrets: Secrets, name: string) => {
  if (!secrets.values.has(name)) {
    return null;
  }
  return secrets.keptBy === undefined
    ? { name }
    : { backend: secrets.keptBy, name };
};

const swap = (secrets: Secrets, name: string, input: typeof Asked.Type) => {
  const swapped = (input.expected ?? undefined) === secrets.values.get(name);
  if (swapped) {
    secrets.values.set(name, String(input.value));
  }
  return Effect.succeed({ swapped });
};

const answer = (
  secrets: Secrets,
  functionId: string,
  input: typeof Asked.Type
) => {
  const op = functionId.replace("secrets::", "");
  const name = input.name ?? input.ref?.replace("secret://", "") ?? "";
  secrets.asked.push(`${op} ${name}`);
  if (op === secrets.refuse) {
    return Effect.fail(
      new CallFailed({ code: "SECRET_FORBIDDEN", functionId, message: "no" })
    );
  }
  if (op === "get") {
    return Effect.succeed(stored(secrets, name)).pipe(
      Effect.delay(Duration.millis(secrets.slowGet ?? 0))
    );
  }
  if (op === "compare-and-set") {
    return swap(secrets, name, input);
  }
  if (op === "resolve") {
    return Effect.succeed({ name, value: secrets.values.get(name) });
  }
  return Effect.succeed({ deleted: secrets.values.delete(name) });
};

/** The operations asked, without the names. */
const ops = (secrets: Secrets) =>
  secrets.asked.map((each) => each.split(" ")[0]);

/** The names asked about. */
const names = (secrets: Secrets) =>
  new Set(secrets.asked.map((each) => each.split(" ")[1]));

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
  const secrets = secretsWith();
  assert.deepEqual(await run(secrets), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
  assert.deepEqual(ops(secrets), [
    "compare-and-set",
    "get",
    "resolve",
    "compare-and-set",
    "resolve",
    "delete",
  ]);
  const [name] = names(secrets);
  assert.equal(names(secrets).size, 1, "one probe name, throughout");
  assert.match(
    name ?? "",
    new RegExp(`^${ROUND_TRIP_PREFIX}_[0-9A-F]{16}$`, "u")
  );
  assert.equal(secrets.values.size, 0, "nothing is left");
});

test("each run makes a probe of its own name", async () => {
  const one = secretsWith();
  const two = secretsWith();
  await run(one);
  await run(two);
  assert.notDeepEqual([...names(one)], [...names(two)]);
});

test("a value kept anywhere but here fails at kept-by, and the probe this run made is deleted before the answer", async () => {
  const secrets = secretsWith({ keptBy: undefined });
  const first = await run(secrets);
  assert.equal(first.ok, false);
  assert.equal(first.step, "kept-by");
  assert.equal(ops(secrets).at(-1), "delete");
  assert.equal(secrets.values.size, 0, "nothing is left");
});

test("a probe an interrupted run left, and a secret under the old fixed name, are not touched", async () => {
  const left = `${ROUND_TRIP_PREFIX}_00000000000000AA`;
  const secrets = secretsWith(
    {},
    { [left]: "iiiverify-left", [ROUND_TRIP_PREFIX]: "someone's" }
  );
  assert.deepEqual(await run(secrets), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
  assert.equal(names(secrets).has(left), false);
  assert.equal(names(secrets).has(ROUND_TRIP_PREFIX), false);
  assert.deepEqual(
    [...secrets.values.keys()].toSorted(),
    [left, ROUND_TRIP_PREFIX].toSorted()
  );
});

test("only iii call runs it: another worker, or no named caller, is refused and nothing is asked", async () => {
  const callers = [{ worker: "gateway" }, { worker: "onepassword" }, null];
  const runs = callers.map(async (caller) => {
    const secrets = secretsWith();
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
  const secrets = secretsWith({ slowGet: 50 });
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
    ops(secrets).filter((op) => op === "compare-and-set").length,
    2,
    "only the first run created and rotated"
  );
  // Once it is done, the next run goes.
  assert.deepEqual(await run(secretsWith()), {
    itemsLeft: 0,
    ok: true,
    step: "done",
  });
});

test("a refused create says which step and with what code, and deletes only its own name", async () => {
  const secrets = secretsWith({ refuse: "compare-and-set" });
  assert.deepEqual(await run(secrets), {
    code: "SECRET_FORBIDDEN",
    itemsLeft: 0,
    ok: false,
    step: "create",
  });
  assert.deepEqual(ops(secrets), ["compare-and-set", "delete"]);
  assert.equal(names(secrets).size, 1, "the delete is of this run's own name");
});
