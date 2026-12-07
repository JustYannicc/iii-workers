// resolveSecret against a stand-in `secrets::resolve`: the reference grammar, the error mapping,
// and that the resolved value shows nowhere it is printed, logged or serialized.
import assert from "node:assert/strict";
import { test } from "node:test";
import { format, inspect } from "node:util";

import {
  Cause,
  Effect,
  Exit,
  Layer,
  Logger,
  Option,
  Redacted,
  Schema,
} from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import { resolveSecret } from "../src/secrets.ts";
import { testWorker } from "./support/test-worker.ts";

const PLAINTEXT = "sk-test-PLAINTEXT-0123456789";

const standIn = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Json,
});

const asked: string[] = [];

const secrets = serve(
  implement(standIn, ({ ref }) =>
    Effect.gen(function* resolveStandIn() {
      asked.push(ref);
      if (ref === "secret://BROKEN") {
        return { value: [PLAINTEXT] };
      }
      if (ref !== "secret://OPENAI_API_KEY") {
        return yield* Effect.die(new Error("not a consumer"));
      }
      return { name: "OPENAI_API_KEY", value: PLAINTEXT };
    })
  )
);

const run = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof live>>
) => await Effect.runPromiseExit(effect.pipe(Effect.provide(live)));

const live = secrets.pipe(Layer.provideMerge(testWorker()));

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  return failure.value;
};

// "called" when the reference reached the stand-in, else the code it failed with before any call.
const outcomeOf = async (ref: string) => {
  const exit = await run(resolveSecret(ref));
  if (asked.includes(ref)) {
    return "called";
  }
  return Exit.isFailure(exit) ? failureOf(exit).code : "resolved";
};

await test("resolveSecret calls for the references secrets::set names, and only those", async () => {
  const valid = [
    "secret://OPENAI_API_KEY",
    "env://OPENAI_API_KEY",
    "secret://a.b-c_d9",
    "secret://_x",
    "SECRET://X",
    "Env://X",
    `secret://A${"b".repeat(127)}`,
  ];
  const invalid = [
    "",
    "OPENAI_API_KEY",
    "secret://",
    "secret://9x",
    "secret://-x",
    "secret://.x",
    "secret://a/b",
    "secret://has space",
    "secret://ünïcode",
    "secret:/X",
    "vault://X",
    " secret://X",
    "secret://X\n",
    `secret://A${"b".repeat(128)}`,
  ];
  assert.deepEqual(
    await Promise.all(valid.map(outcomeOf)),
    valid.map(() => "called")
  );
  assert.deepEqual(
    await Promise.all(invalid.map(outcomeOf)),
    invalid.map(() => "INVALID_REFERENCE")
  );
});

await test("resolveSecret returns the value as a Redacted", async () => {
  const exit = await run(resolveSecret("secret://OPENAI_API_KEY"));
  assert.ok(Exit.isSuccess(exit));
  assert.equal(Redacted.value(exit.value), PLAINTEXT);
});

await test("a refused secret fails with the engine's code and the reference", async () => {
  const error = failureOf(await run(resolveSecret("secret://SOMEONE_ELSES")));
  assert.equal(error._tag, "SecretUnavailable");
  // The stand-in cannot set a code: the engine passes the secrets worker's own (SECRET_FORBIDDEN).
  assert.equal(error.code, "invocation_failed");
  assert.equal(error.ref, "secret://SOMEONE_ELSES");
});

await test("a missing secrets worker is function_not_found", async () => {
  const error = failureOf(
    await Effect.runPromiseExit(
      resolveSecret("env://X").pipe(Effect.provide(testWorker()))
    )
  );
  assert.equal(error.code, "function_not_found");
  assert.equal(error.ref, "env://X");
});

await test("a malformed reference fails without a call and is not repeated", async () => {
  const before = asked.length;
  const error = failureOf(await run(resolveSecret(PLAINTEXT)));
  assert.equal(error.code, "INVALID_REFERENCE");
  assert.equal(error.ref, undefined);
  assert.ok(!JSON.stringify(error).includes(PLAINTEXT));
  assert.equal(asked.length, before);
});

await test("a malformed answer does not put the value in the error", async () => {
  const error = failureOf(await run(resolveSecret("secret://BROKEN")));
  assert.equal(error.code, "invalid_output");
  assert.ok(!error.message.includes(PLAINTEXT));
  assert.ok(!inspect(error).includes(PLAINTEXT));
});

await test("printing, logging and serializing the result never show the value", async () => {
  const lines: string[] = [];
  const capture = Logger.layer([
    Logger.make((options) => {
      lines.push(
        Logger.formatLogFmt.log(options),
        Logger.formatJson.log(options)
      );
    }),
  ]);
  const exit = await run(
    Effect.gen(function* logSecret() {
      const secret = yield* resolveSecret("secret://OPENAI_API_KEY");
      yield* Effect.log("resolved", secret, { apiKey: secret });
      yield* Effect.annotateLogs(Effect.logInfo("annotated"), "key", secret);
      return secret;
    }).pipe(Effect.provide(capture))
  );
  assert.ok(Exit.isSuccess(exit));
  const secret = exit.value;
  // As console.log and string concatenation see it: through the object's own toString.
  const printed: unknown = secret;
  const shown = [
    String(printed),
    format("%s %o %j", secret, secret, secret),
    inspect(secret),
    inspect({ nested: { secret } }, { depth: 5 }),
    JSON.stringify(secret),
    JSON.stringify({ apiKey: secret }),
    ...lines,
  ];
  assert.ok(lines.length >= 4);
  for (const text of shown) {
    assert.ok(!text.includes(PLAINTEXT), text);
  }
  assert.equal(String(printed), "<redacted:secret://OPENAI_API_KEY>");
  assert.equal(
    JSON.stringify({ apiKey: secret }),
    '{"apiKey":"<redacted:secret://OPENAI_API_KEY>"}'
  );
});
