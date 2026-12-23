import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { accountsOf, services, signedInAt } from "../src/accounts.ts";
import { checkAccount } from "../src/check.ts";
import { callbackPage } from "../src/contracts.ts";
import { importNeedsSignIn } from "../src/importer.ts";
import { bindClientSecret } from "../src/key-bindings-store.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { TokenFetch } from "../src/oauth.ts";
import { callbackPageLive } from "../src/routes.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { landed } from "./attempt-checks.ts";
import { makeWorld, SCOPES } from "./harness.ts";
import { service } from "./withings-provider.ts";

const body = {
  access_token: "made-up-access",
  csrf_token: "private-csrf",
  expires_in: 1,
  refresh_token: "first-refresh",
  scope: "user.info,user.metrics,user.activity",
  token_type: "Bearer",
  userid: 342,
};
const next = { ...body, refresh_token: "second-refresh" };
const answer = (value: Readonly<Record<string, string | number | undefined>>) =>
  Response.json({ body: value, status: 0 });

const run = async (
  responses: Response[],
  problem?: "state" | "secret" | "binding"
) => {
  const events: unknown[] = [];
  const world = makeWorld({
    caller: { worker: "http" },
    onEvent: (event) => {
      events.push(event);
    },
    onLog: (_level, message) => {
      events.push(message);
    },
  });
  const secret = "synthetic-client-secret";
  world.secrets.set("APP_SECRET", secret);
  const posted: URLSearchParams[] = [];
  const send = async (url: string, options: RequestInit) => {
    assert.equal(url, service.auth.token_endpoint);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    posted.push(new URLSearchParams(await new Request(url, options).text()));
    const response = responses.shift();
    assert.ok(response);
    return response;
  };
  const live = serve(callbackPageLive).pipe(Layer.provideMerge(world.layer));
  const result = await Effect.runPromise(
    Effect.gen(function* exercise() {
      yield* services.set(service.id, service);
      const place = signedInAt(service);
      assert.ok(place !== undefined);
      yield* bindClientSecret(
        "APP_SECRET",
        service.id,
        problem === "binding" ? "elsewhere" : place
      );
      const app = { client_id: "my-app", signs_in_at: place };
      yield* operatorClients.set(
        service.id,
        problem === "secret"
          ? app
          : { ...app, client_secret: "secret://APP_SECRET" }
      );
      const started = yield* (yield* SignIns)
        .begin(service, "work")
        .pipe(Effect.result);
      if (started._tag === "Failure") {
        assert.equal(problem, "secret");
        return { accounts: yield* accountsOf(), checks: [], status: 400 };
      }
      const url = new URL(started.success);
      assert.equal(
        url.origin + url.pathname,
        service.auth.authorization_endpoint
      );
      assert.equal(url.searchParams.get("scope"), body.scope);
      assert.equal(url.searchParams.get("client_id"), "my-app");
      assert.equal(url.searchParams.has("client_secret"), false);
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      const state = url.searchParams.get("state");
      assert.ok(state !== null && state !== "");
      const page = yield* call(callbackPage, {
        headers: {},
        query_params: {
          code: "example-code",
          state: problem === "state" ? "wrong" : state,
        },
      }).pipe(Effect.flatMap(landed));
      const checks = [];
      const count = responses.length;
      for (let i = 0; i < count && page.status_code === 200; i += 1) {
        const [record] = yield* accountsOf();
        assert.ok(record);
        checks.push(yield* checkAccount(service, record));
      }
      if (posted.length > 0) {
        assert.equal(
          posted[0]?.get("redirect_uri"),
          url.searchParams.get("redirect_uri")
        );
      }
      return {
        accounts: yield* accountsOf(),
        checks,
        status: page.status_code,
        page,
      };
    }).pipe(Effect.provide(live), Effect.provideService(TokenFetch, send))
  );
  for (const form of posted) {
    assert.equal(form.get("action"), "requesttoken");
    assert.equal(form.get("client_id"), "my-app");
    assert.equal(form.get("client_secret"), secret);
  }
  const visible = JSON.stringify([
    ...SCOPES.flatMap(world.records),
    ...world.events,
    ...events,
    result,
  ]);
  for (const value of [
    secret,
    body.access_token,
    body.refresh_token,
    next.refresh_token,
    body.csrf_token,
    "private-error",
  ]) {
    assert.ok(!visible.includes(value));
  }
  return { ...result, posted, writes: world.writes };
};

