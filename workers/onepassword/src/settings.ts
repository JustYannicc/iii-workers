// What a person sets in iii while the worker runs: the vault new items go to. The service
// account token is not a setting: it comes from the environment, never through the secrets
// worker (whose values this worker keeps) and never through the configuration worker.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose the vault this worker can read and write.",
  requiredForUse: ["vault"],
  schema: Schema.Struct({
    orphanAgeHours: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 8760 })
    )
      .annotate({
        title: "Minimum age for orphan removal (hours)",
        description:
          "Protect recently created items for this long so a save can finish recording its reference.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    vault: Schema.String.annotate({
      title: "Vault name or ID",
      description:
        "Changing vaults blocks access to existing items until you switch back.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
