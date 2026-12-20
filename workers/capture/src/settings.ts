// A model is opt-in. When configured, iii's router chooses its provider and account.
import { Context, Effect, Layer, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose whether iii generates titles for saved captures.",
  chatModels: { titleModel: "Capture titles off" },
  schema: Schema.Struct({
    titleOlderNotes: Schema.Boolean.annotate({
      title: "Also title older notes",
      description:
        "Allow excerpts from notes saved before a model was enabled to go to the selected model.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    titleModel: Schema.String.annotate({
      title: "Capture title model",
      description:
        "Choose a model to create short titles from capture text or transcripts, or leave blank to turn titles off.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});

// Decide at ingestion using the loaded configuration, never a device timestamp.
// Saving without this service or before configuration loads keeps the note private.
export const titleNewNotes = Context.Reference<Effect.Effect<boolean>>(
  "capture/TitleNewNotes",
  {
    defaultValue: () => Effect.succeed(false),
  }
);

export const admission = Layer.effect(
  titleNewNotes,
  Effect.gen(function* liveAdmission() {
    const services =
      yield* Effect.context<Effect.Services<typeof settings.get>>();
    return settings.get.pipe(
      Effect.map(({ titleModel }) => titleModel.trim() !== ""),
      Effect.provide(services)
    );
  })
);
