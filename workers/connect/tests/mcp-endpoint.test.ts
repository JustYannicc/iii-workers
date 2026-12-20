import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  mcpClientsCreate,
  mcpClientsRevoke,
  mcpClientsShown,
} from "../src/contracts.ts";
import {
  mcpClientsCreateLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "../src/mcp-clients.ts";
import { operatorLayer } from "../src/operator.ts";
import { makeWorld } from "./harness.ts";

const page = (url: string | undefined, worker = "browser:console") => {
  const events: WideEvent[] = [];
  const world = makeWorld({
    caller: { worker },
    onEvent: (event) => {
      events.push(event);
    },
  });
  const live = serve(
    mcpClientsShownLive,
    mcpClientsCreateLive,
    mcpClientsRevokeLive
  ).pipe(
    Layer.provide(operatorLayer({ CONNECT_MCP_PUBLIC_URL: url })),
    Layer.provideMerge(world.layer)
  );
  return { events, live };
};

const readAndRevoke = async (url?: string) => {
  const { events, live } = page(url);
  const result = await Effect.runPromise(
    Effect.gen(function* usePage() {
      const { id } = yield* call(mcpClientsCreate, { label: "Laptop" });
      const shown = yield* call(mcpClientsShown, {});
      const { revoked } = yield* call(mcpClientsRevoke, { id });
      const after = yield* call(mcpClientsShown, {});
      return { after, revoked, shown };
    }).pipe(Effect.provide(live))
  );
  assert.equal(result.shown.clients[0]?.id, "laptop");
  assert.equal(result.revoked, true);
  assert.deepEqual(result.after.clients, []);
  assert.deepEqual(result.after.endpoint, result.shown.endpoint);
  return { endpoint: result.shown.endpoint, events };
};

test.each([undefined, "  "])(
  "unset or blank endpoint (%s) still allows revoke",
  async (value) => {
    const { endpoint, events } = await readAndRevoke(value);
    assert.deepEqual(endpoint, { state: "not_configured" });
    assert.doesNotMatch(JSON.stringify(events), /mcp_endpoint_invalid/u);
  }
);

const tailnetDoor = (network: string) => `https://door.${network}.ts.net/mcp`;

test.each(["https://door.example.org:9443/tools/mcp", tailnetDoor("example")])(
  "the page gets %s and bearer auth",
  async (url) => {
    const { endpoint, events } = await readAndRevoke(url);
    assert.deepEqual(endpoint, { auth: "bearer", state: "configured", url });
    assert.ok(!JSON.stringify(events).includes(url));
  }
);

test.each([
  ["not a URL", "invalid_url"],
  ["https:///door.example.org", "invalid_url"],
  ["http://door.example.org", "not_https"],
  ["https://user:private@example.org", "userinfo"],
  ["https://@door.example.org", "userinfo"],
  ["https://door.example.org/mcp?private", "query"],
  ["https://door.example.org/mcp?", "query"],
  ["https://door.example.org/#private", "fragment"],
  ["https://door.example.org/#", "fragment"],
  ["https://localhost/mcp", "host"],
  ["https://127.0.0.1/mcp", "host"],
  [tailnetDoor(""), "host"],
])("the wide event records only the reason for %s", async (url, reason) => {
  const { endpoint, events } = await readAndRevoke(url);
  assert.deepEqual(endpoint, { state: "not_configured" });
  const logged = JSON.stringify(events);
  const shown = events.filter((event) => event.action === mcpClientsShown.id);
  assert.equal(shown.length, 2);
  for (const event of shown) {
    assert.deepEqual(event.connect, { mcp_endpoint_invalid: reason });
  }
  assert.ok(!logged.includes(url));
  assert.doesNotMatch(logged, /private|door\.example\.org/u);
});

test.each(["harness", "mcp-apps", "mcp-server", "other"])(
  "the page's list refuses %s",
  async (worker) => {
    const { live } = page("https://door.example.org/mcp", worker);
    const exit = await Effect.runPromiseExit(
      call(mcpClientsShown, {}).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isFailure(exit));
    assert.match(String(exit.cause), /connect::mcp-clients::shown refused/u);
  }
);
