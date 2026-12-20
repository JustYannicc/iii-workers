import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { isOAuth } from "connect/contracts";
import { Effect, Layer, Option, Predicate } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { signsInAt } from "../../connect/src/accounts.ts";
import { grantOf } from "../../connect/src/grant.ts";
import { bindClientSecret } from "../../connect/src/key-bindings-store.ts";
import { OAuth, oauthLive, operatorClients } from "../../connect/src/oauth.ts";
import { atSite } from "../../connect/src/sites.ts";
import { engineTokenStore } from "../../connect/src/token-store.ts";
import { service } from "../src/service.ts";

// https://www.zoho.com/people/api/oauth-steps.html
// https://www.zoho.com/accounts/protocol/oauth/web-apps/access-token-expiry.html
const access = {
  api_domain: "https://www.zohoapis.com",
  expires_in: 3600,
  token_type: "Bearer",
};

test("Zoho's refresh answer keeps the original grant in Connect", async ({
  onTestFinished,
}) => {
  const requests: URLSearchParams[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/oauth/v2/token") {
      response.writeHead(404).end();
      return;
    }
    let form = "";
    request.setEncoding("utf-8");
    request.on("data", (part: string) => {
      form += part;
    });
    request.on("end", () => {
      const body = new URLSearchParams(form);
      requests.push(body);
      const answer =
        body.get("grant_type") === "authorization_code"
          ? { ...access, access_token: "initial", refresh_token: "reusable" }
          : { ...access, access_token: "renewed" };
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(answer));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    await server[Symbol.asyncDispose]();
  });
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const issuer = `http://127.0.0.1:${address.port}`;
  const product = atSite(service.service, "zoho.com");
  assert.ok(isOAuth(product));
  const auth = {
    ...product.auth,
    issuer,
    token_endpoint: `${issuer}/oauth/v2/token`,
  };
  const people = { ...product, auth };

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
  const clientId = "example-client";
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
      const first = yield* oauth.exchange({
        ...input,
        clientId,
        params: new URLSearchParams({
          "accounts-server": "https://accounts.zoho.com",
          code: "example-code",
          location: "us",
          state: input.state,
        }),
      });
      const renewed = yield* oauth.refresh({
        clientId,
        refreshToken: Option.getOrThrow(first.refreshToken),
        service: people,
      });
      return { first, renewed };
    }).pipe(Effect.provide(layer))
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
  assert.equal(requests[1]?.get("refresh_token"), "reusable");
  assert.ok(Option.isNone(renewed.refreshToken));
  const initial = grantOf(first, clientId, 0, auth.scopes);
  assert.equal(initial.expires_at, 3_600_000);
  const next = grantOf(renewed, clientId, 3_600_000, auth.scopes, {
    refreshToken: initial.refresh_token,
    rotates: auth.rotating_refresh_tokens === true,
  });
  assert.equal(next.access_token, "renewed");
  assert.equal(next.refresh_token, "reusable");
  assert.equal(next.expires_at, 7_200_000);
});