test("the callback binds the Withings user, then rotates the grant on each renewal", async () => {
  const result = await run([
    answer(body),
    answer(next),
    answer({ ...body, refresh_token: "third-refresh" }),
  ]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.checks, ["connected", "connected"]);
  assert.deepEqual(result.accounts[0]?.identity, { id: "342", name: "342" });
  assert.equal(result.accounts[0]?.account, "work");
  assert.deepEqual(
    result.posted.map((form) => [
      form.get("grant_type"),
      form.get("code"),
      form.get("refresh_token"),
    ]),
    [
      ["authorization_code", "example-code", null],
      ["refresh_token", null, "first-refresh"],
      ["refresh_token", null, "second-refresh"],
    ]
  );
});

test("a quoted user ID binds the same profile as its numeric form on renewal", async () => {
  const result = await run([
    answer({ ...body, userid: "342" }),
    answer(next),
    answer({ ...body, userid: "342", refresh_token: "third-refresh" }),
  ]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.checks, ["connected", "connected"]);
  assert.equal(result.accounts[0]?.identity.id, "342");
});

test("the Withings profile pins the endpoints and refuses an import", () => {
  assert.equal(whyNot(service), undefined);
  assert.ok(importNeedsSignIn(service));
  for (const changed of [
    { checks_pkce: true },
    { token_endpoint: "https://other.example.com/token" },
    { rotating_refresh_tokens: false },
    { token_path: "other" },
  ]) {
    assert.ok(whyNot({ ...service, auth: { ...service.auth, ...changed } }));
  }
});

for (const problem of ["state", "secret", "binding"] as const) {
  test(`no exchange with invalid ${problem}`, async () => {
    const result = await run([], problem);
    assert.equal(result.posted.length, 0);
    assert.deepEqual(result.accounts, []);
  });
}

test("a renewal cannot switch the Withings user", async () => {
  const result = await run([answer(body), answer({ ...next, userid: 592 })]);
  assert.deepEqual(result.checks, ["needs_sign_in"]);
  assert.equal(result.accounts[0]?.identity.id, "342");
});

test("only a complete, successful, nested Withings grant establishes an account", async () => {
  const redirected = answer(body);
  Object.defineProperty(redirected, "redirected", { value: true });
  const responses = [
    redirected,
    Response.json({ ...body, status: 0 }),
    Response.json({ body }),
    Response.json({ body, status: 100, error: "private-error" }),
    Response.json({ body, status: 601, error: "private-error" }),
    answer({ ...body, userid: undefined }),
    answer({ ...body, userid: 1.5 }),
    answer({ ...body, userid: 0 }),
    ...["0", "-1", "01", "1.5", "1e3", " 342", "342 ", "9007199254740992"].map(
      (userid) => answer({ ...body, userid })
    ),
    answer({ ...body, userid: 12_345_678, access_token: "private-12345678" }),
    answer({ ...body, refresh_token: undefined }),
    answer({ ...body, scope: "user.info" }),
    answer({ ...body, scope: undefined }),
  ];
  const results = await Promise.all(
    responses.map(async (response) => await run([response]))
  );
  for (const result of results) {
    assert.equal(result.status, 400);
    assert.deepEqual(result.accounts, []);
    assert.equal(result.writes, 0);
  }
});

test("authentication failures end a grant, while rate limits leave it recoverable", async () => {
  const limited = await run([
    answer(body),
    Response.json({ status: 601, error: "private-error" }),
  ]);
  // The token before has a while left, and goes on working.
  assert.deepEqual(limited.checks, ["connected"]);
  const rejected = await run([
    answer(body),
    Response.json({ status: 100, error: "private-error" }),
  ]);
  assert.deepEqual(rejected.checks, ["needs_sign_in"]);
});

test("renewal requires the same identity, full scope and a replacement refresh token", async () => {
  const results = await Promise.all(
    [
      body,
      { ...next, userid: undefined },
      { ...next, scope: "user.metrics" },
      { ...next, refresh_token: undefined },
    ].map(async (grant) => await run([answer(body), answer(grant)]))
  );
  for (const result of results) {
    assert.deepEqual(result.checks, ["needs_sign_in"]);
    assert.equal(result.accounts[0]?.identity.id, "342");
  }
});
