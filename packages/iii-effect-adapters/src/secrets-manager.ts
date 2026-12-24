// Changing a secret for the person: `secrets::set`, `access`, `import` and `delete` of a secret
// that is not the caller's own, and creating one for other workers, take the manager token from
// `secrets` 0.2.7 on.
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  announcesManagerToken,
  managerToken,
  STATUS_FUNCTION,
} from "./manager-token.ts";

const status = defineFunction({
  description: "Where the secrets worker's manager token is, never the token.",
  id: STATUS_FUNCTION,
  input: Schema.Struct({}),
  output: Schema.Json,
});

/** Spread into the input of a function that takes the token: `...managerTokenField`. */
export const managerTokenField = {
  manager_token: Schema.optionalKey(Schema.String),
};

/** Past this the change goes on without the token, and the secrets worker says why it refuses. */
const STATUS_TIMEOUT = "3 seconds";

/**
 * The field that proves a change is made for the person, to spread into its payload: empty when
 * the `secrets` worker announces no token, does not answer, or keeps it where this process cannot
 * read it. Asked for each change, so a replaced token is used at once. Never log what it answers.
 */
export const presentManagerToken: Effect.Effect<
  { readonly manager_token?: string },
  never,
  IIIWorker
> = call(status, {}, { timeout: STATUS_TIMEOUT }).pipe(
  Effect.flatMap((said) => {
    const token = managerToken(said);
    if (token !== undefined) {
      return Effect.succeed({ manager_token: token });
    }
    return announcesManagerToken(said)
      ? Effect.logWarning(
          "the secrets worker takes a manager token this process cannot read, so the change goes without it"
        ).pipe(Effect.as({}))
      : Effect.succeed({});
  }),
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "secrets::status did not answer, so the change goes without the manager token",
      cause
    ).pipe(Effect.as({}))
  )
);
