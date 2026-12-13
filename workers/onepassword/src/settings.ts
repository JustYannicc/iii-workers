// What a person sets in iii while the worker runs: the vault new items go to. The service
// account token is not a setting: it comes from the environment, never through the secrets
// worker (whose values this worker keeps) and never through the configuration worker.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Where the onepassword worker keeps the secrets worker's values: the 1Password vault new items go to.",
  schema: Schema.Struct({
    vault: Schema.String.annotate({
      description:
        "Required: the 1Password vault new items go to, by name or id. The service account must be allowed to read and write it. Items already stored stay in the vault they were created in.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
