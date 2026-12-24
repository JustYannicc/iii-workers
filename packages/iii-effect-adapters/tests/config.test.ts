// The settings view as a ConfigProvider, without an engine: paths, the environment fallback, a
// change seen on the next read, secret leaves through a stand-in `secrets::resolve`, and leaks.
import assert from "node:assert/strict";
import { format, inspect } from "node:util";

import {
  Cause,
  Config,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  defineSettings,
  EvlogLogger,
  implement,
  SecretRef,
  serve,
} from "iii-effect";
import { test } from "vitest";

import * as ConfigView from "../src/config.ts";
import { testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const PLAINTEXT = "sk-test-PLAINTEXT-0123456789";

const settings = defineSettings({
  description: "Test settings.",
  schema: Schema.Struct({
    apiKey: SecretRef.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://OPENAI_API_KEY"))
    ),
    db: Schema.Struct({
      host: Schema.String,
      port: Schema.Int,
    }).pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed({ host: "db-one", port: 5432 })
      )
    ),
    holdMinutes: Schema.Int.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(15))
    ),
    other: SecretRef.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://SOMEONE_ELSES"))
    ),
    tags: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(["a", "b"]))
    ),
  }),
});
type Value = typeof settings.schema.Type;

const fixed: Value = {
  apiKey: "secret://OPENAI_API_KEY",
  db: { host: "db-two", port: 6543 },
  holdMinutes: 20,
  other: "secret://SOMEONE_ELSES",
  tags: ["x", "y", "z"],
};

const resolveStandIn = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});
const asked: string[] = [];
const secrets = serve(
  implement(resolveStandIn, ({ ref }) =>
    Effect.gen(function* resolveSecretStandIn() {
      asked.push(ref);
      if (ref !== "secret://OPENAI_API_KEY") {
        return yield* Effect.die(new Error("not a consumer"));
      }
      return { name: "OPENAI_API_KEY", value: PLAINTEXT };
    })
  )
);

// The environment this test pretends the worker has: it holds keys the settings also declare.
const environment = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: { REGION: "eu", holdMinutes: "99", other: "from-the-environment" },
  })
);

const viewOf = (value: Value) =>
  ConfigView.layer(settings).pipe(
    Layer.provide(environment),
    Layer.provideMerge(settings.of(value)),
    Layer.provideMerge(secrets),
    Layer.provideMerge(testWorker())
  );

const run = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof viewOf>>>,
  value: Value = fixed
) => await Effect.runPromiseExit(effect.pipe(Effect.provide(viewOf(value))));

const valueOf = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), String(Exit.isFailure(exit) && exit.cause));
  return exit.value;
};

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  return failure.value;
};

test("scalars, nested objects and arrays read from the settings", async () => {
  const read = await run(
    Effect.gen(function* readSettings() {
      return {
        db: yield* Config.schema(
          Schema.Struct({ host: Schema.String, port: Schema.Int }),
          "db"
        ),
        holdMinutes: yield* Config.Int("holdMinutes"),
        host: yield* Config.String("host").pipe(Config.nested("db")),
        port: yield* Config.Port("port").pipe(Config.nested("db")),
        second: yield* Config.schema(Schema.String, ["tags", 1]),
        tags: yield* Config.schema(Schema.Array(Schema.String), "tags"),
      };
    })
  );
  assert.deepEqual(valueOf(read), {
    db: { host: "db-two", port: 6543 },
    holdMinutes: 20,
    host: "db-two",
    port: 6543,
    second: "y",
    tags: ["x", "y", "z"],
  });
});

test("a declared setting wins over the environment; an undeclared key falls back to it", async () => {
  const read = await run(
    Effect.gen(function* readBoth() {
      return {
        holdMinutes: yield* Config.Int("holdMinutes"),
        missing: yield* Config.Int("retries").pipe(Config.withDefault(3)),
        region: yield* Config.String("REGION"),
        undeclaredNested: yield* Config.option(
          Config.String("user").pipe(Config.nested("db"))
        ),
      };
    })
  );
  assert.deepEqual(valueOf(read), {
    holdMinutes: 20,
    missing: 3,
    region: "eu",
    undeclaredNested: Option.none(),
  });
});

test("a secret leaf resolves through secrets::resolve as a Redacted, on every read", async () => {
  const before = asked.length;
  const exit = await run(
    Effect.gen(function* readSecret() {
      const first = yield* Config.Redacted("apiKey");
      const second = yield* Config.Redacted("apiKey");
      const plain = yield* Config.String("apiKey");
      return { first, plain, second };
    })
  );
  const { first, plain, second } = valueOf(exit);
  assert.equal(Redacted.value(first), PLAINTEXT);
  assert.equal(Redacted.value(second), PLAINTEXT);
  // Documented: a provider cannot know how a key is read.
  assert.equal(plain, PLAINTEXT);
  assert.deepEqual(asked.slice(before), [
    "secret://OPENAI_API_KEY",
    "secret://OPENAI_API_KEY",
    "secret://OPENAI_API_KEY",
  ]);
});

