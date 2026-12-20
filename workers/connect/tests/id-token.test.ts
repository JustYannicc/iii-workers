import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { checkAccount } from "../src/check.ts";
import { callbackPage } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { operatorClients, TokenFetch } from "../src/oauth.ts";
import { callbackPageLive } from "../src/routes.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { signsInAlike } from "../src/suite-replaced.ts";
import { makeWorld, SCOPES } from "./harness.ts";

const issuer = "accounts.example.com";
const clientId = "example-client";
const endpoint = "https://accounts.example.com/token";
const identity = {
  from: "id_token",
  id: "sub",
  issuer: ["accounts.example.org", issuer],
  name: "email",
} as const;
const service: OAuthService = {
  api: { base_url: "https://api.example.com" },
  auth: {
    authorization_endpoint: "https://accounts.example.com/authorize",
    client: { type: "operator" },
    issuer: "https://accounts.example.com",
    scopes: ["openid", "email"],
    token_endpoint: endpoint,
    type: "oauth2",
  },
  id: "tasks",
  identity,
  name: "Tasks",
};

type Fields = Readonly<Record<string, string | number | readonly string[]>>;
const encoded = (value: Fields) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (changes: Fields = {}) =>
  [
    encoded({ alg: "RS256" }),
    encoded({
      aud: clientId,
      email: "person@example.com",
      exp: 4_102_444_800,
      iss: issuer,
      private: "never-keep-this-claim",
      sub: "user-42",
      ...changes,
    }),
    "c2ln",
  ].join(".");

// The only HTTP exchange allowed is a POST to the declared HTTPS endpoint.
const signIn = async (
  first: string | undefined,
  renewals: readonly (string | undefined)[] = [],
  problem?: "http" | "redirect" | "access" | "refresh"
) => {
  const events: WideEvent[] = [];
  const lines: string[] = [];
  const world = makeWorld({
    caller: { worker: "http" },
    onEvent: (event) => {
      events.push(event);
    },
    onLog: (_level, message) => {
      lines.push(message);
    },
  });
  const tokenUrl = problem === "http" ? "http://127.0.0.1/token" : endpoint;
  const given =
    problem === "http"
      ? {
          ...service,
          auth: {
            ...service.auth,
            issuer: new URL(tokenUrl).origin,
            token_endpoint: tokenUrl,
          },
        }
      : service;
  const requests: string[] = [];
  const responses = [first, ...renewals];
  const send = async (url: string, options: RequestInit) => {
    const form = new URLSearchParams(await new Request(url, options).text());
    requests.push(`${options.method} ${url} ${form.get("grant_type")}`);
    const response = Response.json({
      access_token: problem === "access" ? first : "private-access-key",
      expires_in: 1,
      id_token: responses.shift(),
      refresh_token: problem === "refresh" ? first : "private-refresh-key",
      token_type: "Bearer",
    });
    if (problem === "redirect") {
      Object.defineProperty(response, "redirected", { value: true });
    }
    return response;
  };
  const live = serve(callbackPageLive).pipe(Layer.provideMerge(world.layer));
  const result = await Effect.runPromise(
    Effect.gen(function* run() {
      yield* services.set(given.id, given);
      yield* operatorClients.set(service.id, { client_id: clientId });
      const url = yield* (yield* SignIns).begin(given, "main");
      const state = new URL(url).searchParams.get("state") ?? "";
      const page = yield* call(callbackPage, {
        headers: {},
        query_params: { code: "example-code", state },
      });
      const checks = [];
      for (const _renewal of renewals) {
        const [record] = yield* accountsOf();
        assert.ok(record);
        checks.push(yield* checkAccount(service, record));
      }
      return { accounts: yield* accountsOf(), checks, page };
    }).pipe(Effect.provide(live), Effect.provideService(TokenFetch, send))
  );
  const outside = JSON.stringify([
    ...SCOPES.flatMap(world.records),
    ...world.secrets.values(),
    ...world.events,
    ...events,
    ...lines,
    result,
  ]);
  assert.ok(events.length > 0);
  assert.equal(outside.includes("never-keep-this-claim"), false);
  for (const token of [first, ...renewals]) {
    if (token !== undefined) {
      assert.equal(outside.includes(token), false);
    }
  }
  assert.deepEqual(requests, [
    `POST ${tokenUrl} authorization_code`,
    ...renewals.map(() => `POST ${tokenUrl} refresh_token`),
  ]);
  return { ...result, writes: world.writes };
};

