import assert from "node:assert/strict";

import { isOAuth } from "connect/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { services, signsInAt } from "../../connect/src/accounts.ts";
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

// The guide shows the bare host; https://accounts.zoho.eu/.well-known/openid-configuration
// announces the address. No answer seen so far says whether openid and email are listed.
for (const issuer of ["host", "address"] as const) {
  test(`one sign-in turns Zoho People on when its token names the issuer by ${issuer} and the answer lists only product scopes`, async () => {
    const world = makeWorld({ caller: { worker: "http" } });
    const client = { id: "example-client", secret: "example" };
    const provider = accounts({
      client,
      domain: "zoho.eu",
      issuer,
      location: "eu",
      person: {
        email: "person@example.com",
        first: "Zoë",
        last: "Person",
        subject: "123456789.987654321",
      },
      quiet: true,
    });
    const people = service.service;
    assert.ok(isOAuth(people));
    const { record, withheld } = await Effect.runPromise(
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
      }).pipe(
        Effect.provide(world.layer),
        Effect.provideService(TokenFetch, async (url, options) => {
          const form = new URLSearchParams(
            await new Request(url, options).text()
          );
          form.set("client_secret", client.secret);
          const answer = provider.route(
            options.method,
            new URL(url),
            form.toString()
          );
          assert.ok(answer);
          return Response.json(answer.body, { status: answer.status });
        })
      )
    );
    assert.deepEqual(withheld, []);
    assert.deepEqual(record.identity, {
      id: "123456789.987654321",
      name: "person@example.com",
    });
    assert.deepEqual(record.on, { "zoho-people": "https://people.zoho.eu" });
    assert.equal(record.site, "zoho.eu");
  });
}
