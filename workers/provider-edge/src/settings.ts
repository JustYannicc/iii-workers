// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Choose the Edge voice for each language and how hard to try when Edge is slow.",
  schema: Schema.Struct({
    attempts: Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 1 }))
      .annotate({
        title: "Attempts per request",
        description:
          "How many times a request goes to Edge before it fails, waiting longer between each.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
    fallbackVoice: Schema.String.annotate({
      title: "Voice for other languages",
      description:
        "The Edge voice used when a request names no voice, and either no language or one Edge has no voice for.",
    }).pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed("en-US-EmmaMultilingualNeural")
      )
    ),
    languageVoices: Schema.Record(Schema.String, Schema.String)
      .annotate({
        title: "Voice per language",
        description:
          "The Edge voice for each language or locale, such as en or de-CH, when a request names no voice, with Edge's first voice used for a language not listed.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    mp3Bitrate: Schema.Literals([48, 96])
      .annotate({
        title: "MP3 quality (kbit/s)",
        description:
          "48 or 96: the higher sounds clearer and sends twice the bytes.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(48 as const))),
    silenceSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 5 })
    )
      .annotate({
        title: "Wait for Edge (seconds)",
        description:
          "How long Edge may go quiet during a request before the attempt is given up and tried again.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    voiceListHours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        title: "Keep the voice list (hours)",
        description:
          "How long Edge's list of voices is kept before it is read again.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
  }),
});

export type Settings = typeof settings.schema.Type;
