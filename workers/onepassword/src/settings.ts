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
    offer_keys: Schema.Boolean.annotate({
      title: "Let agents find your own keys by name",
      description:
        "Agents see the names of the API keys and passwords you put in this vault yourself, never a value or a website login, and can connect a service with a key whose item names that service.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    copy_keys: Schema.Boolean.annotate({
      title: "Let agents copy your own keys for GitHub",
      description:
        "Agents that can find your own keys can also have any of them copied for the GitHub worker, whatever service it is for, and that worker asks you before it stores one at GitHub.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    logins_vault: Schema.String.annotate({
      title: "Vault with your website logins",
      description:
        "The name or ID of the vault whose logins are suggested at sign-in forms in iii's browser, or empty to suggest none.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
