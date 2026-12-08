// What a person tunes while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the Service Management functions pick a site and how much they read.",
  schema: Schema.Struct({
    default_site: Schema.String.annotate({
      description:
        "The site a call uses when it names none and the account reaches several: its name, address or cloud id. Empty: such a call must name one.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    page_size: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
      .annotate({
        description:
          "How many requests, service desks, request types or comments a list answers when the call does not say.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  }),
});
