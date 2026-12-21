import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import { statusLive } from "../../watch/src/status.ts";
import { draftInventory } from "../src/team/draft-inventory.ts";
import { agrees, decodeInventory } from "../src/team/operator-inventory.ts";
import { expectedOperatorQuota } from "../src/team/quota-expectations.ts";
import { completeInventory } from "../src/team/quota-sampling.ts";
import { healthModel } from "../ui/src/team/health-words.ts";
import { meter } from "./routing-meter.ts";
import { route } from "./team-dispatch-fixture.ts";
import { configured, worldOf } from "./team-world.ts";

const slot = {
  provider: "codex",
  account: "one",
  service: false,
  inactive: false,
};
const models = [{ model: route.model, restricted: false }];
const account = { ...slot, models, bucket: "a", shared: false };
const [first] = route.windows;
assert.ok(first);
const measured = {
  ...route,
  ...slot,
  windows: ["a-primary", "a-secondary"].map((bucket) => ({
    ...first,
    bucket,
  })),
};
const active = { ...slot, status: "connected", method: "loopback" } as const;
const declaration = {
  schema: "pool-expected-inventory-v1",
  pool: "example",
  validFrom: 100,
  validUntil: 10_000,
};

for (const provider of ["google-ultra", "meta", "xai"]) {
  test(`${provider} has exactly one possible declaration and never supplies balances`, () => {
    const pin = { ...slot, provider, account: "two" };
    const entry = { ...pin, models, unsupported: true };
    const input = { ...declaration, accounts: [account, entry] };
    const value = decodeInventory(input);
    const current = {
      pool: declaration.pool,
      generation: 1,
      revision: 0,
      exclusions: [],
      slots: [slot, pin],
      now: 101,
      maxAgeMs: 500,
    };
    const expected = expectedOperatorQuota(current, input);
    assert.ok(expected);
    for (const extra of [
      { unsupported: false },
      { windows: [] },
      { bucket: "fake" },
      { shared: true },
      { reserve: 0 },
      { resetAt: 200 },
      { claudeWindows: ["five_hour"] },
      { service: true },
      { inactive: true },
      { provider: "codex" },
    ]) {
      assert.throws(() =>
        decodeInventory({
          ...input,
          accounts: [account, { ...entry, ...extra }],
        })
      );
    }
    assert.throws(() =>
      decodeInventory({ ...input, accounts: [account, { ...pin, models }] })
    );
    assert.equal(
      expectedOperatorQuota(current, { ...input, accounts: [account] }),
      undefined
    );
    const inert = {
      ...route,
      ...pin,
      healthy: false,
      connected: false,
      windows: [],
    };
    const cap = {
      ...pin,
      status: "unsupported",
      method: "unavailable",
    } as const;
    const rows = [measured, inert];
    const caps = [active, cap];
    assert.ok(agrees(value, rows, caps));
    assert.ok(completeInventory(expected, rows, caps, rows));
    for (const wrong of [
      [active],
      [active, { ...cap, status: "unavailable" as const }],
      [
        active,
        { ...cap, status: "connected" as const, method: "loopback" as const },
      ],
      [{ ...cap, ...slot }, cap],
    ]) {
      assert.ok(!agrees(value, rows, wrong));
      assert.ok(!completeInventory(expected, rows, wrong, rows));
    }
    for (const mutation of [
      { healthy: true },
      { connected: true },
      { windows: measured.windows },
      { quotaScope: "fake" },
    ]) {
      const invalid = [measured, { ...inert, ...mutation }];
      assert.ok(!agrees(value, invalid, caps));
      assert.ok(!completeInventory(expected, invalid, caps, invalid));
    }
    const excluded = expectedOperatorQuota(
      {
        ...current,
        revision: 1,
        exclusions: [{ provider, model: route.model }],
      },
      input
    );
    assert.ok(excluded);
    assert.ok(completeInventory(excluded, rows, caps, [measured]));
    assert.ok(!completeInventory(excluded, rows, caps, rows));
  });
}

test("a draft needs the unsupported status and still requires the measured windows", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "draft-"));
  const socket = path.join(dir, "proxy");
  const key = path.join(dir, "key");
  const file = path.join(dir, "accounts");
  const pin = { ...slot, account: "two", provider: "google-ultra" };
  const service = {
    ...slot,
    account: "three",
    provider: "gemini-api",
    service: true,
  };
  const model = "gemini-3.6-flash";
  const env = {
    POOL_PROXY_KEY_FILE: key,
    POOL_ACCOUNTS_FILE: file,
    POOL_PROXY_SOCKET: socket,
    POOL_NAME: declaration.pool,
  };
  let status = "unsupported";
  let missing = false;
  const proxy = createServer((req, res) => {
    assert.equal(req.url, "/snapshot");
    req.resume();
    const observedAt = Date.now();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        inventory: [
          missing ? { ...measured, healthy: false, windows: [] } : measured,
          { ...route, ...pin, connected: false, healthy: false, windows: [] },
          {
            ...meter(route, service.account, observedAt),
            ...service,
            model,
            connected: false,
            healthy: false,
          },
        ],
        capabilities: [
          {
            ...active,
            observedAt,
            status: missing ? "unknown_quota" : "connected",
          },
          { ...pin, method: "unavailable", status, observedAt },
          { ...service, method: "service", status: "disconnected", observedAt },
        ],
      })
    );
  });
  try {
    writeFileSync(file, JSON.stringify([slot, pin, service]));
    writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
    proxy.listen(socket);
    await once(proxy, "listening");
    const draft = async () => await draftInventory(env, 100, 10_000);
    const result = await draft();
    const value = decodeInventory(JSON.parse(result.text));
    assert.deepEqual(value.accounts, [
      account,
      { ...pin, models, unsupported: true },
      {
        ...service,
        models: [{ model, restricted: false }],
        bucket: "project",
        shared: true,
      },
    ]);
    assert.match(result.sources[1] ?? "", /unsupported/u);
    status = "unavailable";
    await assert.rejects(draft);
    status = "unsupported";
    missing = true;
    await assert.rejects(draft, {
      name: "MissingSubscriptionWindowsError",
      count: 1,
    });
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Health separates an unmeasured slot from paid and healthy accounts", async () => {
  const now = 1_800_000_000_000;
  const routes = ["codex", "codex", "claude"].map((provider, i) => ({
    ...measured,
    provider,
    account: String(i),
    observedAt: now,
    streams: 0,
    windows: [],
  }));
  const minute = { at: now, routes, regular: true };
  const unmeasured = [{ provider: "google-ultra", slots: 1 }] as const;
  const read = async (mixed: boolean) => {
    const source = statusLive(
      Effect.succeed({
        now,
        incidents: [],
        history: [mixed ? { ...minute, unmeasured } : minute],
      })
    );
    const world = await worldOf(source, configured);
    const view = await Effect.runPromise(world.health());
    assert.deepEqual(view, await Effect.runPromise(world.sourceSent()));
    return view;
  };
  const plain = await read(false);
  const mixed = await read(true);
  assert.deepEqual(mixed, { ...plain, unmeasured });
  assert.deepEqual(
    mixed.providers.map((p) => [p.provider, p.healthy, p.paid]),
    [
      ["claude", 1, 1],
      ["codex", 2, 2],
    ]
  );
  assert.deepEqual(healthModel(mixed).providers, [
    ...healthModel(plain).providers,
    {
      key: "google-ultra",
      name: "Google Ultra",
      accounts: "1 slot",
      level: { label: "Not measured", tone: "muted" },
      nextReset: null,
    },
  ]);
});
