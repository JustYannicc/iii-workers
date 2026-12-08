// Zendesk's own credentials, listed and removed without ever coming back, and the capabilities
// whose route is not built: each refuses with NotOffered, naming its route, and sends nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  changePassword,
  createApiToken,
  createOAuthClient,
  deleteApiToken,
  deleteOAuthClient,
  getBilling,
  getReport,
  listApiTokens,
  listConversations,
  listOAuthClients,
  listOAuthTokens,
  NotOffered,
  placeCall,
  readApp,
  renewOAuthClientSecret,
  updateApiToken,
  updateOAuthClient,
  replyToConversation,
  revokeOAuthToken,
  setUpTwoFactor,
  storeWebhookSecret,
  ticketViewers,
} from "../src/contracts.ts";
import { ok, success, zendesk } from "./harness.ts";

await test("API tokens, OAuth clients and their sign-ins are listed without a token or secret", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/api_tokens.json": ok({
      api_tokens: [
        {
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          description: "Reporting",
          id: 4,
          visible_token: "…a1b2",
        },
      ],
    }),
    "GET /api/v2/oauth/clients.json": ok({
      clients: [
        {
          created_at: "2026-01-01T00:00:00Z",
          id: 9,
          identifier: "agents",
          name: "Agents",
          redirect_uri: ["https://engine.example.com/connect/callback"],
          secret: "shh",
        },
      ],
    }),
    "GET /api/v2/oauth/tokens.json": ok({
      tokens: [
        {
          client_id: 9,
          created_at: "2026-01-01T00:00:00Z",
          id: 12,
          refresh_token: "never-shown",
          scopes: ["read", "write"],
          token: "0123456789",
          used_at: null,
          user_id: 42,
        },
      ],
    }),
  });
  const tokens = success(await run(call(listApiTokens, {})));
  assert.deepEqual(tokens.tokens, [
    {
      active: true,
      created_at: "2026-01-01T00:00:00Z",
      description: "Reporting",
      id: 4,
    },
  ]);
  const clients = success(await run(call(listOAuthClients, {})));
  assert.deepEqual(Object.keys(clients.clients[0] ?? {}).toSorted(), [
    "created_at",
    "id",
    "identifier",
    "name",
    "redirect_uris",
  ]);
  const signIns = success(await run(call(listOAuthTokens, { all: true })));
  assert.deepEqual(signIns.tokens[0]?.scopes, ["read", "write"]);
  assert.equal(signIns.complete, true);
  assert.ok(!JSON.stringify(signIns).includes("never-shown"));
  assert.deepEqual(sent.at(-1)?.query, {
    all: "true",
    page: "1",
    per_page: "100",
  });
});

await test("an API token is turned off before it is removed; a client and a sign-in are removed at once", async () => {
  const { run, sent } = zendesk({
    "DELETE /api/v2/api_tokens/4.json": { body: null, status: 204 },
    "DELETE /api/v2/oauth/clients/9.json": { body: null, status: 204 },
    "PUT /api/v2/api_tokens/4.json": ok({
      api_token: { active: false, description: "Reporting", id: 4 },
    }),
    "DELETE /api/v2/oauth/tokens/12.json": { body: null, status: 204 },
  });
  assert.deepEqual(success(await run(call(deleteApiToken, { id: 4 }))), {
    removed: true,
  });
  assert.deepEqual(success(await run(call(revokeOAuthToken, { id: 12 }))), {
    removed: true,
  });
  assert.deepEqual(success(await run(call(deleteOAuthClient, { id: 9 }))), {
    removed: true,
  });
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    [
      "PUT /api/v2/api_tokens/4.json",
      "DELETE /api/v2/api_tokens/4.json",
      "DELETE /api/v2/oauth/tokens/12.json",
      "DELETE /api/v2/oauth/clients/9.json",
    ]
  );
  assert.deepEqual(sent[0]?.body, { api_token: { active: false } });
});

await test("every capability without a built route refuses with its route and sends nothing", async () => {
  const { run, sent } = zendesk({});
  const store = "ZENDESK_PROOF";
  const results = await Promise.all([
    run(call(getReport, { dashboard: "Support" })),
    run(call(getBilling, {})),
    run(call(listConversations, {})),
    run(call(replyToConversation, { id: "c1", text: "Hello" })),
    run(call(ticketViewers, { id: 7 })),
    run(call(readApp, { app: "Orders", ticket_id: 7 })),
    run(call(placeCall, { phone: "+15550100" })),
    run(call(setUpTwoFactor, {})),
    run(call(changePassword, { password: "secret://NEW_PASSWORD" })),
    run(call(createApiToken, { description: "x", store_as: store })),
    run(
      call(createOAuthClient, {
        identifier: "x",
        name: "x",
        redirect_uris: [],
        store_as: store,
      })
    ),
    run(call(storeWebhookSecret, { id: "w1", store_as: store })),
    run(call(renewOAuthClientSecret, { id: 9, store_as: store })),
  ]);
  const whys = results.map((result) => {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.notEqual(result.failure.route, "");
    return result.failure.why;
  });
  assert.deepEqual(
    new Set(whys),
    new Set(["not_in_api", "other_api", "not_possible", "needs_connect"])
  );
  assert.equal(sent.length, 0);
});

await test("a password is only ever named by reference", async () => {
  const { run } = zendesk({});
  const result = await run(call(changePassword, { password: "hunter2" }));
  assert.ok(
    result._tag === "Failure" && !(result.failure instanceof NotOffered)
  );
});

await test("editing an API token or an OAuth client sends only what changes, and no secret comes back", async () => {
  const { run, sent } = zendesk({
    "PUT /api/v2/api_tokens/4.json": ok({
      api_token: { active: false, description: "Reporting", id: 4 },
    }),
    "PUT /api/v2/oauth/clients/9.json": ok({
      client: {
        id: 9,
        identifier: "agents",
        name: "Agents",
        redirect_uri: ["https://engine.example.com/connect/callback"],
        secret: "shh",
      },
    }),
  });
  const token = success(
    await run(call(updateApiToken, { active: false, id: 4 }))
  );
  assert.deepEqual(token, { active: false, description: "Reporting", id: 4 });
  assert.deepEqual(sent[0]?.body, { api_token: { active: false } });
  const client = success(
    await run(
      call(updateOAuthClient, {
        id: 9,
        redirect_uris: ["https://engine.example.com/connect/callback"],
      })
    )
  );
  assert.ok(!JSON.stringify(client).includes("shh"));
  assert.deepEqual(sent[1]?.body, {
    client: { redirect_uri: ["https://engine.example.com/connect/callback"] },
  });
});
