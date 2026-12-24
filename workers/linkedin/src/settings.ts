// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field needs a default and a
// description. (Engine 0.27's console builds no form from it: see docs/upstream.md.)
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/** The pace a LinkedIn account is used at when nobody changed it: one page every 5 seconds. */
export const PACE_MS = 5000;

export const settings = defineSettings({
  description:
    "How fast linkedin works on a person's LinkedIn profile, and how long it waits for LinkedIn to save.",
  schema: Schema.Struct({
    pace_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 60_000, minimum: 250 })
    )
      .annotate({
        title: "Minimum gap between requests (milliseconds)",
        description:
          "How long to wait between two requests to LinkedIn for one account.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(PACE_MS))),
    save_wait_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 60_000, minimum: 1000 })
    )
      .annotate({
        title: "Wait for LinkedIn forms (milliseconds)",
        description:
          "How long a profile edit waits for LinkedIn to show or close a form before giving up, which after saving can leave it unclear whether the change went through.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15_000))),
  }),
});
