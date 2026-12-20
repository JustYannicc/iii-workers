import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Check the viewer profile selected during sign-in before reading lists.",
  schema: Schema.Struct({
    profiles: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString)
      .annotate({
        title: "Viewer profile by account",
        description:
          'Only read lists when the signed-in profile matches the name for this account, such as {"home": "Kids"}, or leave the account out to use its current profile.',
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  }),
});
