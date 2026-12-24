// What a person tunes while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the Service Management functions pick a site and how much they read.",
  schema: Schema.Struct({
    default_site: Schema.String.annotate({
      title: "Default site",
      description:
        "The site to use when a call does not name one, or empty to refuse such calls when the account reaches several or uses an API token.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    page_size: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
      .annotate({
        title: "Results per page",
        description:
          "How many requests, comments, service desks, request types or assets a list returns when a call does not say.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  }),
});
