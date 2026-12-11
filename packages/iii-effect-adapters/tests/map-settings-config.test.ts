// Effect's `Config` and `ConfigProvider` across the board, read through the settings view: which
// readers and provider combinators see the worker's settings, and which miss them.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Config,
  ConfigProvider,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import {
  defineFunction,
  defineSettings,
  implement,
  SecretRef,
  serve,
} from "iii-effect";

import * as ConfigView from "../src/config.ts";
import { testWorker } from "./support/test-worker.ts";

const PLAINTEXT = "sk-map-PLAINTEXT-0123456789";
const REF = "secret://MAP_KEY";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const settings = defineSettings({
  description: "Every shape a Config reader meets.",
  schema: Schema.Struct({
    apiKey: withDefault(SecretRef, REF),
    enabled: withDefault(Schema.Boolean, true),
    holdMinutes: withDefault(Schema.Int, 15),
    labels: withDefault(Schema.Record(Schema.String, Schema.String), {
      team: "core",
    }),
    limits: withDefault(
      Schema.Struct({
        burst: Schema.Int,
        token: SecretRef,
      }),
      { burst: 4, token: REF }
    ),
    mode: withDefault(Schema.Literals(["fast", "slow"]), "fast"),
    // The default is the encoded form: text.
    retryEvery: Schema.DurationFromString.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("2 seconds"))
    ),
    tags: withDefault(Schema.Array(Schema.String), ["a", "b"]),
    timeout: withDefault(Schema.String, "5 seconds"),
    timeoutMs: withDefault(Schema.Int, 5000),
  }),
});
type Value = typeof settings.schema.Type;
const stored: Value = Schema.decodeUnknownSync(settings.schema)({
  holdMinutes: 20,
  labels: { region: "eu", team: "edge" },
  tags: ["x", "y"],
});

const resolveStandIn = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});
const secrets = serve(
  implement(resolveStandIn, ({ ref }) =>
    ref === REF
      ? Effect.succeed({ name: "MAP_KEY", value: PLAINTEXT })
      : Effect.die(new Error("not a consumer"))
  )
);

// The worker's environment, as `ConfigProvider.fromEnv` reads it.
const env = {
  HOLD_MINUTES: "99",
  RETRY_COUNT: "7",
  holdMinutes: "98",
  "worker.holdMinutes": "97",
};

/** The view in front of `below`, the provider in place before it (the environment by default). */
const viewOver = (below: ConfigProvider.ConfigProvider) =>
  ConfigView.layer(settings).pipe(
    Layer.provide(ConfigProvider.layer(below)),
    Layer.provideMerge(settings.of(stored)),
    Layer.provideMerge(secrets),
    Layer.provideMerge(testWorker())
  );

const read = async <A, E>(
  effect: Effect.Effect<A, E>,
  layer: Layer.Layer<never> | ReturnType<typeof viewOver>
): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(layer)));
  assert.ok(Exit.isSuccess(exit), String(Exit.isFailure(exit) && exit.cause));
  return exit.value;
};

const failure = async <A, E>(
  effect: Effect.Effect<A, E>,
  layer: ReturnType<typeof viewOver>
): Promise<string> => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(layer)));
  assert.ok(Exit.isFailure(exit), "expected the read to fail");
  return String(exit.cause);
};

const fromEnv = ConfigProvider.fromEnv({ env });

await test("ConfigProvider.fromEnv behind the view: declared keys from the settings, the rest from the environment", async () => {
  const seen = await read(
    Effect.all({
      declared: Config.Int("holdMinutes"),
      undeclared: Config.Int("RETRY_COUNT"),
    }),
    viewOver(fromEnv)
  );
  assert.deepEqual(seen, { declared: 20, undeclared: 7 });
});

await test("ConfigProvider.constantCase on the environment side: an undeclared camelCase key reads its CONSTANT_CASE variable", async () => {
  const seen = await read(
    Effect.all({
      declared: Config.Int("holdMinutes"),
      undeclared: Config.Int("retryCount"),
    }),
    viewOver(fromEnv.pipe(ConfigProvider.constantCase))
  );
  // The declared key still comes from the settings, not HOLD_MINUTES.
  assert.deepEqual(seen, { declared: 20, undeclared: 7 });
});

await test("ConfigProvider.constantCase over the whole provider: the view is asked for HOLD_MINUTES and misses the setting", async () => {
  const whole = Layer.effect(
    ConfigProvider.ConfigProvider,
    Effect.map(
      Effect.service(ConfigProvider.ConfigProvider),
      ConfigProvider.constantCase
    )
  );
  const seen = await read(
    Config.Int("holdMinutes").pipe(Effect.provide(whole)),
    viewOver(fromEnv)
  );
  assert.equal(seen, 99, "the environment's HOLD_MINUTES, not the setting 20");
});

