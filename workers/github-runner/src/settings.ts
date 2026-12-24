// The one thing to tune while it runs. What it may start and where (the repositories, the label, the
// socket, the program that makes a virtual machine) comes from the environment: any caller of
// configuration::set could change a setting (operator.ts).
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose whether this machine takes GitHub Actions jobs.",
  schema: Schema.Struct({
    take_jobs: Schema.Boolean.annotate({
      title: "Take jobs",
      description:
        "Turn off to take no new jobs. A job that is running ends as usual, and new ones wait at GitHub for up to a day.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  }),
});
