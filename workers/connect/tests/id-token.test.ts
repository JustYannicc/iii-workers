import assert from "node:assert/strict";

import { Effect, Layer, Option, Redacted } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { checkAccount } from "../src/check.ts";
import { callbackPage } from "../src/contracts.ts";
import { tokenIdentity } from "../src/id-token.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { TokenFetch } from "../src/oauth.ts";
import { callbackPageLive } from "../src/routes.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { atSite } from "../src/sites.ts";
import { signsInAlike } from "../src/suite-replaced.ts";
import { landed } from "./attempt-checks.ts";
import { makeWorld, SCOPES } from "./harness.ts";
import {
  clientId,
  endpoint,
  identity,
  issuer,
  jwt,
  service,
} from "./id-token-provider.ts";

// The only HTTP exchange allowed is a POST to the declared HTTPS endpoint.
const signIn = async (
  first: string | undefined,
  renewals: readonly (string | undefined)[] = [],
  problem?: "http" | "redirect" | "access" | "refresh",
  scope?: string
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
      scope,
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
      }).pipe(Effect.flatMap(landed));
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
  // The page is kept under an id a link carries, so it does not say who signed in.
  assert.doesNotMatch(result.page.body, /person@example.com/u);
  assert.deepEqual(result.checks, ["connected", "connected"]);
  assert.deepEqual(result.accounts[0]?.identity, {
    id: "user-42",
    name: "new@example.com",
  });
});

test("an ID token shows its own scopes, and email only when it carries one", async () => {
  const listed = await signIn(jwt(), [], undefined, "tasks:read");
  assert.equal(listed.page.status_code, 200);
  assert.deepEqual(listed.accounts[0]?.scopes, ["openid", "email"]);
  const nameless = await signIn(
    jwt({ email: [] }),
    [],
    undefined,
    "tasks:read"
  );
  assert.equal(nameless.page.status_code, 400);
  assert.deepEqual(nameless.accounts, []);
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

/** Why a service with a site per account cannot take these issuers, if it cannot. */
const regional = (issuers: string[]) =>
  whyNot({
    ...service,
    auth: { ...service.auth, issuer: "https://accounts.{site}" },
    identity: { ...identity, issuer: issuers },
    site: { example: "example.com", kind: "host", name: "Your region" },
  });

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
  assert.equal(
    regional(["accounts.{site}", "https://accounts.{site}"]),
    undefined
  );
  assert.match(
    regional(["accounts.{site}", "accounts.example.org"])?.text ?? "",
    /every issuer/u
  );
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

test("an ID token names an account only at the site it is from, in either spelling", () => {
  const { identity: here } = atSite(
    {
      ...service,
      auth: { ...service.auth, issuer: "https://accounts.{site}" },
      identity: {
        ...identity,
        issuer: ["accounts.{site}", "https://accounts.{site}"],
      },
      site: { example: "example.com", kind: "host", name: "Your region" },
    },
    "example.com"
  );
  const tokens = {
    accessToken: Redacted.make("access"),
    expiresIn: Option.none(),
    refreshToken: Option.none(),
    scopes: Option.none(),
  };
  const named = (iss: string) =>
    tokenIdentity(here, jwt({ iss }), clientId, 0, tokens)?.id;
  assert.equal(named("accounts.example.com"), "user-42");
  assert.equal(named("https://accounts.example.com"), "user-42");
  assert.equal(named("accounts.example.org"), undefined);
  assert.equal(named("https://accounts.example.org"), undefined);
});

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
