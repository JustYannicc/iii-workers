// Which model answers a thinking step: the one in the settings, else the one iii's own workers fall
// back to, the default model of the first provider that is set up, by id.
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { settings } from "../settings.ts";

export const routerProviders = defineFunction({
  description: "The model providers llm-router knows.",
  id: "router::provider::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    providers: Schema.Array(
      Schema.Struct({
        available: Schema.Boolean,
        configured: Schema.Boolean,
        credential_env_var: Schema.optionalKey(Schema.NullOr(Schema.String)),
        default_model: Schema.optionalKey(Schema.NullOr(Schema.String)),
        id: Schema.String,
      })
    ),
  }),
});

export interface Choice {
  readonly model: string;
  readonly provider?: string;
}

/** None when nothing is set and no provider is set up. */
export const thinkingModel = Effect.gen(function* chooseModel() {
  const { model } = yield* settings.get;
  if (model !== "") {
    return { model } satisfies Choice;
  }
  const { providers } = yield* call(routerProviders, {});
  const ready = providers
    .filter(
      (provider) =>
        provider.available &&
        (provider.configured ||
          (provider.credential_env_var ?? undefined) === undefined)
    )
    .toSorted((a, b) => (a.id < b.id ? -1 : 1))
    .flatMap(({ default_model, id }): readonly Choice[] =>
      (default_model ?? "") === ""
        ? []
        : [{ model: default_model ?? "", provider: id }]
    );
  return ready[0];
});
