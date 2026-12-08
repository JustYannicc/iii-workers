// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field needs a default and a
// description. (Engine 0.27's console builds no form from it: see docs/upstream.md.)
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How greeter::greet greets.",
  schema: Schema.Struct({
    greeting: Schema.NonEmptyString.annotate({
      description:
        "The word greeter::greet puts before the name, such as Hello or Hi.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Hello"))),
  }),
});
