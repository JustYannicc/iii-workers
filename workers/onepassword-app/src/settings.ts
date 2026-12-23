import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose whose logins can be suggested in iii's browser.",
  requiredForUse: ["account"],
  schema: Schema.Struct({
    account: Schema.String.annotate({
      title: "1Password account",
      description:
        "The account's name as the 1Password app shows it at the top of its sidebar. Leave empty to suggest no logins.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
