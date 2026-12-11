// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field needs a default and a
// description. (Engine 0.27's console builds no form from it: see docs/upstream.md.)
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How greeter::greet and greeter::compose greet.",
  schema: Schema.Struct({
    greeting: Schema.NonEmptyString.annotate({
      description:
        "The word greeter::greet puts before the name, such as Hello or Hi.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Hello"))),
    // A model is a setting: the router picks the provider, the account and the key.
    model: Schema.String.annotate({
      description:
        "The model greeter::compose asks, an id from router::models::list. Empty turns greeter::compose off.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
