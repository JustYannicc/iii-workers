// A service's answer is read as JSON only where connect can trust its field names: on a runtime
// whose own check says it cannot, an answer with a field name holding a backslash is refused,
// through connect::request, rather than passed on with a field it could not tell for certain.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import {
  AnswerNamesTrusted,
  namesReadAsWritten,
  readAnswerJson,
} from "../src/answer-json.ts";
import { request } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

test("where field names cannot be trusted, an answer naming a field with a backslash is not read", () => {
  assert.deepEqual(readAnswerJson('{"a":{"b\\\\c":1}}', false), {
    unread: "untrusted_names",
  });
  assert.deepEqual(
    readAnswerJson('[{"ok":true,"list":[{"x\\\\":0}]}]', false),
    {
      unread: "untrusted_names",
    }
  );
  // Escapes in values say nothing about names.
  assert.deepEqual(readAnswerJson('{"path":"C:\\\\x\\t"}', false), {
    json: { path: "C:\\x\t" },
  });
  assert.deepEqual(readAnswerJson("not json", false), { unread: "not_json" });
});

test("where field names can be trusted, the same answer is read as it is", () => {
  assert.deepEqual(readAnswerJson('{"a":{"b\\\\c":1}}', true), {
    json: { a: { "b\\c": 1 } },
  });
});

test("connect::request refuses an answer whose names this runtime cannot vouch for, and passes one it can", async () => {
  const world = makeWorld();
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* odd() {
      yield* services.set(provider.service.id, provider.service);
      yield* connect(provider, "main", provider.service);
      return yield* call(request, {
        method: "GET",
        path: "/api/backslash-name",
        service: provider.service.id,
      });
    }).pipe(Effect.provide(live))
  );
  if (namesReadAsWritten) {
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value.body, {
      "odd\\name": 1,
      password: "kept-back",
    });
  } else {
    assert.ok(Exit.isFailure(exit), "the answer was passed on");
    assert.match(String(exit), /cannot read with certainty/u);
  }
});

test("a renewal whose token answer this runtime cannot vouch for takes no token and keeps the sign-in", async () => {
  const world = makeWorld();
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* renew() {
      yield* services.set(provider.service.id, provider.service);
      yield* connect(provider, "main", provider.service);
      provider.tokenExtra = { "odd\\name": 1 };
      provider.expireAccessToken();
      const answer = yield* call(request, {
        method: "GET",
        path: "/api/me",
        service: provider.service.id,
      }).pipe(Effect.exit);
      const record = yield* storedAccount({
        account: "main",
        service: provider.service.id,
      });
      return { answer, record };
    }).pipe(Effect.provide(live))
  );
  provider.tokenExtra = {};
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, record } = exit.value;
  assert.ok(Option.isSome(record));
  if (namesReadAsWritten) {
    assert.ok(Exit.isSuccess(answer), String(answer));
  } else {
    assert.ok(Exit.isFailure(answer), "a token was taken from the answer");
    assert.match(String(answer), /could not be read with certainty/u);
    assert.equal(record.value.status, "connected");
  }
});

/** A base64 request to the stand-in's backslash-named answer, its service withholding password. */
const asBytes = async (trusted: boolean) => {
  const world = makeWorld();
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  // A field the service withholds: the bytes may only go back once it is blanked.
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["password"] },
  };
  return await Effect.runPromiseExit(
    Effect.gen(function* bytes() {
      yield* services.set(withholding.id, withholding);
      yield* connect(provider, "main", withholding);
      return yield* call(request, {
        answer: "base64",
        method: "GET",
        path: "/api/backslash-name",
        service: withholding.id,
      });
    }).pipe(
      Effect.provide(live),
      Effect.provideService(AnswerNamesTrusted, trusted)
    )
  );
};

test("an answer asked for as base64 is refused before its bytes go back, wherever this runs", async () => {
  const refused = await asBytes(false);
  assert.ok(Exit.isFailure(refused), "the bytes were handed back");
  assert.match(String(refused), /ServiceUnavailable/u);
  assert.match(String(refused), /cannot read with certainty/u);
  assert.ok(!String(refused).includes("kept-back"));
  const read = await asBytes(true);
  assert.ok(Exit.isSuccess(read), String(read));
  assert.deepEqual(
    JSON.parse(Buffer.from(String(read.value.body), "base64").toString()),
    { "odd\\name": 1, password: "[withheld]" }
  );
});
