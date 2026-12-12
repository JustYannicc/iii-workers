// Effect's own provider package, for what the router cannot carry, and only against the engine's
// own model front door: never with a vendor's key. `front-door.ts` builds its client from the
// worker's environment (the front door's address, and the reference to the worker's own client
// key), never from a setting, so whoever can change a setting cannot choose where the key goes.
// The front doors here are local HTTP stand-ins; the key must reach the right one only as the
// bearer header, and never the worker's wide event.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { test } from "node:test";

import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { call, defineFunction, implement, serve } from "iii-effect";

import * as FrontDoor from "../src/front-door.ts";
import { testWorker } from "./support/test-worker.ts";

const KEY = "sk-front-door-test-7f3a";

interface Seen {
  readonly authorization: string | undefined;
  readonly path: string | undefined;
}

const answer = JSON.stringify({
  choices: [
    {
      finish_reason: "stop",
      index: 0,
      message: { content: "short", role: "assistant" },
    },
  ],
  created: 1,
  id: "r1",
  model: "m-1",
  object: "chat.completion",
  usage: { completion_tokens: 1, prompt_tokens: 3, total_tokens: 4 },
});

/** A stand-in front door on loopback; `seen` records every request it gets. */
const standIn = async () => {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push({
        authorization: request.headers.authorization,
        path: request.url,
      });
      response.setHeader("content-type", "application/json");
      response.end(answer);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return { seen, server, url: `http://127.0.0.1:${address.port}/v1` };
};

const setEnvironment = (next: Record<string, string | undefined>) => {
  for (const [name, value] of Object.entries(next)) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, name);
    } else {
      process.env[name] = value;
    }
  }
};

/** Runs `body` with the front door's variables set as the machine would set them. */
const withEnvironment = async <A>(
  values: Record<string, string | undefined>,
  body: () => Promise<A>
) => {
  const before = Object.fromEntries(
    Object.keys(values).map((name) => [name, process.env[name]])
  );
  setEnvironment(values);
  try {
    return await body();
  } finally {
    setEnvironment(before);
  }
};

// An address that carries a user name and a password.
const WITH_CREDENTIALS = Object.assign(
  new URL("https://models.example.org/v1"),
  {
    password: "pw",
    username: "reader",
  }
).href;

const verdict = async (raw: string) =>
  Exit.isSuccess(await Effect.runPromiseExit(FrontDoor.checkAddress(raw)));

const summarise = defineFunction({
  description: "Summarise a text with a model behind the engine's front door.",
  id: "example::summarise",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ summary: Schema.String }),
});

// Built per invocation, so a rotated key applies to the next call.
const model = OpenAiLanguageModel.layer({ model: "m-1" }).pipe(
  Layer.provide(
    FrontDoor.layer((door) =>
      OpenAiClient.layer({ apiKey: door.key, apiUrl: door.url })
    )
  ),
  Layer.provide(FetchHttpClient.layer)
);

const summariseLive = implement(summarise, ({ text }) =>
  LanguageModel.generateText({ prompt: `Summarise: ${text}` }).pipe(
    Effect.map((response) => ({ summary: response.text })),
    Effect.provide(model),
    Effect.orDie
  )
);

