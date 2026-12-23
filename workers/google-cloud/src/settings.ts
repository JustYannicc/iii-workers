import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const PageSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 200 })
);

export const settings = defineSettings({
  description:
    "How many results Google Cloud returns at a time, and how often the APIs our Google services need are checked.",
  schema: Schema.Struct({
    pageSize: PageSize.annotate({
      title: "Results per page",
      description:
        "How many projects or enabled services to request when a call leaves out limit.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
    checkEveryMinutes: Schema.Int.check(
      Schema.isBetween({ minimum: 5, maximum: 1440 })
    )
      .annotate({
        title: "Check the needed APIs every (minutes)",
        description:
          "How often this worker checks by itself that every API our Google services need is switched on. A new sign-in or a new Google service is noticed at once, whatever this says.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  }),
});