test("a secret that does not resolve fails loudly: no environment, no default", async () => {
  const failed = await run(
    Config.Redacted("other").pipe(Config.withDefault(Redacted.make("default")))
  );
  const error = failureOf(failed);
  assert.equal(error._tag, "ConfigError");
  assert.match(
    error.message,
    /secret:\/\/SOMEONE_ELSES did not resolve \(invocation_failed\)/u
  );
  assert.ok(!error.message.includes("from-the-environment"));
});

// Only fields declared as SecretRef are resolved; free text that looks like a reference is text.
const REF = "secret://OPENAI_API_KEY";
const withDefault = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));
const shapes = defineSettings({
  description: "Where references may sit.",
  schema: Schema.Struct({
    described: withDefault(
      SecretRef.annotate({ description: "The key." }),
      REF
    ),
    keys: withDefault(Schema.Array(SecretRef), [REF]),
    labels: withDefault(Schema.Array(Schema.String), [REF]),
    maybe: withDefault(Schema.NullOr(SecretRef), REF),
    nested: withDefault(
      Schema.Struct({ label: Schema.String, token: SecretRef }),
      { label: REF, token: REF }
    ),
    note: withDefault(Schema.String, REF),
    optional: Schema.optionalKey(SecretRef),
    unset: Schema.optionalKey(Schema.String),
    vacant: withDefault(Schema.NullOr(Schema.String), null),
  }),
});
const shapesValue: typeof shapes.schema.Type = {
  described: REF,
  keys: [REF, REF],
  labels: [REF],
  maybe: REF,
  nested: { label: REF, token: REF },
  note: REF,
  optional: REF,
  vacant: null,
};
const shapesView = ConfigView.layer(shapes).pipe(
  Layer.provide(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { unset: "from-env", vacant: "from-env" } })
    )
  ),
  Layer.provideMerge(shapes.of(shapesValue)),
  Layer.provideMerge(secrets),
  Layer.provideMerge(testWorker())
);
const readShapes = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof shapesView>>
) => await Effect.runPromiseExit(effect.pipe(Effect.provide(shapesView)));

test("a plain string that looks like a reference is returned as written, with no call", async () => {
  const before = asked.length;
  const read = await readShapes(
    Effect.gen(function* plainStrings() {
      return [
        yield* Config.String("note"),
        yield* Config.String("label").pipe(Config.nested("nested")),
        yield* Config.schema(Schema.String, ["labels", 0]),
        yield* Config.schema(Schema.Array(Schema.String), "labels"),
      ];
    })
  );
  assert.deepEqual(valueOf(read), [REF, REF, REF, [REF]]);
  assert.deepEqual(asked.slice(before), []);
});

test("SecretRef fields resolve: described, optional, nullable, nested and in an array", async () => {
  const before = asked.length;
  const read = await readShapes(
    Effect.gen(function* secretShapes() {
      return [
        yield* Config.String("described"),
        yield* Config.String("optional"),
        yield* Config.String("maybe"),
        yield* Config.String("token").pipe(Config.nested("nested")),
        yield* Config.schema(Schema.String, ["keys", 1]),
        ...(yield* Config.schema(Schema.Array(Schema.String), "keys")),
      ];
    })
  );
  assert.deepEqual(
    valueOf(read),
    Array.from({ length: 7 }, () => PLAINTEXT)
  );
  assert.equal(asked.length - before, 7);
});

test("a declared key falls through to the environment only when null or left unset", async () => {
  const read = await readShapes(
    Effect.gen(function* fallThrough() {
      return [
        yield* Config.String("vacant"),
        yield* Config.String("unset"),
        yield* Config.String("note"),
      ];
    })
  );
  assert.deepEqual(valueOf(read), ["from-env", "from-env", REF]);
});

// A union may put a plain string where another member has a SecretRef; that text stays text.
const unions = defineSettings({
  description: "References inside unions and records.",
  schema: Schema.Struct({
    auth: withDefault(
      Schema.Union([
        Schema.Struct({ kind: Schema.Literal("text"), value: Schema.String }),
        Schema.Struct({ kind: Schema.Literal("secret"), value: SecretRef }),
      ]),
      { kind: "text", value: REF }
    ),
    either: withDefault(Schema.Union([SecretRef, Schema.String]), REF),
    orNone: withDefault(Schema.Union([SecretRef, Schema.Literal("none")]), REF),
    tokens: withDefault(Schema.Record(Schema.String, SecretRef), { a: REF }),
  }),
});
const unionsView = ConfigView.layer(unions).pipe(
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
  Layer.provideMerge(unions.of(Schema.decodeUnknownSync(unions.schema)({}))),
  Layer.provideMerge(secrets),
  Layer.provideMerge(testWorker())
);

