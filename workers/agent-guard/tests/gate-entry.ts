import { Effect, Predicate, Ref, Schema } from "effect";
import { defineFunction, implement } from "iii-effect";

/** The gate's entry as iii stores it: any JSON. One with `refused` in it takes no new value. */
export const settingsOf = (entry: Ref.Ref<typeof Schema.Json.Type>) =>
  [
    implement(
      defineFunction({
        description: "Stand-in for approval-gate::configuration-id.",
        id: "approval-gate::configuration-id",
        input: Schema.Struct({}),
        output: Schema.Struct({ id: Schema.String }),
      }),
      () => Effect.succeed({ id: "default-approval-gate" })
    ),
    implement(
      defineFunction({
        description: "Stand-in for configuration::get.",
        id: "configuration::get",
        input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
        output: Schema.Struct({ value: Schema.Json }),
      }),
      () => Ref.get(entry).pipe(Effect.map((value) => ({ value })))
    ),
    implement(
      defineFunction({
        description: "Stand-in for configuration::set.",
        id: "configuration::set",
        input: Schema.Struct({ id: Schema.String, value: Schema.Json }),
        output: Schema.Struct({}),
      }),
      ({ value }) =>
        Predicate.hasProperty(value, "refused")
          ? Effect.die("the value does not fit the schema")
          : Ref.set(entry, value).pipe(Effect.as({}))
    ),
  ] as const;
