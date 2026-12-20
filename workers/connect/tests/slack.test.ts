// A service shaped like Slack: the person's token under authed_user in the token answer, scopes
// asked for as user_scope, and a refused token answered with 200 and ok: false.
import assert from "node:assert/strict";

import { Effect, Exit, Struct } from "effect";
import { test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.slack = true;

const chat: OAuthService = {
  ...provider.service,
  api: {
    base_url: provider.service.api.base_url,
    token_refused: {
      field: "error",
      values: ["invalid_auth", "token_revoked"],
    },
  },
  auth: {
    ...provider.service.auth,
    scope_param: "user_scope",
    token_path: "authed_user",
  },
  id: "chat",
  name: "Chat",
};

const get = () =>
  requestLive.handler({ method: "GET", path: "/api/items", service: "chat" });

test("a token under authed_user signs in, and scopes go out as user_scope", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      const { record } = yield* connect(provider, "main", chat);
      return { record, response: yield* get() };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(provider.asked, ["read", "write"]);
  assert.equal(exit.value.record.identity.name, "ada@example.com");
  assert.equal(exit.value.response.status, 200);
});

test("a refused token answered with 200 and ok: false is renewed like a 401", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* renewed() {
      yield* connect(provider, "main", chat);
      const { refreshes } = provider;
      provider.expireAccessToken();
      const response = yield* get();
      return { refreshes: provider.refreshes - refreshes, response };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.refreshes, 1);
  assert.equal(exit.value.response.status, 200);
});

test("a file a caller fetches whose text names the token refused is its answer, and renews nothing: as text, or as bytes", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* fetched() {
      yield* connect(provider, "main", chat);
      const { refreshes } = provider;
      const text = yield* requestLive.handler({
        method: "GET",
        path: "/api/file-says-no-token",
        service: "chat",
      });
      const bytes = yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/file-says-no-token.json",
        service: "chat",
      });
      return {
        account: (yield* findAccount("chat", "main")).status,
        refreshes: provider.refreshes - refreshes,
        statuses: [text.status, bytes.status],
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    account: "connected",
    refreshes: 0,
    statuses: [200, 200],
  });
});

test("a renewal answered as a user token at the top is taken, with the person's refresh token", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* renewal() {
      yield* connect(provider, "main", chat);
      const { refreshes } = provider;
      // Twice: the second renewal can only work with the refresh token the first one stored.
      provider.expireAccessToken();
      yield* get();
      provider.expireAccessToken();
      const response = yield* get();
      return { refreshes: provider.refreshes - refreshes, response };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.refreshes, 2);
  assert.equal(exit.value.response.status, 200);
});

test("a renewal refused with 200 and ok: false ends the sign-in instead of looking like an outage", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusedRenewal() {
      yield* connect(provider, "main", chat);
      provider.revoked = true;
      const result = yield* Effect.exit(get());
      return { account: yield* findAccount("chat", "main"), result };
    })
  );
  provider.revoked = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.account.status, "needs_sign_in");
});

test("a sign-in the service ended surfaces as one that needs a person", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* ended() {
      yield* connect(provider, "main", chat);
      provider.revoked = true;
      return yield* Effect.exit(get());
    })
  );
  provider.revoked = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(Exit.isFailure(exit.value));
  const [reason] = exit.value.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error._tag === "SignInRequired");
});

const echo = {
  method: "GET",
  path: "/api/api.test",
  query: { error: "invalid_auth" },
  service: "chat",
} as const;

test.each([false, true])(
  "an echoed error leaves the account connected (expired first token: %s)",
  async (expired) => {
    const { close, run } = open(makeWorld());
    const exit = await run(
      Effect.gen(function* echoed() {
        yield* connect(provider, "main", chat);
        const { refreshes, apiCalls } = provider;
        const before = apiCalls.length;
        if (expired) {
          provider.expireAccessToken();
        }
        const answer = yield* requestLive.handler(echo);
        return {
          account: (yield* findAccount("chat", "main")).status,
          calls: apiCalls.slice(before),
          refreshes: provider.refreshes - refreshes,
          status: answer.status,
        };
      })
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    const pair = ["GET /api/api.test?error=invalid_auth", "GET /api/me"];
    assert.deepEqual(exit.value, {
      account: "connected",
      calls: expired ? [...pair, ...pair] : pair,
      refreshes: expired ? 1 : 0,
      status: 401,
    });
  }
);

test("without an identity request a body refusal reaches the caller but only HTTP 401 renews", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* unconfirmed() {
      const { record } = yield* connect(provider, "main", chat);
      const service = Struct.omit(chat, ["identity"]);
      const { refreshes } = provider;
      const answer = yield* sendAs(service, record, echo);
      const before = provider.refreshes - refreshes;
      provider.slack = false;
      provider.expireAccessToken();
      const renewed = yield* sendAs(service, record, {
        method: "GET",
        path: "/api/items",
      });
      return {
        before,
        after: provider.refreshes - refreshes,
        statuses: [answer.status, renewed.status],
      };
    })
  );
  provider.slack = true;
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { before: 0, after: 1, statuses: [401, 200] });
});

test("a changed identity origin gets no confirmation request", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* moved() {
      const { record } = yield* connect(provider, "main", chat);
      const before = provider.apiCalls.length;
      const answer = yield* sendAs(
        chat,
        { ...record, identity_origin: "https://previous.example.com" },
        echo
      );
      return { calls: provider.apiCalls.slice(before), status: answer.status };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    calls: ["GET /api/api.test?error=invalid_auth"],
    status: 401,
  });
});
