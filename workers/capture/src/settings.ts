// A model is opt-in. When configured, iii's router chooses its provider and account.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose whether iii generates titles for saved captures.",
  chatModels: { titleModel: "Capture titles off" },
  schema: Schema.Struct({
    titleModel: Schema.String.annotate({
      title: "Capture title model",
      description:
        "Choose a model to create short titles from capture text or transcripts, or leave blank to turn titles off.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
