// resolveSecret on the engine in III_URL: stores a throwaway secret, grants this worker, resolves
// it, shows an unknown and a forbidden reference failing, and deletes everything it made.
import { createHash, randomBytes } from "node:crypto";
import { format } from "node:util";

import { Effect, Exit, Redacted, Schema } from "effect";
import { call, defineFunction, layer } from "iii-effect";

import { resolveSecret } from "../src/secrets.ts";

const worker = `signalbox-live-secrets-${process.pid}`;
// A `.` and a `-` in the name: the grammar iii accepts.
const name = `SIGNALBOX_LIVE_secrets.check-${process.pid}`;
const unsetVariable = `SIGNALBOX_LIVE_UNSET_${process.pid}`;

const Meta = Schema.Struct({ consumers: Schema.Array(Schema.String) });

const set = defineFunction({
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

const list = defineFunction({
  description: "List secrets, metadata only.",
  id: "secrets::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    secrets: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

const failed: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) {
    failed.push(line);
  }
};

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

const codeOf = (ref: string) =>
  resolveSecret(ref).pipe(
    Effect.match({
      onFailure: (error) => error.code,
      onSuccess: () => "resolved",
    })
  );

const cleanUp = Effect.gen(function* cleanUp() {
  const vault = yield* call(remove, { name, store: "vault" });
  const shared = yield* call(remove, { name: unsetVariable, store: "env" });
  const { secrets } = yield* call(list, {});
  const left = secrets.filter(
    (secret) => secret.name === name || secret.name === unsetVariable
  );
  check(
    vault.deleted && shared.deleted && left.length === 0,
    `deleted ${name} and the env share of ${unsetVariable}; none of them is listed`
  );
}).pipe(Effect.orDie);

const program = Effect.gen(function* liveSecrets() {
  const value = `signalbox-live-${randomBytes(24).toString("base64url")}`;
  yield* call(set, { consumers: [], name, value });
  console.log(`stored secret://${name}, no consumers`);
  const ref = `secret://${name}`;
  check(
    (yield* codeOf(ref)) === "SECRET_FORBIDDEN",
    `${ref} before the grant: SECRET_FORBIDDEN`
  );

  const granted = yield* call(access, {
    consumers: [worker],
    name,
    store: "vault",
  });
  console.log(`granted ${granted.consumers.join(", ")}`);
  const secret = yield* resolveSecret(ref);
  const resolved = Redacted.value(secret);
  check(
    resolved.length === value.length && sha256(resolved) === sha256(value),
    `resolved ${ref}: length ${resolved.length}, sha256 ${sha256(resolved)}…, same as stored`
  );
  const printed = format("%s", secret);
  check(
    !printed.includes(value) && !JSON.stringify(secret).includes(value),
    `printed as ${printed}`
  );

  const absent = `secret://SIGNALBOX_LIVE_absent-${process.pid}`;
  check(
    (yield* codeOf(absent)) === "SECRET_NOT_FOUND",
    `${absent}: SECRET_NOT_FOUND`
  );
  yield* call(access, { consumers: [], name, store: "vault" });
  check(
    (yield* codeOf(ref)) === "SECRET_FORBIDDEN",
    `${ref} after revoking: SECRET_FORBIDDEN`
  );
  // env:// is the secrets worker's environment, which does not have this worker's variables.
  process.env[unsetVariable] = "set in this worker only";
  yield* call(access, {
    consumers: [worker],
    name: unsetVariable,
    store: "env",
  });
  check(
    (yield* codeOf(`env://${unsetVariable}`)) === "SECRET_NOT_FOUND",
    `env://${unsetVariable}, set only in this worker: SECRET_NOT_FOUND`
  );
  check(
    (yield* codeOf("OPENAI_API_KEY")) === "INVALID_REFERENCE",
    "a bare name: INVALID_REFERENCE, without a call"
  );
}).pipe(Effect.ensuring(cleanUp));

const exit = await Effect.runPromiseExit(
  program.pipe(
    Effect.provide(
      layer({
        description: "Live check of resolveSecret.",
        name: worker,
        version: "0.0.0-live",
      })
    )
  )
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failed.push("the script failed");
}
console.log(
  failed.length === 0 ? "all checks passed" : `${failed.length} failed`
);
process.exit(failed.length === 0 ? 0 : 1);
