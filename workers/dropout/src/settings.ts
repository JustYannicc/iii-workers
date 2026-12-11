// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field needs a default and a
// description. (Engine 0.27's console builds no form from it: see docs/upstream.md.)
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Which of a Dropout account's viewer profiles dropout reads and changes.",
  schema: Schema.Struct({
    profiles: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString)
      .annotate({
        description:
          'Which viewer profile is the person\'s, per connected account name, by the name Dropout shows: {"home": "Kids"}. A call that names no account uses the default account, whose profile is its main one. Each profile keeps its own My List, Continue Watching and history; an account not named here uses its main profile.',
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  }),
});
