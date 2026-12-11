// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field needs a default and a
// description. (Engine 0.27's console builds no form from it: see docs/upstream.md.)
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "What nebula counts as the person's Nebula.",
  schema: Schema.Struct({
    include_podcasts: Schema.Boolean.annotate({
      description:
        "Whether the lists, the creators followed and what is new include Nebula's podcasts beside its videos.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  }),
});