await test("a provider package reaches the front door in the worker's environment with its client key, whatever a setting says, and logs no key", async () => {
  const door = await standIn();
  // What a setting would offer: another address. The worker's settings reach Effect's `Config`
  // through a provider like this one; the front door does not read it.
  const elsewhere = await standIn();
  const events: unknown[] = [];
  const worker = testWorker({
    intercept: (made, proceed) =>
      made.functionId === "secrets::resolve"
        ? Effect.succeed({ name: "FRONT_DOOR_CLIENT_KEY", value: KEY })
        : proceed,
    onEvent: (event) => {
      events.push(event);
    },
  });
  try {
    const result = await withEnvironment(
      {
        [FrontDoor.KEY_VARIABLE]: "secret://FRONT_DOOR_CLIENT_KEY",
        [FrontDoor.URL_VARIABLE]: door.url,
      },
      async () =>
        await Effect.runPromise(
          call(summarise, { text: "a long text" }).pipe(
            Effect.provide(
              serve(summariseLive).pipe(
                Layer.provideMerge(worker),
                Layer.provideMerge(
                  ConfigProvider.layer(
                    ConfigProvider.fromUnknown({
                      [FrontDoor.URL_VARIABLE]: elsewhere.url,
                      frontDoorUrl: elsewhere.url,
                    })
                  )
                )
              )
            )
          )
        )
    );
    assert.deepEqual(result, { summary: "short" });
    assert.equal(door.seen[0]?.path, "/v1/chat/completions");
    assert.equal(door.seen[0]?.authorization, `Bearer ${KEY}`);
    assert.deepEqual(elsewhere.seen, []);
    assert.ok(events.length > 0);
    assert.doesNotMatch(JSON.stringify(events), new RegExp(KEY, "u"));
  } finally {
    door.server.close();
    elsewhere.server.close();
  }
});

await test("the key goes only over https, or plain http to this machine, and never to an address with credentials", async () => {
  const cases = [
    ["https://models.example.org/v1", true],
    ["http://127.0.0.1:8080/v1", true],
    ["http://127.4.5.6/v1", true],
    ["http://localhost:8080/v1", true],
    ["http://[::1]:8080/v1", true],
    ["http://models.example.org/v1", false],
    ["http://127.0.0.1.example.org/v1", false],
    [WITH_CREDENTIALS, false],
    ["ftp://models.example.org/v1", false],
    ["models.example.org", false],
  ] as const;
  const verdicts = await Promise.all(
    cases.map(async ([raw]) => [raw, await verdict(raw)] as const)
  );
  assert.deepEqual(verdicts, cases);
});

await test("with no front door in the environment, or a key that is not a reference, nothing is resolved or sent", async () => {
  const asked: string[] = [];
  const worker = testWorker({
    intercept: (made, proceed) => {
      asked.push(made.functionId);
      return proceed;
    },
  });
  const reasonWith = async (values: Record<string, string | undefined>) =>
    await withEnvironment(values, async () => {
      const failure = await Effect.runPromise(
        Effect.flip(FrontDoor.frontDoor).pipe(Effect.provide(worker))
      );
      return failure._tag === "FrontDoorUnavailable" ? failure.reason : "";
    });
  const unset = await reasonWith({
    [FrontDoor.KEY_VARIABLE]: "secret://FRONT_DOOR_CLIENT_KEY",
    [FrontDoor.URL_VARIABLE]: undefined,
  });
  assert.match(unset, /III_FRONT_DOOR_URL is not set/u);
  const pasted = await reasonWith({
    [FrontDoor.KEY_VARIABLE]: KEY,
    [FrontDoor.URL_VARIABLE]: "https://models.example.org/v1",
  });
  assert.match(pasted, /III_FRONT_DOOR_KEY must be a reference/u);
  assert.doesNotMatch(pasted, new RegExp(KEY, "u"));
  const fromEnvironment = await reasonWith({
    [FrontDoor.KEY_VARIABLE]: "env://FRONT_DOOR_CLIENT_KEY",
    [FrontDoor.URL_VARIABLE]: "https://models.example.org/v1",
  });
  assert.match(fromEnvironment, /III_FRONT_DOOR_KEY must be a reference/u);
  const plain = await reasonWith({
    [FrontDoor.KEY_VARIABLE]: "secret://FRONT_DOOR_CLIENT_KEY",
    [FrontDoor.URL_VARIABLE]: "http://models.example.org/v1",
  });
  assert.match(plain, /must be https/u);
  assert.ok(!asked.includes("secrets::resolve"), asked.join(", "));
});
