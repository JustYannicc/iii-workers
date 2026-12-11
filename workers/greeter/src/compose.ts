import { Effect } from "effect";
import { LanguageModel } from "effect/ai";
import { EvlogLogger, implement } from "iii-effect";
import * as IiiLanguageModel from "iii-effect-adapters/language-model";

import { BlankName, compose, ModelFailed, NoModel } from "./contracts.ts";
import { settings } from "./settings.ts";

// A function that needs a model asks it through iii's model router: the worker names a model,
// from a setting, and holds no key; the router picks the provider and the account.
export const composeLive = implement(compose, ({ name }) =>
  Effect.gen(function* composeHandler() {
    const log = yield* EvlogLogger;
    log.set({ compose: { name } });
    if (name.trim() === "") {
      return yield* new BlankName({ given: name });
    }
    const { model } = yield* settings.get;
    if (model.trim() === "") {
      return yield* new NoModel({ setting: "model" });
    }
    log.set({ compose: { model } });
    const response = yield* LanguageModel.generateText({
      prompt: `Write a one-line greeting for ${name}. Reply with the greeting only.`,
    }).pipe(
      Effect.provide(IiiLanguageModel.layer({ maxOutputTokens: 60, model })),
      Effect.mapError(
        (failed) => new ModelFailed({ reason: failed.reason._tag })
      )
    );
    log.set({ compose: { finish: response.finishReason } });
    return { message: response.text.trim() };
  })
);
