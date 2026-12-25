// Run the Maps descriptions against Connect's real request path with synthetic Google replies.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { geocoding, places } from "../../google-maps/src/service.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

interface Answer {
  readonly status: number;
  readonly body: Schema.Json;
  readonly type?: string;
}

const check = async (
  service: Service,
  path: string,
  success: Schema.Json,
  inconclusive: readonly Answer[],
  refusal: Answer
) => {
  let answer: Answer = { status: 200, body: success };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    // Google is away for the check made as the key is given: its first use is what proves it.
    if (url.pathname === service.api.check?.path) {
      response.writeHead(503).end();
      return;
    }
    assert.equal(url.pathname, path);
    assert.equal(url.searchParams.get("key"), "synthetic-maps-key");
    response.writeHead(answer.status, {
      "content-type": answer.type ?? "application/json",
    });
    response.end(JSON.stringify(answer.body));
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  );
  const api = { ...service.api, base_url: `http://127.0.0.1:${address.port}` };
  const made = makeWorld();
  const { run, close } = open(made);
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* useKey() {
      yield* registerServiceLive.handler({ ...service, api }).pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            worker: "google-maps",
            function: undefined,
            invocation: undefined,
          },
          functionId: "connect::services::register",
          invocationId: "test",
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        })
      );
      yield* linkNewKeyLive.handler({
        key: "synthetic-maps-key",
        service: service.id,
      });
      const use = (languageCode: string) =>
        requestLive.handler({
          service: service.id,
          path,
          ...(service.id === places.service.id
            ? {
                method: "POST" as const,
                body: { textQuery: "Paris", languageCode },
              }
            : { method: "GET" as const, query: { address: "Paris" } }),
        });
      const account = listAccountsLive
        .handler({})
        .pipe(Effect.map(({ accounts }) => accounts[0]));
      yield* use("en");
      const before = yield* account;
      assert.equal(before?.status, "connected");
      assert.equal(before.key_unchecked, undefined);
      const count = made.events.length;
      for (const reply of inconclusive) {
        answer = reply;
        const response = yield* use("invalid");
        assert.equal(response.status, reply.status);
        assert.deepEqual(yield* account, before);
      }
      assert.equal(made.events.length, count);
      answer = refusal;
      const failure = yield* use("en").pipe(Effect.flip);
      assert.equal(failure._tag, "SignInRequired");
      assert.equal((yield* account)?.status, "needs_sign_in");
      assert.deepEqual(
        made.events.slice(count).map((event) => event.status),
        ["needs_sign_in"]
      );
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
};

const search = "/v1/places:searchText";
const invalidKey = {
  error: {
    status: "PERMISSION_DENIED",
    details: [{ locale: "en" }, { reason: "API_KEY_INVALID" }],
  },
};

test("a bad Places query and a permission error leave a working key connected until Google rejects the key", async () => {
  await check(
    places.service,
    search,
    { places: [] },
    [
      {
        status: 400,
        body: {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: "Invalid language code",
          },
        },
      },
      {
        status: 403,
        body: {
          error: {
            status: "PERMISSION_DENIED",
            details: [{ reason: "SERVICE_DISABLED" }],
          },
        },
      },
      { status: 403, body: invalidKey, type: "text/plain" },
    ],
    { status: 403, body: invalidKey }
  );
});

test("Places can reject the key by message alone", async () => {
  await check(places.service, search, { places: [] }, [], {
    status: 400,
    body: {
      error: {
        status: "INVALID_ARGUMENT",
        message: "API key not valid. Please pass a valid API key.",
      },
    },
  });
});

test("Geocoding needs both REQUEST_DENIED and a key error", async () => {
  const error_message = "The provided API key is invalid.";
  await check(
    geocoding.service,
    "/maps/api/geocode/json",
    { results: [], status: "ZERO_RESULTS" },
    [
      {
        status: 200,
        body: {
          status: "REQUEST_DENIED",
          error_message: "This API project is not authorized to use this API.",
        },
      },
      { status: 200, body: { status: "REQUEST_DENIED" } },
      { status: 200, body: { status: "INVALID_REQUEST", error_message } },
    ],
    { status: 200, body: { status: "REQUEST_DENIED", error_message } }
  );
});
