// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

export const settings = defineSettings({
  description:
    "Choose how long the tools may run and how often they are tried.",
  schema: Schema.Struct({
    check_hours: between(0, 168)
      .annotate({
        description:
          "How often each tool is tried with each connected account, with 0 trying it only at start and when an account changes.",
        title: "Try the tools every (hours)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
    longest_run_seconds: between(10, 900)
      .annotate({
        description: "A command that takes longer than this is stopped.",
        title: "Longest run (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(120))),
    output_kilobytes: between(4, 1024)
      .annotate({
        description:
          "How much of what a command prints is returned, leaving out the rest.",
        title: "Most output (kilobytes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(64))),
  }),
});
