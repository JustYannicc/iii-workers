// A payload whose object key cannot be read reliably on this runtime is refused; see iii-effect's
// key self-test. A request body with such a key, with a person's input in it or not, is refused
// with nothing sent on a runtime that fails it, and sent exactly as given on one that passes it:
// never with other fields than its caller wrote.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import { CallFailed, call, keysGuarded, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { setInputLive } from "../src/input-functions.ts";
import { inputSecret } from "../src/inputs.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** The stand-in service with a text input filling /password at /api/body. */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    inputs: [
      {
        fills: [{ path: "/api/body", pointers: ["/password"] }],
        kind: "text",
        label: "Your password",
        name: "password",
      },
    ],
  },
};

const Body = Schema.Record(Schema.String, Schema.Json);
const decodeBody = Schema.decodeUnknownSync(Body);

let ownKeys = 0;
/** `fields` with a key of its own and `key` last, read as the key self-test reads its second object. */
const readAsTheSelfTest = (
  fields: Record<string, typeof Schema.Json.Type>,
  key: string
) => {
  ownKeys += 1;
  const first = `first-${ownKeys}`;
  const before = JSON.stringify({ ...fields, [first]: "", "\\": "" });
  JSON.parse(before);
  const sent = { ...fields, [first]: "", [key]: "leave at the door" };
  const text = JSON.stringify(sent);
  return { read: decodeBody(JSON.parse(text)), sent };
};

const sendAsTheSelfTestReads = async (
  fields: Record<string, typeof Schema.Json.Type>,
  key: string
) => {
  const made = makeWorld({});
  const live = serve(requestLive).pipe(Layer.provideMerge(made.layer));
  const { read, sent } = readAsTheSelfTest(fields, key);
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* sendIt() {
      yield* services.set(tasks.id, tasks);
      yield* connect(provider, "main", tasks);
      const name = inputSecret("tasks", "main", "password");
      made.secrets.set(name, "the-persons-password-0123456789");
      yield* setInputLive.handler({
        account: "main",
        input: "password",
        secret: `secret://${name}`,
        service: "tasks",
      });
      const before = provider.apiCalls.length;
      const answer = yield* call(request, {
        body: read,
        method: "POST",
        path: "/api/body",
        service: "tasks",
      }).pipe(Effect.exit);
      return { answer, before };
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return {
    ...exit.value,
    differs: JSON.stringify(read) !== JSON.stringify(sent),
    sent,
  };
};

/**
 * On a runtime that fails the key self-test, a refusal with no request; else a request whose body
 * holds every key exactly as written.
 */
const refusedOrExact = (
  outcome: Awaited<ReturnType<typeof sendAsTheSelfTestReads>>,
  key: string
) => {
  const { answer, before, differs, sent } = outcome;
  if (!(keysGuarded() && differs)) {
    assert.ok(Exit.isSuccess(answer), String(answer));
    const received = JSON.stringify(answer.value.body);
    for (const written of Object.keys(sent)) {
      // The answer quotes the body as text, so each key is in it as the caller escaped it.
      assert.ok(
        received.includes(JSON.stringify(JSON.stringify(written)).slice(1, -1)),
        `sent without ${JSON.stringify(written)}`
      );
    }
    assert.ok(sent[key] !== undefined);
    return;
  }
  assert.ok(Exit.isFailure(answer), "sent");
  const [reason] = answer.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error instanceof CallFailed);
  assert.equal(reason.error.code, "invalid_input");
  assert.match(reason.error.message, /key not readable on this runtime/u);
  assert.equal(provider.apiCalls.length, before, "the service saw a request");
};

for (const key of ["\t", "\n", '"']) {
  test(`a body with a person's input and the key ${JSON.stringify(key)}, refused unsent on a runtime that fails the key self-test, else sent exactly`, async () => {
    refusedOrExact(
      await sendAsTheSelfTestReads({ password: { $input: "password" } }, key),
      key
    );
  });

  test(`a body with the key ${JSON.stringify(key)} and no input, refused unsent on a runtime that fails the key self-test, else sent exactly`, async () => {
    refusedOrExact(await sendAsTheSelfTestReads({ item: "milk" }, key), key);
  });
}
