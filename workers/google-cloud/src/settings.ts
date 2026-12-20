import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const PageSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 200 })
);

export const settings = defineSettings({
  description: "How many results Google Cloud returns at a time.",
  schema: Schema.Struct({
    pageSize: PageSize.annotate({
      title: "Results per page",
      description:
        "How many projects or enabled services to request when a call leaves out limit.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
  }),
});