test("a plain string another union member declares at the same path is not resolved", async () => {
  const before = asked.length;
  const read = await Effect.runPromiseExit(
    Effect.gen(function* unionStrings() {
      return [
        yield* Config.String("value").pipe(Config.nested("auth")),
        yield* Config.String("either"),
      ];
    }).pipe(Effect.provide(unionsView))
  );
  assert.deepEqual(valueOf(read), [REF, REF]);
  assert.deepEqual(asked.slice(before), []);
});

test("a SecretRef beside a literal, and the values of a Record of SecretRef, resolve", async () => {
  const read = await Effect.runPromiseExit(
    Effect.gen(function* unionSecrets() {
      return [
        yield* Config.String("orNone"),
        yield* Config.String("a").pipe(Config.nested("tokens")),
      ];
    }).pipe(Effect.provide(unionsView))
  );
  assert.deepEqual(valueOf(read), [PLAINTEXT, PLAINTEXT]);
});

test("nothing printed, logged or put on a wide event shows the secret", async () => {
  const events: WideEvent[] = [];
  const show = defineFunction({
    description: "Reads the key and logs it every way.",
    id: "test-worker::show",
    input: Schema.Struct({}),
    output: Schema.Struct({ printed: Schema.String }),
  });
  const shown = implement(show, () =>
    Effect.gen(function* showKey() {
      const apiKey = yield* Config.Redacted("apiKey").pipe(Effect.orDie);
      const log = yield* EvlogLogger;
      log.set({ config: { apiKey, neutral: apiKey } });
      yield* Effect.log("resolved", apiKey, { apiKey });
      return { printed: format("%s %o %j", apiKey, apiKey, apiKey) };
    })
  );
  const worker = serve(shown).pipe(
    Layer.provide(ConfigView.layer(settings)),
    Layer.provideMerge(settings.of(fixed)),
    Layer.provideMerge(secrets),
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const exit = await Effect.runPromiseExit(
    call(show, {}).pipe(Effect.provide(worker))
  );
  const { printed } = valueOf(exit);
  // Effect.log lands on the invocation's wide event (`requestLogs`), with the fields set on it.
  // The event goes to the engine as JSON: that is the form to check.
  const sent = JSON.stringify(events);
  assert.match(sent, /resolved \\"<redacted>\\"/u);
  assert.match(sent, /"neutral":/u);
  const texts = [printed, sent, inspect(events, { depth: 10 })];
  for (const text of texts) {
    assert.ok(!text.includes(PLAINTEXT), text);
  }
});

// The real settings layer against stand-ins for the configuration worker: a change is read by the
// next Config read, through the same reload the worker already runs.
test("a changed setting is seen by the next Config read", async () => {
  const stored = { current: { holdMinutes: 20 } as unknown };
  const ensure = defineFunction({
    description: "Stand-in.",
    id: "configuration::ensure",
    input: Schema.Struct({ id: Schema.String }),
    output: Schema.Struct({ action: Schema.String }),
    takesMore: "A stand-in reads only what its test needs.",
  });
  const get = defineFunction({
    description: "Stand-in.",
    id: "configuration::get",
    input: Schema.Struct({ id: Schema.String }),
    output: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
    takesMore: "A stand-in reads only what its test needs.",
  });
  const notify = defineFunction({
    description: "The settings' own reload target.",
    id: "test-worker::on-config-change",
    input: Schema.Struct({}),
    output: Schema.Unknown,
  });
  const configuration = serve(
    implement(ensure, () => Effect.succeed({ action: "preserved" })),
    implement(get, ({ id }) =>
      Effect.sync(() => ({ id, value: stored.current }))
    )
  );
  const holdMinutes = Effect.orDie(Config.Int("holdMinutes"));
  const read = await Effect.runPromiseExit(
    Effect.gen(function* changeAndRead() {
      // The settings load when the layer starts; read until the stored value shows.
      let first: number | undefined;
      yield* until(
        "the stored setting",
        holdMinutes.pipe(
          Effect.map((n) => {
            first = n;
            return n === 20;
          })
        ),
        () => ({ first })
      );
      stored.current = { holdMinutes: 30 };
      yield* call(notify, {});
      const second = yield* holdMinutes;
      // The stored value has no db: its default shows.
      const host = yield* Config.String("host").pipe(Config.nested("db"));
      return [first, second, host];
    }).pipe(
      Effect.provide(
        ConfigView.layer(settings).pipe(
          Layer.provideMerge(settings.layer),
          Layer.provideMerge(configuration),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(valueOf(read), [20, 30, "db-one"]);
});
