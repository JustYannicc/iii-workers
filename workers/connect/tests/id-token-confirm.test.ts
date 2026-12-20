import assert from "node:assert/strict";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import { checkAccount } from "../src/check.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { TokenFetch } from "../src/oauth.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld } from "./harness.ts";
import { clientId, identity, jwt, service } from "./id-token-provider.ts";

const confirm = "https://accounts.example.com/user/info";
const request = "https://api.example.com/denied";
const target = {
  ...service,
  api: {
    ...service.api,
    token_refused: { field: "error", values: ["invalid_auth"] },
  },
  identity: { ...identity, confirm_url: confirm },
};

test("only an ID token service may confirm a refusal at a declared HTTPS address", () => {
  assert.equal(whyNot(target), undefined);
  for (const url of [
    "/relative",
    "http://127.0.0.1/check",
    "https://name@example.com/check",
  ]) {
    assert.ok(
      whyNot({ ...target, identity: { ...identity, confirm_url: url } })
    );
  }
  assert.ok(
    whyNot({
      ...target,
      identity: { id: "sub", path: "/me", confirm_url: confirm },
    })
  );
});

const refused = async (
  reply: number | "offline" | "none" | "moved",
  callerStatus = 401
) => {
  const given = reply === "none" ? service : target;
  const seen: string[] = [];
  const answer = async (input: string | URL | Request, init?: RequestInit) => {
    const sent = new Request(input, init);
    await sent.text();
    seen.push(`${sent.url} ${sent.headers.get("authorization")}`);
    if (sent.url === request) {
      return Response.json({ error: "invalid_auth" }, { status: callerStatus });
    }
    if (reply === "offline") {
      throw new TypeError("offline");
    }
    if (reply === 302) {
      return Response.redirect(request);
    }
    return Response.json(
      { error: "invalid_auth" },
      { status: reply === "none" || reply === "moved" ? 401 : reply }
    );
  };
  let issued = 0;
  const run = Effect.gen(function* exercise() {
    yield* services.set(given.id, given);
    yield* operatorClients.set(given.id, { client_id: clientId });
    const sign = yield* SignIns;
    const url = yield* sign.begin(given, "main");
    const state = new URL(url).searchParams.get("state") ?? "";
    const { record } = yield* sign.finish({ code: "example", state });
    const checked = yield* checkAccount(given, record);
    const current =
      reply === "moved"
        ? {
            ...target,
            identity: {
              ...identity,
              confirm_url: "https://other.example.com/confirm",
            },
          }
        : given;
    const outcome = yield* sendAs(current, record, {
      method: "GET",
      path: "/denied",
    }).pipe(Effect.result);
    return {
      checked,
      issued,
      seen,
      status: (yield* findAccount(given.id, "main")).status,
      outcome:
        outcome._tag === "Failure"
          ? outcome.failure._tag
          : outcome.success.status,
    };
  });
  return await Effect.runPromise(
    run.pipe(
      Effect.provide(makeWorld().layer),
      Effect.provideService(FetchHttpClient.Fetch, answer),
      Effect.provideService(TokenFetch, async (url, options) => {
        const body = await new Request(url, options).text();
        const grant = new URLSearchParams(body).get("grant_type");
        issued += 1;
        return Response.json({
          access_token: `access-${issued}`,
          expires_in: 3600,
          id_token: grant === "authorization_code" ? jwt() : undefined,
          refresh_token: "private-refresh-key",
          token_type: "Bearer",
        });
      })
    )
  );
};

const initial = `${request} Bearer access-1`;
const renewed = `${request} Bearer access-2`;
const firstCheck = `${confirm} Bearer access-1`;

for (const reply of [200, 302, 403, 503, "offline"] as const) {
  test(`a confirmation of ${reply} leaves the account connected and returns the caller's 401`, async () => {
    assert.deepEqual(await refused(reply), {
      checked: "connected",
      issued: 1,
      seen: [initial, firstCheck],
      status: "connected",
      outcome: 401,
    });
  });
}

test("only direct 401s confirmed with each token end the sign-in", async () => {
  assert.deepEqual(await refused(401), {
    checked: "connected",
    issued: 2,
    seen: [initial, firstCheck, renewed, `${confirm} Bearer access-2`],
    status: "needs_sign_in",
    outcome: "SignInRequired",
  });
});

test("without a confirmation URL two direct API 401s end the sign-in", async () => {
  assert.deepEqual(await refused("none"), {
    checked: "connected",
    issued: 2,
    seen: [initial, renewed],
    status: "needs_sign_in",
    outcome: "SignInRequired",
  });
});

test("a moved confirmation origin receives no token", async () => {
  const result = await refused("moved");
  assert.deepEqual(result.seen, [initial]);
  assert.equal(result.status, "connected");
});

test("a refusal in the caller's body alone never triggers confirmation", async () => {
  const result = await refused(401, 200);
  assert.deepEqual(result.seen, [initial]);
  assert.equal(result.status, "connected");
});
