// The router owns model discovery. A settings form asks only its own worker, and receives
// just the id to save and the name to show. No catalog or provider configuration is stored.
import { Effect, Schema } from "effect";

import { call } from "./call.ts";
import { defineFunction } from "./contract.ts";
import { settingsModelsId } from "./ids.ts";
import { implement, serve } from "./serve.ts";

const catalog = defineFunction({
  description: "Read the router's chat models.",
  id: "router::models::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        provider: Schema.String,
        display_name: Schema.optional(Schema.NullOr(Schema.String)),
      })
    ),
  }),
  readOnly: true,
});

export const settingsModels = (worker: string) =>
  defineFunction({
    callers: "app",
    description: "List the chat models available for this worker's settings.",
    id: settingsModelsId(worker),
    input: Schema.Struct({}),
    internal: true,
    output: Schema.Struct({
      options: Schema.NullOr(
        Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }))
      ),
    }),
    readOnly: true,
  });

export const serveModels = (worker: string) =>
  serve(
    implement(settingsModels(worker), () =>
      call(catalog, {}, { timeout: "4 seconds" }).pipe(
        Effect.map(({ models }) => ({
          options: models.flatMap((model) => {
            const id = model.id.trim();
            const provider = model.provider.trim();
            const label = model.display_name?.trim() ?? "";
            if (!id) {
              return [];
            }
            return [
              {
                id: provider && !id.includes("::") ? `${provider}::${id}` : id,
                label: label || id,
              },
            ];
          }),
        })),
        Effect.tapError(({ code }) =>
          Effect.logWarning("Chat model list unavailable").pipe(
            Effect.annotateLogs({ code })
          )
        ),
        Effect.orElseSucceed(() => ({ options: null }))
      )
    )
  );
