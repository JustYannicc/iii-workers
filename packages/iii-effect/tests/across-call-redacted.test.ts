// Where the plaintext of a `Redacted` goes when it crosses a call. A field typed
// `Schema.Redacted(...)` is encoded to its plaintext: that is how the callee gets it, so it is in
// the payload, and in a declared failure's envelope. The wide event, a defect and a log show
// `<redacted>` or `{}`. The SDK records each payload and failure on its span unless a key name
// says secret, and a `Redacted` field's name need not.
import assert from "node:assert/strict";
import { test } from "node:test";

import { redactAndTruncate } from "@iii-dev/helpers/observability";
import { Effect, Layer, Redacted, Schema } from "effect";

import {
  CallFailed,
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
} from "../src/index.ts";
import { wireWorker } from "./across-call-wire.ts";

const PLAIN = "hunter2-plaintext";

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  pin: Schema.Redacted(Schema.String),
}) {}

const Input = Schema.Struct({
  password: Schema.Redacted(Schema.String),
  pin: Schema.Redacted(Schema.String),
});
const unlock = defineFunction({
  description: "Takes two secrets; refuses, logs, or dies with them.",
  error: Refused,
  id: "test::unlock",
  input: Schema.Struct({ ...Input.fields, next: Schema.String }),
  output: Schema.Struct({ length: Schema.Int }),
});
const sealed = defineFunction({
  ...unlock,
  id: "test::sealed",
  input: Schema.Struct({
    pin: Schema.Redacted(Schema.String, { disallowJsonEncode: true }),
    next: Schema.String,
  }),
});

const unlockLive = implement(unlock, ({ password, pin, next }) =>
  Effect.gen(function* unlockHandler() {
    const log = yield* EvlogLogger;
    log.set({ pin, unlock: { password } });
    yield* Effect.log("unlocking with", pin);
    if (next === "refuse") {
      return yield* new Refused({ pin });
    }
    if (next === "die") {
      return yield* Effect.die(pin);
    }
    if (next === "die-with-text") {
      // oxlint-disable-next-line typescript/no-base-to-string -- a Redacted prints <redacted>: that is what is shown
      return yield* Effect.die(new Error(`could not use ${String(pin)}`));
    }
    return { length: Redacted.value(pin).length };
  })
);

const run = async <A, E>(
  effect: Effect.Effect<A, E, import("../src/index.ts").IIIWorker>
) => {
  const worker = wireWorker();
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(serve(unlockLive).pipe(Layer.provideMerge(worker.layer)))
    )
  );
  return { ...worker, result };
};

const secrets = (next: string) => ({
  password: Redacted.make(PLAIN),
  pin: Redacted.make(PLAIN),
  next,
});

await test("a Schema.Redacted field travels as its plaintext, and the callee gets a Redacted", async () => {
  const { result, sent } = await run(call(unlock, secrets("succeed")));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.length, PLAIN.length);
  assert.deepEqual(sent[0], { password: PLAIN, pin: PLAIN, next: "succeed" });
});

await test("the SDK's span record of that payload hides the field named password, not the one named pin", () => {
  // What the SDK records as `iii.invocation.input` on the callee's `execute` span.
  const { json } = redactAndTruncate({
    password: PLAIN,
    pin: PLAIN,
    next: "x",
  });
  assert.equal(json, `{"password":"[REDACTED]","pin":"${PLAIN}","next":"x"}`);
});

await test("disallowJsonEncode: the call fails before anything is sent", async () => {
  const { result, sent } = await run(
    call(sealed, { pin: Redacted.make(PLAIN), next: "succeed" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "invalid_input");
  assert.ok(!result.failure.message.includes(PLAIN));
  assert.equal(sent.length, 0);
});

await test("a declared failure's Redacted crosses as plaintext in the envelope; the wide event shows <redacted>", async () => {
  const worker = wireWorker();
  const thrown = await Effect.runPromise(
    Effect.promise(async () => {
      try {
        await worker.sdk.client.call({
          function_id: unlock.id,
          payload: { password: PLAIN, pin: PLAIN, next: "refuse" },
        });
        return "answered";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }).pipe(
      Effect.provide(serve(unlockLive).pipe(Layer.provideMerge(worker.layer)))
    )
  );
  // The message is what the SDK records as `iii.invocation.output` under the key `error`.
  assert.ok(thrown.includes(`"pin":"${PLAIN}"`));
  const event = JSON.stringify(worker.events[0]);
  assert.ok(!event.includes(PLAIN));
  assert.match(event, /<redacted>/u);
  const { result } = await run(call(unlock, secrets("refuse")));
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.ok(Redacted.isRedacted(result.failure.pin));
});

await test("a defect of a Redacted, or of a message built from one, reads <redacted>", async () => {
  for (const next of ["die", "die-with-text"]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time, each with its own worker
    const { events, result } = await run(call(unlock, secrets(next)));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed
    );
    assert.ok(!result.failure.message.includes(PLAIN));
    assert.match(result.failure.message, /<redacted>/u);
    assert.ok(!JSON.stringify(events[0]).includes(PLAIN));
  }
});

await test("a Redacted set on the wide event or logged leaves no plaintext on the event", async () => {
  const { events } = await run(call(unlock, secrets("succeed")));
  const event = JSON.stringify(events[0]);
  assert.ok(!event.includes(PLAIN));
  // `log.set` of a Redacted keeps nothing of it.
  assert.deepEqual(events[0]?.pin, {});
});
