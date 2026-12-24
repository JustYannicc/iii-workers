// A model is opt-in. When configured, iii's router chooses its provider and account.
import { Context, Effect, Layer, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { DEFAULT_INSTRUCTIONS } from "./cleanup.ts";

const DEFAULT_MIB = 65_536;
const MIB = 1024 * 1024;

export const settings = defineSettings({
  description:
    "Limit stored originals and choose whether to transcribe recordings, clean transcripts up or generate titles.",
  chatModels: {
    cleanupModel: "Capture clean-up off",
    titleModel: "Capture titles off",
  },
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
    transcribeNewRecordings: Schema.Boolean.annotate({
      title: "Transcribe new recordings automatically",
      description:
        "Queue new recordings through Voice, which may send audio to its configured provider. Older recordings stay untouched. Turning this off keeps pending requests.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    cleanupModel: Schema.String.annotate({
      title: "Transcript clean-up model",
      description:
        "Choose a model that removes fillers and fixes what was misheard in new transcripts, or leave blank to keep them as heard. The whole transcript and the words of your dictionary go to its provider. What was heard is kept too.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    cleanupInstructions: Schema.String.check(Schema.isMaxLength(8000))
      .annotate({
        title: "Transcript clean-up instructions",
        description: "How the model should edit what you said.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_INSTRUCTIONS))
      ),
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
  readonly cleanTranscripts: boolean;
  readonly maxBytes: number;
  readonly transcribeNewRecordings: boolean;
  readonly titleEnabledAtSave: boolean;
}

// Keep settings out of the read path. Only the running worker supplies a live policy.
export const savePolicy = Context.Reference<
  Effect.Effect<SavePolicy | undefined>
>("capture/SavePolicy", {
  defaultValue: () =>
    Effect.succeed({
      cleanTranscripts: false,
      maxBytes: DEFAULT_MIB * MIB,
      titleEnabledAtSave: false,
      transcribeNewRecordings: false,
    }),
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
      const {
        cleanupModel,
        maxStoredMib,
        titleModel,
        transcribeNewRecordings,
      } = yield* settings.get;
      return {
        cleanTranscripts: cleanupModel.trim() !== "",
        maxBytes: maxStoredMib * MIB,
        transcribeNewRecordings,
        titleEnabledAtSave: titleModel.trim() !== "",
      };
    }).pipe(Effect.provide(services));
  })
);
