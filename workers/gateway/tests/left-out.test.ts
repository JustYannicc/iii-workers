import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";

import type { Route } from "pool-routing";
import { onTestFinished, test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { leftOut, rememberLeftOut } from "../src/proxy/left-out.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
  { account: "three", provider: "codex" },
  { account: "four", provider: "codex" },
];
const route = (
  account: string,
  provider: string,
  serves: boolean,
  remaining = 5
): Route => ({
  account,
  provider,
  aliases: [],
  billing: "quota",
  connected: true,
  healthy: serves,
  maxStreams: 1,
  model: "test",
  observedAt: serves ? 1 : 0,
  restriction: null,
  windows: serves
    ? [
        {
          bucket: `${account}-secondary`,
          cadence: "fixed",
          kind: "quota",
          limit: 100,
          observedAt: 1,
          periodMs: 1000,
          remaining,
          resetAt: 1001,
          shared: false,
          unit: "requests",
        },
      ]
    : [],
});

test("accounts left out are passed on by position, with the ones that are read", () => {
  const routes = [
    route("one", "codex", false),
    route("two-b", "claude", false),
    route("three", "codex", true),
    route("four", "codex", true, 0),
  ];
  rememberLeftOut(
    routes,
    "v1;one=credits_available;two-b=extra_usage_enabled",
    slots
  );
  const found = leftOut(routes);
  assert.match(found?.order ?? "", /^[a-f0-9]{16}$/u);
  const moved = [...routes];
  rememberLeftOut(moved, "v1", slots.toReversed());
  assert.notEqual(leftOut(moved)?.order, found?.order);
  assert.deepEqual(found, {
    order: found?.order,
    withoutWeek: [],
    accounts: [
      { position: 1, provider: "codex", reason: "credits_available" },
      { position: 2, provider: "claude", reason: "extra_usage_enabled" },
    ],
    read: [
      { left: true, position: 3, provider: "codex" },
      { left: false, position: 4, provider: "codex" },
    ],
  });
  assert.ok(!JSON.stringify(found).includes("two-b"));
});

test.each([
  ["its own", false, true],
  ["a shared", true, false],
])(
  "another family's empty week leaves something of %s subscription: %s",
  (_whose, shared, left) => {
    const week = (name: string, remaining: number) => ({
      bucket: `sub-${name}`,
      cadence: "fixed" as const,
      kind: "quota" as const,
      limit: 10_000,
      observedAt: 1,
      periodMs: 604_800_000,
      remaining,
      resetAt: 2,
      shared,
      unit: "basis_points" as const,
    });
    const routes = [
      {
        ...route("two-b", "claude", true),
        model: "claude-sonnet-5-6",
        windows: [week("seven_day", 5000), week("seven_day_opus", 0)],
      },
    ];
    rememberLeftOut(routes, "v1", slots);
    assert.deepEqual(leftOut(routes)?.read, [
      { left, position: 2, provider: "claude" },
    ]);
  }
);

test.each([
  null,
  "",
  "v2",
  "v1;",
  "v1;five=credits_available",
  "v1;one=private words",
  "v1;one=credits_unclear",
  "v1;one",
  "v1;one=credits_available;one=credits_available",
])("a list not entirely understood says nothing: %s", (raw) => {
  const routes = [route("one", "codex", true)];
  rememberLeftOut(routes, raw, slots);
  assert.equal(leftOut(routes), undefined);
});

test("the list and the account's own status come with the proxy's answer", async () => {
  const dir = mkdtempSync("/tmp/left-out-");
  const socket = `${dir}/in`;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/snapshot") {
      response.end(
        JSON.stringify({
          inventory: [route("one", "codex", false)],
          capabilities: [
            {
              account: "one",
              provider: "codex",
              method: "loopback",
              status: "paid_usage",
              observedAt: 5,
            },
          ],
        })
      );
      return;
    }
    // As the proxy spells it.
    response.setHeader("X-Pool-Left-Out", "v1;one=credits_available");
    response.end("[]");
  });
  onTestFinished(() => {
    server.close();
    rmSync(dir, { force: true, recursive: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const key = randomBytes(32).toString("hex");
  const client = proxyClient(socket, key, slots.slice(0, 1));
  const { order: _order, ...seen } = leftOut(await client.inventory()) ?? {};
  assert.deepEqual(seen, {
    accounts: [{ position: 1, provider: "codex", reason: "credits_available" }],
    read: [],
    withoutWeek: [],
  });
  const { capabilities } = await client.snapshot(
    AbortSignal.timeout(5000),
    10_000
  );
  assert.equal(capabilities[0]?.status, "paid_usage");
});
