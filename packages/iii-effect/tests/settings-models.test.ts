import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import { call, defineSettings, testLayer } from "../src/index.ts";
import { settingsFormat } from "../src/settings-entry.ts";
import { serveModels, settingsModels } from "../src/settings-models.ts";

const ask = async (
  worker: string,
  response?: {
    readonly models: readonly {
      readonly id: string;
      readonly provider: string;
    }[];
  }
) =>
  await Effect.runPromise(
    call(settingsModels("example"), {}).pipe(
      Effect.provide(
        serveModels("example").pipe(
          Layer.provideMerge(
            testLayer({
              caller: { worker },
              name: "example",
              intercept: (request, proceed) =>
                request.functionId === "router::models::list" &&
                response !== undefined
                  ? Effect.succeed(response)
                  : proceed,
            })
          )
        )
      )
    )
  );

test("only the app gets the router's model choices, qualified once and stripped of other fields", async () => {
  const catalog = {
    models: [
      {
        id: "one",
        provider: "sample",
        display_name: "First",
        pricing: { input: 2 },
      },
      { id: "sample::two", provider: "sample" },
      { id: "", provider: "sample" },
    ],
  };
  assert.deepEqual(await ask("browser:tab", catalog), {
    options: [
      { id: "sample::one", label: "First" },
      { id: "sample::two", label: "sample::two" },
    ],
  });
  await assert.rejects(ask("other", catalog));
});

test("an unavailable router differs from a catalog without any models", async () => {
  assert.deepEqual(await ask("browser:tab"), { options: null });
  assert.deepEqual(await ask("browser:tab", { models: [] }), { options: [] });
});

test("the empty model choice is declared without constraining the stored id", () => {
  const format = settingsFormat(
    Schema.Struct({ writer: Schema.String }),
    { writer: "" },
    [],
    { chatModels: { writer: "Off" } }
  );
  assert.deepEqual(format.properties, {
    writer: { type: "string", default: "", "x-chat-model-empty": "Off" },
  });
});

test("only workers with a chat model field serve the picker read", async () => {
  const schema = Schema.Struct({
    writer: Schema.String.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(""))
    ),
  });
  const registered = async (chatModels: { writer?: string }) => {
    const settings = defineSettings({
      description: "Writing",
      schema,
      chatModels,
    });
    return await Effect.runPromise(
      call(settingsModels("example"), {}).pipe(
        Effect.provide(
          settings.layer.pipe(
            Layer.provideMerge(
              testLayer({
                name: "example",
                caller: { worker: "browser:tab" },
                intercept: ({ functionId }, proceed) => {
                  switch (functionId) {
                    case "configuration::ensure": {
                      return Effect.succeed({ action: "seeded" });
                    }
                    case "configuration::get": {
                      return Effect.succeed({ id: "example", value: {} });
                    }
                    case "router::models::list": {
                      return Effect.succeed({ models: [] });
                    }
                    default: {
                      return proceed;
                    }
                  }
                },
              })
            )
          )
        )
      )
    );
  };
  assert.deepEqual(await registered({ writer: "Off" }), { options: [] });
  await assert.rejects(registered({}), { code: "function_not_found" });
});
