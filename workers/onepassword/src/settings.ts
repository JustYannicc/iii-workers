// What a person sets in iii while the worker runs: the vault new items go to. The service
// account token is not a setting: it comes from the environment, never through the secrets
// worker (whose values this worker keeps) and never through the configuration worker.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose the vault this worker can read and write.",
  requiredForUse: ["vault"],
  schema: Schema.Struct({
    vault: Schema.String.annotate({
      title: "Vault name or ID",
      description:
        "Changing vaults blocks access to existing items until you switch back.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    logins_vault: Schema.String.annotate({
      title: "Vault with your website logins",
      description:
        "The name or ID of the vault whose logins are suggested at sign-in forms in iii's browser, or empty to suggest none.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
