// The settings view as a ConfigProvider on the engine in III_URL: Config reads from the worker's
// entry, a change seen by the next read, a secret leaf through Config.Redacted, the env fallback.
import { createHash, randomBytes } from "node:crypto";

import {
  Config,
  Effect,
  Exit,
  Layer,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import {
  call,
  defineFunction,
  defineSettings,
  implement,
  layer,
  SecretRef,
  serve,
} from "iii-effect";

import * as ConfigView from "../src/config.ts";

// iii has no configuration::delete: the entry stays. One fixed name, so runs share one entry.
const worker = "signalbox-live-config";
if (process.env.III_LIVE_ALLOW_RESIDUE !== "1") {
  console.error(
    `This script leaves one configuration entry, ${worker}, on the engine (iii has no configuration::delete). Set III_LIVE_ALLOW_RESIDUE=1 to run it.`
  );
  process.exit(2);
}

const secretName = `SIGNALBOX_LIVE_config-${process.pid}`;
const ref = `secret://${secretName}`;
const fallbackVariable = "SIGNALBOX_LIVE_CONFIG_REGION";
process.env[fallbackVariable] = "from-this-workers-environment";

const settings = defineSettings({
  description: "Live check of the Config view.",
  schema: Schema.Struct({
    apiKey: SecretRef.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://UNSET"))
    ),
    db: Schema.Struct({ host: Schema.String }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({ host: "db-default" }))
    ),
    holdMinutes: Schema.Int.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(15))
    ),
  }),
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

// A handler that reads plain Config, as any worker code or library would.
const read = defineFunction({
  description: "Reads Config; the secret only as its length and hash.",
  id: `${worker}::read`,
  input: Schema.Struct({}),
  output: Schema.Struct({
    holdMinutes: Schema.Int,
    host: Schema.String,
    keyHash: Schema.String,
    keyLength: Schema.Int,
    region: Schema.String,
    retries: Schema.Int,
  }),
});
const readLive = implement(read, () =>
  Effect.gen(function* readConfig() {
    const key = Redacted.value(yield* Config.Redacted("apiKey"));
    return {
      holdMinutes: yield* Config.Int("holdMinutes"),
      host: yield* Config.String("host").pipe(Config.nested("db")),
      keyHash: sha256(key),
      keyLength: key.length,
      region: yield* Config.String(fallbackVariable),
      retries: yield* Config.Int("retries").pipe(Config.withDefault(3)),
    };
  }).pipe(Effect.orDie)
);

const setEntry = defineFunction({
  description: "Replace an entry's value.",
  id: "configuration::set",
  input: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
  output: Schema.Struct({ new_value: Schema.Unknown }),
});
const Meta = Schema.Struct({ consumers: Schema.Array(Schema.String) });
const setSecret = defineFunction({
  description: "Store a secret.",
  id: "secrets::set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Meta,
});
const access = defineFunction({
  description: "Replace a secret's consumers.",
  id: "secrets::access",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    store: Schema.Literals(["vault", "env"]),
  }),
  output: Meta,
});
const remove = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({
    name: Schema.String,
    store: Schema.Literals(["vault", "env"]),
  }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

const failed: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) {
    failed.push(line);
  }
};

// The entry is re-read when the configuration worker reports the change: wait for it. Until then
// the defaults name a secret that does not exist, so a read may fail.
const readUntil = (holdMinutes: number) =>
  call(read, {}).pipe(
    Effect.filterOrFail(
      (seen) => seen.holdMinutes === holdMinutes,
      (seen) => new Error(`still ${seen.holdMinutes}`)
    ),
    Effect.retry(Schedule.spaced("100 millis")),
    Effect.timeout("10 seconds")
  );

const cleanUp = Effect.gen(function* cleanUp() {
  const { deleted } = yield* call(remove, { name: secretName, store: "vault" });
  check(deleted, `deleted ${ref}`);
  console.log(
    `left on the engine: configuration entry ${worker} (holds ${ref}, now deleted)`
  );
}).pipe(Effect.orDie);

const program = Effect.gen(function* liveConfig() {
  const value = `signalbox-live-${randomBytes(24).toString("base64url")}`;
  yield* call(setSecret, { consumers: [], name: secretName, value });
  yield* call(access, {
    consumers: [worker],
    name: secretName,
    store: "vault",
  });
  console.log(`stored ${ref}, granted ${worker}`);

  yield* call(setEntry, {
    id: worker,
    value: { apiKey: ref, db: { host: "db-one" }, holdMinutes: 20 },
  });
  const first = yield* readUntil(20);
  check(
    first.holdMinutes === 20,
    "Config.Int(holdMinutes) = 20 from the entry"
  );
  check(first.host === "db-one", "Config.nested(db) String(host) = db-one");
  check(first.retries === 3, "an undeclared key with withDefault: 3");
  check(
    first.region === process.env[fallbackVariable],
    `${fallbackVariable}, not in the settings: from this worker's environment`
  );
  check(
    first.keyLength === value.length && first.keyHash === sha256(value),
    `Config.Redacted(apiKey) resolved ${ref}: length ${first.keyLength}, sha256 ${first.keyHash}…, same as stored`
  );

  yield* call(setEntry, {
    id: worker,
    value: { apiKey: ref, db: { host: "db-two" }, holdMinutes: 30 },
  });
  const second = yield* readUntil(30);
  check(
    second.holdMinutes === 30 && second.host === "db-two",
    "after configuration::set: the next read sees holdMinutes 30, host db-two"
  );

  yield* call(access, { consumers: [], name: secretName, store: "vault" });
  const refused = yield* Effect.exit(Config.Redacted("apiKey"));
  const message = Exit.isFailure(refused) ? String(refused.cause) : "";
  check(
    message.includes("SECRET_FORBIDDEN") && !message.includes(value),
    "after revoking: Config.Redacted(apiKey) fails with SECRET_FORBIDDEN, no value in the error"
  );
}).pipe(Effect.ensuring(cleanUp));

const app = serve(readLive).pipe(
  Layer.provideMerge(ConfigView.layer(settings)),
  Layer.provideMerge(settings.layer),
  Layer.provideMerge(
    layer({
      description: "Live check of the Config view.",
      name: worker,
      version: "0.0.0-live",
    })
  )
);

const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(app)));
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failed.push("the script failed");
}
console.log(
  failed.length === 0 ? "all checks passed" : `${failed.length} failed`
);
process.exit(failed.length === 0 ? 0 : 1);