await test("ConfigProvider.nested on the environment side works; over the whole provider it hides every setting", async () => {
  const envSide = await read(
    Effect.all({
      declared: Config.Int("holdMinutes"),
      undeclared: Config.Int("holdMinutes").pipe(Config.nested("worker")),
    }),
    viewOver(
      ConfigProvider.fromUnknown({ worker: { holdMinutes: 97 } }).pipe(
        ConfigProvider.orElse(fromEnv)
      )
    )
  );
  assert.deepEqual(envSide, { declared: 20, undeclared: 97 });
  const whole = Layer.effect(
    ConfigProvider.ConfigProvider,
    Effect.map(Effect.service(ConfigProvider.ConfigProvider), (current) =>
      current.pipe(ConfigProvider.nested("worker"))
    )
  );
  const hidden = await read(
    Config.option(Config.Int("holdMinutes")).pipe(Effect.provide(whole)),
    viewOver(ConfigProvider.fromUnknown({}))
  );
  assert.deepEqual(hidden, Option.none());
});

await test("ConfigProvider.orElse and fromUnknown behind the view: a chain of fallbacks answers only undeclared keys", async () => {
  const chain = ConfigProvider.fromUnknown({
    holdMinutes: 1,
    region: "from-json",
  }).pipe(ConfigProvider.orElse(fromEnv));
  const seen = await read(
    Effect.all({
      declared: Config.Int("holdMinutes"),
      json: Config.String("region"),
      lastResort: Config.Int("RETRY_COUNT"),
    }),
    viewOver(chain)
  );
  assert.deepEqual(seen, { declared: 20, json: "from-json", lastResort: 7 });
});

await test("Config.schema with a Schema.Struct reads a nested setting whole, a SecretRef leaf resolved", async () => {
  const limits = await read(
    Config.schema(
      Schema.Struct({
        burst: Schema.Int,
        token: Schema.Redacted(Schema.String),
      }),
      "limits"
    ),
    viewOver(fromEnv)
  );
  assert.equal(limits.burst, 4);
  assert.equal(Redacted.value(limits.token), PLAINTEXT);
});

await test("Config.Redacted: a SecretRef field resolves, a plain field is wrapped as written", async () => {
  const seen = await read(
    Effect.all({
      key: Config.Redacted("apiKey"),
      mode: Config.Redacted("mode"),
    }),
    viewOver(fromEnv)
  );
  assert.equal(Redacted.value(seen.key), PLAINTEXT);
  assert.equal(Redacted.value(seen.mode), "fast");
});

await test("Config.withDefault never applies to a declared key; it does to an undeclared one", async () => {
  const seen = await read(
    Effect.all({
      declared: Config.Int("holdMinutes").pipe(Config.withDefault(1)),
      undeclared: Config.Int("maxRetries").pipe(Config.withDefault(3)),
    }),
    viewOver(fromEnv)
  );
  assert.deepEqual(seen, { declared: 20, undeclared: 3 });
});

await test("Config.Duration reads a duration setting stored as text, not one stored as a number of milliseconds", async () => {
  const seen = await read(
    Effect.all({
      fromString: Config.Duration("retryEvery"),
      fromText: Config.Duration("timeout"),
    }),
    viewOver(fromEnv)
  );
  assert.equal(Duration.toMillis(seen.fromText), 5000);
  assert.equal(Duration.toMillis(seen.fromString), 2000);
  assert.match(
    await failure(Config.Duration("timeoutMs"), viewOver(fromEnv)),
    /Expected a valid Duration string/u
  );
});

// Schema.Duration's JSON form is a tagged union with a `{ _tag: "Infinity" }` member: a word, not
// the non-finite number the Schema.Number check looks for.
await test("defineSettings accepts Schema.Duration, whose Infinity is a tag and not a number", () => {
  defineSettings({
    description: "A Duration field.",
    schema: Schema.Struct({
      wait: withDefault(Schema.Duration, Duration.seconds(3)),
    }),
  });
});

await test("Config.Array, Config.Record, Config.Boolean, Config.Literals and Config.all read arrays, records and scalars", async () => {
  const seen = await read(
    Config.all({
      enabled: Config.Boolean("enabled"),
      labels: Config.Record(Schema.String, Schema.String, "labels"),
      mode: Config.Literals(["fast", "slow"], "mode"),
      tags: Config.Array(Schema.String, "tags"),
    }),
    viewOver(fromEnv)
  );
  assert.deepEqual(seen, {
    enabled: true,
    labels: { region: "eu", team: "edge" },
    mode: "fast",
    tags: ["x", "y"],
  });
});
