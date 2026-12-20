import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Which parts of the Nebula Library to read.",
  schema: Schema.Struct({
    include_podcasts: Schema.Boolean.annotate({
      title: "Include podcasts",
      description:
        "Include Saved Episodes and Followed Podcasts alongside Watch Later and Followed Channels.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  }),
});