test("sign-in uses the ID token, and health checks renew with or without one", async () => {
  const result = await signIn(jwt(), [
    jwt({ aud: ["another", clientId], email: "new@example.com" }),
    undefined,
  ]);
  assert.equal(result.page.status_code, 200);
  assert.match(result.page.body, /person@example.com/u);
  assert.deepEqual(result.checks, ["connected", "connected"]);
  assert.deepEqual(result.accounts[0]?.identity, {
    id: "user-42",
    name: "new@example.com",
  });
});

test("a name that echoes the access key is withheld", async () => {
  const result = await signIn(jwt({ email: "private-access-key@example.com" }));
  assert.deepEqual(result.accounts[0]?.identity, {
    id: "user-42",
    name: "user-42",
  });
});

for (const [reason, token] of [
  ["missing", undefined],
  ["malformed", "broken-id-token"],
  ["issuer", jwt({ iss: `https://${issuer}` })],
  ["audience", jwt({ aud: "another" })],
  ["authorized party", jwt({ azp: "another" })],
  ["empty signature", jwt().replace(/c2ln$/u, "")],
  ["expiry", jwt({ exp: 1 })],
  ["echoed refresh key", jwt({ sub: "private-refresh-key" })],
] as const) {
  test(`refuses an ID token with a problem (${reason}) without saving it`, async () => {
    const result = await signIn(token);
    assert.equal(result.page.status_code, 400);
    assert.match(result.page.body, /missing or invalid ID token/u);
    assert.deepEqual(result.accounts, []);
    assert.equal(result.writes, 0);
  });
}

for (const [reason, token] of [
  ["another person", jwt({ sub: "user-43" })],
  ["an expired token", jwt({ exp: 1 })],
] as const) {
  test(`a renewal refuses ${reason}`, async () => {
    const result = await signIn(jwt(), [token]);
    assert.deepEqual(result.checks, ["needs_sign_in"]);
    assert.equal(result.accounts[0]?.identity.id, "user-42");
  });
}

test("ID token identity needs openid, an exact issuer and HTTPS without a GET", () => {
  assert.equal(whyNot(service), undefined);
  assert.equal(
    whyNot({ ...service, identity: { ...identity, issuer } }),
    undefined
  );
  assert.match(
    whyNot({ ...service, auth: { ...service.auth, scopes: ["email"] } })
      ?.text ?? "",
    /openid/u
  );
  assert.ok(whyNot({ ...service, identity: { ...identity, issuer: [] } }));
  assert.ok(whyNot({ ...service, identity: { ...identity, path: "/user" } }));
  assert.ok(
    whyNot({
      ...service,
      auth: { ...service.auth, token_endpoint: "http://127.0.0.1/token" },
    })
  );
});

for (const problem of ["http", "redirect", "access", "refresh"] as const) {
  test(`the ID token must be distinct and arrive directly over TLS (${problem})`, async () => {
    const result = await signIn(jwt(), [], problem);
    assert.equal(result.page.status_code, 400);
    assert.match(result.page.body, /missing or invalid ID token/u);
    assert.equal(result.writes, 0);
  });
}

test("suite members must agree on the ID token issuer and claims", () => {
  assert.equal(
    signsInAlike(service, { ...service, identity: { ...identity, issuer } }),
    false
  );
  assert.equal(
    signsInAlike(service, {
      ...service,
      identity: { ...identity, id: "email" },
    }),
    false
  );
  assert.equal(
    signsInAlike(service, { ...service, identity: { path: "/me", id: "sub" } }),
    false
  );
});
