import assert from "node:assert/strict";

import { listClients } from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Schema, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { IIIWorker } from "iii-effect/client";
import { test } from "vitest";

import { setupOAuthClients } from "../src/contracts.ts";
import { served } from "./harness.ts";

const project_id = "tokyo-rain-123";
const connect = "https://example.com/one/connect/callback";
const mcp = "https://example.org/two/mcp-client/oauth/callback";
const inventory = "private-inventory-marker";
const injected = "https://example.net/injected";

type ClientRow = (typeof listClients.output.Type.clients)[number];

const suite = (
  id: string,
  redirect_uri: string,
  state: ClientRow["state"] = "needed"
): ClientRow => ({
  accounts_bound: [],
  default: state === "set",
  name: id,
  redirect_uri,
  secret_set: state === "set",
  services: [id],
  state,
  client_id: "example-client",
  suite: id,
});

const setup = async (
  google?: string | readonly ClientRow[] | null,
  callback_url?: string | null,
  state: ClientRow["state"] = "needed",
  client_ref?: string
) => {
  const events: WideEvent[] = [];
  const calls: string[] = [];
  const { run, sent } = withConnect(
    served,
    { body: {}, status: 200 },
    {
      intercept: ({ functionId }, proceed) => {
        calls.push(functionId);
        if (functionId === listClients.id && google !== undefined) {
          return Effect.succeed({
            clients: [
              suite("other", injected),
              ...(Predicate.isString(google)
                ? [suite("google", google, state)]
                : (google ?? [])),
            ],
          });
        }
        if (
          functionId === "mcp-client::servers::list" &&
          callback_url !== undefined
        ) {
          return Effect.succeed({
            callback_url,
            servers: [{ name: inventory, state: "ready" }],
            stdio_enabled: false,
          });
        }
        return proceed;
      },
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  const input = {
    project_id,
    services: ["drive.googleapis.com"],
    redirect_uri: injected,
    callback_url: injected,
    callbacks: { connect: injected, mcp_client: injected },
  };
  // Send the raw payload so a typed caller cannot strip injected fields first.
  const result = await run(
    Effect.gen(function* rawSetup() {
      return yield* (yield* IIIWorker).invoke({
        functionId: setupOAuthClients.id,
        payload: client_ref === undefined ? input : { ...input, client_ref },
        dispatch: undefined,
        metadata: undefined,
        namespace: undefined,
        timeout: undefined,
      });
    })
  );
  assert.equal(result._tag, "Success");
  assert.ok(Schema.is(setupOAuthClients.output)(result.success));
  assert.deepEqual(sent, []);
  assert.deepEqual(calls.toSorted(), [
    listClients.id,
    setupOAuthClients.id,
    "mcp-client::servers::list",
  ]);
  assert.ok(events.length > 0);
  const observed = JSON.stringify([events, result.success]);
  assert.ok(!observed.includes(inventory));
  assert.ok(!JSON.stringify(events).includes("example-client"));
  assert.ok(!JSON.stringify(events).includes(connect));
  assert.ok(!JSON.stringify(events).includes(mcp));
  assert.ok(!observed.includes(injected));
  return result.success;
};

test("only the two owners supply redirect URIs and setup never returns the server inventory", async () => {
  const result = await setup(connect, mcp);
  assert.equal(result.outcome, "unavailable_by_api");
  assert.match(result.why, /IAM workforce and IAP/u);
  assert.deepEqual(result.callbacks, {
    connect: { state: "available", redirect_uri: connect },
    mcp_client: { state: "available", redirect_uri: mcp },
  });
  assert.deepEqual(result.links, {
    audience:
      "https://console.cloud.google.com/auth/audience?project=tokyo-rain-123",
    branding:
      "https://console.cloud.google.com/auth/branding?project=tokyo-rain-123",
    clients:
      "https://console.cloud.google.com/auth/clients?project=tokyo-rain-123",
    api_credentials_page:
      "https://console.cloud.google.com/apis/credentials?project=tokyo-rain-123",
    create_client:
      "https://console.cloud.google.com/auth/clients/create?project=tokyo-rain-123",
    scopes:
      "https://console.cloud.google.com/auth/scopes?project=tokyo-rain-123",
    iam: "https://console.cloud.google.com/iam-admin/iam?project=tokyo-rain-123",
    library: [
      "cloudresourcemanager.googleapis.com",
      "serviceusage.googleapis.com",
      "drive.googleapis.com",
    ].map((service) => ({
      service,
      url: `https://console.cloud.google.com/apis/library/${service}?project=tokyo-rain-123`,
    })),
  });
  assert.match(result.steps.join(" "), /separate Web application/u);
  assert.match(result.steps.join(" "), /Authorized redirect URIs/u);
  assert.match(result.steps.join(" "), /minutes to hours/u);
  assert.match(result.steps.join(" "), /roles\/mcp\.toolUser/u);
  assert.deepEqual(result.connect_client, { state: "needed" });
  assert.ok(!JSON.stringify(result).includes("example-client"));
});

test("HTTP and loopback addresses are never offered as public callbacks", async () => {
  const result = await setup(
    "http://example.com/connect",
    "http://127.0.0.1/mcp-client/oauth/callback"
  );
  assert.deepEqual(result.callbacks.mcp_client, {
    state: "no_public_callback",
    reason:
      "mcp-client has no public callback (III_MCP_CLIENT_PUBLIC_URL unset)",
  });
  assert.equal(result.callbacks.connect.state, "no_public_callback");
  const local = await setup("https://localhost/connect", "https://[::1]/mcp");
  assert.equal(local.callbacks.connect.state, "no_public_callback");
  assert.equal(local.callbacks.mcp_client.state, "no_public_callback");
  const ipv4 = await setup(
    "https://127.0.0.1/connect",
    "http://example.com/mcp"
  );
  assert.equal(ipv4.callbacks.connect.state, "no_public_callback");
  assert.equal(ipv4.callbacks.mcp_client.state, "no_public_callback");
});

const refusedByGoogle = [
  "https://0.0.0.0/connect/callback",
  "https://callbacks.example.com/connect/callback#done",
  "https://callbacks.example.com/connect/callback\n",
];

for (const uri of refusedByGoogle) {
  test(`an address Google refuses is never offered: ${uri}`, async () => {
    const result = await setup(uri, uri);
    const { connect: own, mcp_client: theirs } = result.callbacks;
    assert.ok(own.state === "no_public_callback" && "reason" in own);
    assert.ok(theirs.state === "no_public_callback" && "reason" in theirs);
    // Not the loopback reason: the address is public-looking but not one Google takes.
    assert.match(own.reason, /not an address Google accepts/u);
    assert.match(theirs.reason, /not an address Google accepts/u);
    assert.ok(!JSON.stringify(result).includes(uri));
  });
}

test("either worker can be missing without hiding the other's callback", async () => {
  const one = await setup(connect);
  assert.deepEqual(one.callbacks.mcp_client, {
    state: "unknown",
    reason: "unknown here, see mcp-client",
  });
  assert.equal(one.callbacks.connect.state, "available");
  const two = await setup(undefined, mcp);
  assert.equal(two.callbacks.connect.state, "unknown");
  assert.equal(two.callbacks.mcp_client.state, "available");
});

test("a missing Google suite and an invalid MCP reply never fall back to caller input or another suite", async () => {
  const result = await setup(null, null);
  assert.equal(result.connect_client.state, "google_suite_missing");
  assert.equal(result.callbacks.connect.state, "unknown");
  assert.equal(result.callbacks.mcp_client.state, "unknown");
});

test("an active Connect client is selected from the Clients list by ID", async () => {
  const result = await setup(connect, mcp, "set");
  assert.deepEqual(result.connect_client, {
    state: "set",
    client_id: "example-client",
  });
  assert.match(
    result.steps.join(" "),
    /select the Web application matching connect_client.client_id/u
  );
  assert.ok(!JSON.stringify(result.links).includes("example-client"));
});

const target = "https://new.example.com/connect/callback";
const work = {
  ...suite("google", connect, "set"),
  client_ref: "work",
  next_redirect_uri: target,
};
const home = {
  ...work,
  default: false,
  client_ref: "home",
  client_id: "home-id",
};
const old = {
  ...work,
  state: "needed" as const,
  default: false,
  client_ref: "old",
  client_id: "old-id",
};

test("a choice matches the saved Google app, independent of order and default", async () => {
  const result = await setup([old, work, home], mcp, "set", "home");
  assert.deepEqual(result.connect_client, {
    state: "set",
    client_id: "home-id",
  });
  assert.deepEqual(result.callbacks.connect, {
    state: "available",
    redirect_uri: target,
  });
  assert.deepEqual(result.callbacks.connect_sign_in, {
    state: "available",
    redirect_uri: connect,
  });
  assert.match(result.steps.join(" "), /Wait until Connect switches/u);
});

test("multiple clients share registration guidance without guessing which app to edit", async () => {
  const result = await setup([home, work], mcp);
  assert.deepEqual(result.connect_client, { state: "set" });
  assert.match(result.steps.join(" "), /client_ref/u);
  assert.deepEqual(result.callbacks.connect, {
    state: "available",
    redirect_uri: target,
  });
  assert.doesNotMatch(JSON.stringify(result), /home-id|example-client/u);
});

test.each(["old", "missing"])(
  "the %s reference never falls back to a different app",
  async (ref) => {
    const result = await setup([work, old], mcp, "set", ref);
    assert.deepEqual(result.connect_client, { state: "unknown" });
    assert.equal(result.callbacks.connect.state, "unknown");
  }
);

test("a previous address does not hide the sole usable client", async () => {
  const result = await setup([old, home], mcp);
  assert.deepEqual(result.connect_client, {
    state: "set",
    client_id: "home-id",
  });
});

test("a rejected registration address does not suggest registering the current callback", async () => {
  const result = await setup(
    [{ ...work, next_redirect_uri: "https://localhost/connect/callback" }],
    mcp
  );
  assert.equal(result.callbacks.connect.state, "no_public_callback");
  assert.doesNotMatch(
    result.steps.join(" "),
    /add callbacks.connect.redirect_uri/iu
  );
});
