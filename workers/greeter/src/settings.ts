// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose how to greet people.",
  chatModels: { model: "Generated greetings off" },
  schema: Schema.Struct({
    greeting: Schema.NonEmptyString.annotate({
      title: "Greeting",
      description:
        "The word that appears before the name, such as Hello or Hi.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Hello"))),
    // A model is a setting: the router picks the provider, the account and the key.
    model: Schema.String.annotate({
      title: "Writing model",
      description:
        "Choose a model to write greetings or turn off generated greetings.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
