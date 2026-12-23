// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

export const settings = defineSettings({
  description: "Choose how iii works with T3 Code.",
  operator: [
    {
      env: "T3_CODE_URL",
      title: "T3 Code's address",
      description:
        "Only the operator can choose where the token goes: a web address, or unix:/path for a socket.",
    },
  ],
  schema: Schema.Struct({
    token: SecretRef.annotate({
      title: "T3 Code token",
      description:
        "The secret holding the token T3 Code issued for reading and operating threads.",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://T3_CODE_TOKEN"))
    ),
    provider: Schema.String.annotate({
      title: "Agent for new threads",
      description:
        "The agent a thread started from iii uses when neither the caller nor the project names one, such as codex.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    model: Schema.String.annotate({
      title: "Model for new threads",
      description: "The model that agent uses, as T3 Code names it.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});

export type Settings = typeof settings.schema.Type;
