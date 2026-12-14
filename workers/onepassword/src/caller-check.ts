// The caller check, proved on the engine: this worker is not one of the secrets worker's
// managers, so `secrets::access` on a name must be refused before the secrets worker looks the
// name up. The name is reserved and never stored, so a secrets worker without this check answers
// SECRET_NOT_FOUND and writes nothing; a refusal can only come from the caller check.
import { Effect, Option, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { callerCheck, PROBE_NAME } from "./contracts.ts";

const getSecret = defineFunction({
  description:
    "A secret's metadata, or null when nothing is stored under the name.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(Schema.Struct({ name: Schema.String })),
});

const shareSecret = defineFunction({
  description: "Replace a secret's consumers.",
  id: "secrets::access",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    store: Schema.Literal("vault"),
  }),
  output: Schema.Struct({ consumers: Schema.Array(Schema.String) }),
});

export const callerCheckLive = implement(callerCheck, () =>
  Effect.gen(function* check() {
    const log = yield* EvlogLogger;
    const outcome = yield* call(getSecret, { name: PROBE_NAME }).pipe(
      Effect.flatMap((found) =>
        Option.isSome(Option.fromNullishOr(found))
          ? Effect.succeed("PROBE_NAME_TAKEN")
          : call(shareSecret, {
              consumers: ["onepassword"],
              name: PROBE_NAME,
              store: "vault",
            }).pipe(Effect.as("ACCEPTED"))
      ),
      Effect.catchTag("CallFailed", (failed) => Effect.succeed(failed.code))
    );
    log.set({ caller_check: { code: outcome } });
    return { code: outcome, refused: outcome === "SECRET_FORBIDDEN" };
  })
);
