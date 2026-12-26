import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Check the viewer profile selected during sign-in before reading as an account.",
  schema: Schema.Struct({
    profiles: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString)
      .annotate({
        title: "Viewer profile by account",
        description:
          'Only read as an account when its signed-in profile matches the name given here, such as {"home": "Kids"}, or leave the account out to use its current profile.',
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  }),
});
