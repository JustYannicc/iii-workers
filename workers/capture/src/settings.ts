// A model is opt-in. When configured, iii's router chooses its provider and account.
import { Context, Effect, Layer, Schema } from "effect";
import { defineSettings } from "iii-effect";

const DEFAULT_MIB = 65_536;
const MIB = 1024 * 1024;

export const settings = defineSettings({
  description:
    "Limit stored originals and choose whether iii generates titles for saved captures.",
  chatModels: { titleModel: "Capture titles off" },
  schema: Schema.Struct({
    maxStoredMib: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 16_777_216 })
    )
      .annotate({
        title: "Stored originals (MiB)",
        description:
          "Refuse new captures above this total for original text and recordings without removing existing captures.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_MIB))),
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

interface SavePolicy {
  readonly maxBytes: number;
  readonly titleEnabledAtSave: boolean;
}

// Keep settings out of the read path. Only the running worker supplies a live policy.
export const savePolicy = Context.Reference<
  Effect.Effect<SavePolicy | undefined>
>("capture/SavePolicy", {
  defaultValue: () =>
    Effect.succeed({ maxBytes: DEFAULT_MIB * MIB, titleEnabledAtSave: false }),
});

export const admission = Layer.effect(
  savePolicy,
  Effect.gen(function* liveAdmission() {
    const services =
      yield* Effect.context<Effect.Services<typeof settings.get>>();
    return Effect.gen(function* currentPolicy() {
      if (!(yield* settings.loaded)) {
        return;
      }
      const { maxStoredMib, titleModel } = yield* settings.get;
      return {
        maxBytes: maxStoredMib * MIB,
        titleEnabledAtSave: titleModel.trim() !== "",
      };
    }).pipe(Effect.provide(services));
  })
);
