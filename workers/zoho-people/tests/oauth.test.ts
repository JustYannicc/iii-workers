import assert from "node:assert/strict";

import { isOAuth } from "connect/contracts";
import type { OAuthService } from "connect/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import {
  findAccount,
  services,
  signsInAt,
} from "../../connect/src/accounts.ts";
import { checkAccount } from "../../connect/src/check.ts";
import { requestLive } from "../../connect/src/functions.ts";
import { grantOf } from "../../connect/src/grant.ts";
import { tokenIdentity } from "../../connect/src/id-token.ts";
import { bindClientSecret } from "../../connect/src/key-bindings-store.ts";
import { operatorClients } from "../../connect/src/oauth-clients.ts";
import { OAuth, oauthLive, TokenFetch } from "../../connect/src/oauth.ts";
import { SignIns } from "../../connect/src/sign-in.ts";
import { atSite } from "../../connect/src/sites.ts";
import { engineTokenStore } from "../../connect/src/token-store.ts";
import { makeWorld } from "../../connect/tests/harness.ts";
import { accounts } from "../live/oauth.ts";
import type { Issuer } from "../live/oauth.ts";
import { service } from "../src/service.ts";

// https://www.zoho.com/people/api/oauth-steps.html
// https://www.zoho.com/accounts/protocol/oauth/web-apps/access-token-expiry.html
// https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html
test("Zoho identifies the account by subject and renews without repeating the ID token", async () => {
  const clientId = "example-client";
  const person = {
    email: "person@example.com",
    first: "Zoë",
    last: "Person",
    subject: "123456789.987654321",
  };
  const provider = accounts({
    client: { id: clientId, secret: "example" },
    domain: "zoho.com",
    location: "us",
    person,
  });
  const requests: URLSearchParams[] = [];
  const tokens: string[] = [];
  const people = atSite(service.service, "zoho.com");
  assert.ok(isOAuth(people));
  const { auth } = people;
  const name = "ZOHO_CLIENT_SECRET";
  const engine = testLayer({
    intercept: ({ functionId }, proceed) =>
      functionId === "secrets::resolve"
        ? Effect.succeed({ name, value: "example" })
        : proceed,
  });
  const layer = oauthLive.pipe(
    Layer.provide(engineTokenStore),
    Layer.provideMerge(engine)
  );
  const result = await Effect.runPromise(
    Effect.gen(function* exchangeAndRefresh() {
      const binding = signsInAt(auth);
      yield* bindClientSecret(name, "zoho", binding);
      yield* operatorClients.set("zoho", {
        client_id: clientId,
        client_secret: `secret://${name}`,
        signs_in_at: binding,
      });
      const oauth = yield* OAuth;
      const input = {
        redirectUri: "https://example.com/connect/callback",
        service: people,
        state: "example-state",
        verifier: "a".repeat(43),
      };
      const { url } = yield* oauth.authorize({
        ...input,
        appName: "Example",
        scopes: auth.scopes,
      });
      const { searchParams } = new URL(url);
      assert.equal(searchParams.get("access_type"), "offline");
      assert.equal(searchParams.get("prompt"), "consent");
      assert.equal(searchParams.get("scope"), auth.scopes.join(","));
      // https://www.zoho.com/accounts/protocol/oauth/web-apps/authorization.html
      const location = provider.route("GET", new URL(url), "")?.headers
        ?.location;
      assert.ok(location !== undefined);
      const first = yield* oauth.exchange({
        ...input,
        clientId,
        params: new URL(location).searchParams,
      });
      const renewed = yield* oauth.refresh({
        clientId,
        refreshToken: Option.getOrThrow(first.refreshToken),
        service: people,
      });
      return { first, renewed };
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(TokenFetch, async (url, options) => {
        assert.equal(url, "https://accounts.zoho.com/oauth/v2/token");
        const body = await new Request(url, options).text();
        requests.push(new URLSearchParams(body));
        const answer = provider.route(options.method, new URL(url), body);
        assert.ok(answer);
        if (
          Schema.is(Schema.Struct({ id_token: Schema.String }))(answer.body)
        ) {
          tokens.push(answer.body.id_token);
        }
        return Response.json(answer.body, { status: answer.status });
      })
    )
  );
  const { first, renewed } = result;
  assert.deepEqual(
    requests.map((body) => body.get("grant_type")),
    ["authorization_code", "refresh_token"]
  );
  for (const request of requests) {
    assert.equal(request.get("client_id"), clientId);
    assert.equal(request.get("client_secret"), "example");
  }
  // Padded standard Base64, including a slash in the payload and both symbols in the signature.
  assert.equal(tokens.length, 1);
  assert.match(tokens[0] ?? "", /^[^.]+=\.[^.]*\/[^.]*=\.\+\/8=$/u);
  assert.deepEqual(first.identity, { id: person.subject, name: person.email });
  const europe = atSite(service.service, "zoho.eu");
  assert.ok(europe.identity);
  assert.equal(
    tokenIdentity(europe.identity, tokens[0] ?? "", clientId, 0, first),
    undefined
  );
  assert.equal(renewed.identity, undefined);
  assert.ok(Option.isNone(renewed.refreshToken));
  const initial = grantOf(first, clientId, 0, auth.scopes);
  assert.ok(initial.refresh_token !== undefined);
  assert.equal(requests[1]?.get("refresh_token"), initial.refresh_token);
  assert.equal(initial.expires_at, 3_600_000);
  const next = grantOf(renewed, clientId, 3_600_000, auth.scopes, {
    refreshToken: initial.refresh_token,
    rotates: auth.rotating_refresh_tokens === true,
  });
  assert.notEqual(next.access_token, initial.access_token);
  assert.equal(next.refresh_token, initial.refresh_token);
  assert.equal(next.expires_at, 7_200_000);
});

// One no can pass: connect asks once more before it counts (its check-rule.test.ts).
const NOT_ALLOWED = ["unreachable", "connected", "check.first-no"] as const;
const NOT_NOW = ["unreachable", "connected", "check.answered"] as const;
const UNEXPECTED = ["unreachable", "connected", "check.unexpected"] as const;
const SIGNED_OUT = ["needs_sign_in", "needs_sign_in", undefined] as const;

const person = {
  email: "person@example.com",
  first: "Zoë",
  last: "Person",
  subject: "123456789.987654321",
};
const client = { id: "example-client", secret: "example" };

/** Zoho's accounts server in Europe, whose answers list only the product's scopes. */
const euProvider = (issuer: Issuer = "host") =>
  accounts({
    client,
    domain: "zoho.eu",
    issuer,
    location: "eu",
    person,
    quiet: true,
  });

const tokensFrom =
  (provider: ReturnType<typeof accounts>) =>
  async (url: string, options: RequestInit) => {
    const form = new URLSearchParams(await new Request(url, options).text());
    form.set("client_secret", client.secret);
    const answer = provider.route(
      options.method ?? "GET",
      new URL(url),
      form.toString()
    );
    assert.ok(answer);
    return Response.json(answer.body, { status: answer.status });
  };

/** One whole sign-in at zoho.eu, with an app given for it. */
const signInAt = (
  people: OAuthService,
  provider: ReturnType<typeof accounts>
) =>
  Effect.gen(function* signIn() {
    yield* services.set(people.id, people);
    yield* operatorClients.set("zoho", {
      client_id: client.id,
      signs_in_at: signsInAt(atSite(people, "zoho.eu").auth),
    });
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(people, "main", undefined, "zoho.eu");
    const back = provider.route("GET", new URL(url), "")?.headers?.location;
    assert.ok(back !== undefined);
    const { searchParams } = new URL(back);
    return yield* signIns.finish(Object.fromEntries(searchParams));
  });

// The guide shows the bare host; https://accounts.zoho.eu/.well-known/openid-configuration
// announces the address. No answer seen so far says whether openid and email are listed.
for (const issuer of ["host", "address"] as const) {
  test(`one sign-in turns Zoho People on when its token names the issuer by ${issuer} and the answer lists only product scopes`, async () => {
    const world = makeWorld({ caller: { worker: "http" } });
    const provider = euProvider(issuer);
    const { service: people } = service;
    assert.ok(isOAuth(people));
    const { record, withheld } = await Effect.runPromise(
      signInAt(people, provider).pipe(
        Effect.provide(world.layer),
        Effect.provideService(TokenFetch, tokensFrom(provider))
      )
    );
    assert.deepEqual(withheld, []);
    assert.deepEqual(record.identity, {
      id: person.subject,
      name: person.email,
    });
    assert.deepEqual(record.on, { "zoho-people": "https://people.zoho.eu" });
    assert.equal(record.site, "zoho.eu");
  });
}

// The two answers seen from people.zoho.eu: the documented one, and the one a token it does not
// know gets. What it answers a valid token without the right for this read is not documented, so
// every form a refusal of Zoho's takes elsewhere is tried: none may sign the person out.
// https://www.zoho.com/people/api/default-custom-views.html
const views = (status: number, code?: number) => ({
  response: {
    message:
      code === undefined ? "Data fetched successfully" : "Error occurred",
    uri: "/api/views",
    ...(code === undefined ? { result: [] } : { errors: { code } }),
    status,
  },
});

for (const [name, http, body, known, expected] of [
  ["its own success", 200, views(0), true, ["connected", "connected"]],
  ["a refusal inside a 200", 200, views(1, 7037), true, UNEXPECTED],
  ["a 200 without a status", 200, { response: {} }, true, UNEXPECTED],
  ["a 200 of another form", 200, [], true, UNEXPECTED],
  ["403", 403, views(1, 7037), true, NOT_ALLOWED],
  ["401 to a token Zoho still knows", 401, views(1, 7038), true, NOT_ALLOWED],
  ["its limit", 429, {}, true, NOT_NOW],
  ["401 to a token Zoho has ended", 401, views(1, 7213), false, SIGNED_OUT],
] as const) {
  test(`the check of a signed-in account takes ${name} for what it is`, async () => {
    const seen: string[] = [];
    const world = makeWorld({ caller: { worker: "http" } });
    const provider = euProvider();
    const { service: people } = service;
    assert.ok(isOAuth(people));
    const found = await Effect.runPromise(
      Effect.gen(function* checked() {
        yield* signInAt(people, provider);
        const record = yield* findAccount("zoho", "main");
        const outcome = yield* checkAccount(atSite(people, "zoho.eu"), record);
        const after = yield* findAccount("zoho", "main");
        return { after, outcome };
      }).pipe(
        Effect.provide(world.layer),
        Effect.provideService(TokenFetch, tokensFrom(provider)),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const sent = new Request(input, init);
          await sent.text();
          seen.push(`${sent.method} ${sent.url}`);
          return sent.url === "https://accounts.zoho.eu/oauth/v2/userinfo"
            ? Response.json({}, { status: known ? 200 : 401 })
            : Response.json(body, { status: http });
        })
      )
    );
    assert.equal(seen[0], "GET https://people.zoho.eu/people/api/views");
    assert.deepEqual([found.outcome, found.after.status], expected.slice(0, 2));
    assert.equal(found.after.last_error?.id, expected[2]);
    assert.equal(
      found.after.proved_at !== undefined,
      expected[0] === "connected"
    );
  });
}

