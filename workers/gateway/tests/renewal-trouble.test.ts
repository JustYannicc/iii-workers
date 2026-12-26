import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";

import { onTestFinished, test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { readTroubles, renewalTroubles } from "../src/proxy/renewal-trouble.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
];

test("accounts that cannot renew are passed on by position, never by name", () => {
  assert.deepEqual(readTroubles("v1", slots), []);
  const found = readTroubles(
    "v1;two-b=provider_busy,1700000000000;one=route_closed,5",
    slots
  );
  assert.deepEqual(found, [
    {
      position: 2,
      provider: "claude",
      reason: "provider_busy",
      until: 1_700_000_000_000,
    },
    { position: 1, provider: "codex", reason: "route_closed", until: 5 },
  ]);
  assert.ok(!JSON.stringify(found).includes("two-b"));
});

test.each([
  null,
  "",
  "v2",
  "v1;",
  "v1;three=provider_busy,1",
  "v1;one=private words,1",
  "v1;one=other_reason,1",
  "v1;one=provider_busy",
  "v1;one=provider_busy,1;one=route_closed,2",
  "v1;one=provider_busy,1;two-b=route_closed,2;one=route_closed,2",
])("a header not entirely understood says nothing: %s", (raw) => {
  assert.equal(readTroubles(raw, slots), undefined);
});

test("the list reaches the writer with the proxy's own answer", async () => {
  const dir = mkdtempSync("/tmp/renewals-");
  const socket = `${dir}/in`;
  const server = createServer((_request, response) => {
    // As the proxy spells it.
    response.setHeader("X-Pool-Renewals", "v1;two-b=lost,7;one=secret_store,5");
    response.end("[]");
  });
  onTestFinished(() => {
    server.close();
    rmSync(dir, { force: true, recursive: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const client = proxyClient(socket, randomBytes(32).toString("hex"), slots);
  assert.deepEqual(renewalTroubles(await client.inventory()), [
    { position: 2, provider: "claude", reason: "lost", until: 7 },
    { position: 1, provider: "codex", reason: "secret_store", until: 5 },
  ]);
});