/** What an account is found to be, once the form views were refused twice, after one more request. */
const afterRequest = async (body: Schema.Json) => {
  const world = makeWorld({ caller: { worker: service.service.id } });
  const provider = euProvider();
  const { service: people } = service;
  assert.ok(isOAuth(people));
  return await Effect.runPromise(
    Effect.gen(function* used() {
      yield* signInAt(people, provider);
      const here = atSite(people, "zoho.eu");
      yield* checkAccount(here, yield* findAccount("zoho", "main"));
      yield* TestClock.adjust("5 minutes");
      yield* checkAccount(here, yield* findAccount("zoho", "main"));
      const before = yield* findAccount("zoho", "main");
      yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/people/api/thing",
        service: people.id,
      });
      const after = yield* findAccount("zoho", "main");
      return [before.last_error?.id, after.last_error?.id];
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(TokenFetch, tokensFrom(provider)),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        await Promise.resolve();
        const { url } = new Request(input, init);
        const answer = url.endsWith("/people/api/views")
          ? Response.json(views(1, 7037), { status: 403 })
          : Response.json(body);
        Object.defineProperty(answer, "url", { value: url });
        return answer;
      }),
      Effect.provide(TestClock.layer())
    )
  );
};

// An account used only for attendance or leave: its form views are refused, and what it is used for
// works. Each form of answer the worker reads, as Zoho documents it, takes the refusal back.
test.each<[string, Schema.Json]>([
  [
    "a day's attendance",
    { entries: [], firstIn: "-", status: "Absent", totalHrs: "00:00" },
  ],
  [
    "the attendance report",
    { "2026-03-06": { FirstIn: "-", Status: "Weekend", TotalHours: "00:00" } },
  ],
  ["the leave report", { employeeName: "Ada Lovelace", leavetypes: [] }],
  ["a regularization", { message: "Success", result: {}, status: 0 }],
  ["its newer API", { data: [], message: "Fetched.", status: "success" }],
  ["its older API", { response: { result: [], status: 0 } }],
])("%s that works shows that the account does", async (_name, body) => {
  assert.deepEqual(await afterRequest(body), ["check.refused", undefined]);
});

test.each<[string, Schema.Json]>([
  ["its older API", views(1, 7037)],
  ["the work from home API", { code: 8054, message: "No.", status: 1 }],
  ["its newer API", { errors: { code: 7038 }, status: "failure" }],
  ["the leave report", { error: { code: 7019, message: "Mandatory." } }],
  ["a page in between", {}],
])("a failure of %s inside a 200 shows nothing", async (_name, body) => {
  const refused = "check.refused";
  assert.deepEqual(await afterRequest(body), [refused, refused]);
});
