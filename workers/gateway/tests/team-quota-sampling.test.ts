import assert from "node:assert/strict";

import type { Route } from "pool-routing";
import { test } from "vitest";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "watch/collector";

import type { Capability } from "../src/proxy/client.ts";
import {
  capabilitiesCurrent,
  capabilityAgeMs,
  completeInventory,
} from "../src/team/quota-sampling.ts";
import type { ExpectedQuotaSlot } from "../src/team/quota-sampling.ts";

const model = {
  model: "v1",
  billing: "quota",
  eligible: true,
  buckets: ["minute"],
} as const;
const slot: ExpectedQuotaSlot = {
  provider: "lab",
  account: "one",
  method: "loopback",
  models: [model],
};
const route: Route = {
  provider: "lab",
  account: "one",
  model: "v1",
  billing: "quota",
  connected: true,
  healthy: true,
  aliases: [],
  maxStreams: 2,
  restriction: null,
  observedAt: 1000,
  windows: [
    {
      bucket: "minute",
      shared: false,
      unit: "requests",
      kind: "quota",
      limit: 10,
      remaining: 7,
      observedAt: 1000,
      resetAt: 60_000,
      periodMs: 60_000,
    },
  ],
};
const capability: Capability = {
  provider: "lab",
  account: "one",
  method: "loopback",
  status: "connected",
};
const accepts = (
  expected: readonly ExpectedQuotaSlot[],
  routes: readonly Route[] = [route],
  rows: readonly Capability[] = [capability],
  enabled: readonly Route[] = routes
) => completeInventory(expected, routes, rows, enabled);

test("both reads can agree and still be missing a slot or model", () => {
  assert.ok(accepts([slot]));
  assert.ok(!accepts([], [], []));
  assert.ok(!accepts([slot, { ...slot, account: "two" }]));
  assert.ok(
    !accepts([{ ...slot, models: [model, { ...model, model: "v2" }] }])
  );
  assert.ok(!accepts([slot], [route, route]));
  assert.ok(!accepts([slot], [route], []));
  assert.ok(!accepts([slot], [route], [capability, capability]));
  assert.ok(!accepts([slot], [route], [{ ...capability, provider: "other" }]));
  assert.ok(!accepts([slot], [route], [{ ...capability, method: "service" }]));
});

test("connected quota needs every expected bucket exactly once", () => {
  assert.ok(!accepts([slot], [{ ...route, windows: [] }]));
  assert.ok(
    !accepts(
      [slot],
      [{ ...route, windows: [...route.windows, ...route.windows] }]
    )
  );
  assert.ok(
    !accepts([{ ...slot, models: [{ ...model, buckets: ["minute", "day"] }] }])
  );
  assert.ok(!accepts([slot], [{ ...route, connected: false }]));
});

test("a slot that could not rotate keeps its balances, so its buckets are checked like a connected slot's", () => {
  const notRotated = [{ ...capability, status: "not_rotated" as const }];
  assert.ok(accepts([slot], [route], notRotated));
  assert.ok(!accepts([slot], [{ ...route, windows: [] }], notRotated));
  assert.ok(
    !accepts(
      [{ ...slot, models: [{ ...model, buckets: ["minute", "day"] }] }],
      [route],
      notRotated
    )
  );
  assert.ok(!accepts([slot], [{ ...route, connected: false }], notRotated));
});

test("a router omission alone cannot establish that a model is disabled", () => {
  const other = { ...route, model: "v2" };
  const routes = [route, other];
  const withSecond = (eligible: boolean) => [
    { ...slot, models: [model, { ...model, model: "v2", eligible }] },
  ];
  assert.ok(accepts(withSecond(false), routes, [capability], [route]));
  assert.ok(!accepts(withSecond(true), routes, [capability], [route]));
  assert.ok(!accepts(withSecond(false), routes));
  assert.ok(
    !accepts(
      [{ ...slot, models: [{ ...model, eligible: false }] }],
      [route],
      [capability],
      []
    )
  );
});

test("unreadable and disconnected slots stay visible but unsupported slots would disappear", () => {
  const empty = [{ ...route, connected: false, healthy: false, windows: [] }];
  assert.ok(
    accepts([slot], empty, [{ ...capability, status: "disconnected" }])
  );
  assert.ok(
    accepts([slot], empty, [
      { ...capability, method: "unavailable", status: "unavailable" },
    ])
  );
  assert.ok(
    !accepts([slot], empty, [
      { ...capability, method: "unavailable", status: "unsupported" },
    ])
  );
});

test("a missing capability cannot hide an unexpected router omission", () => {
  const partial = [capability];
  partial.length = 2;
  assert.ok(
    !accepts(
      [slot, { ...slot, account: "two" }],
      [route, { ...route, account: "two" }],
      partial,
      [route]
    )
  );
});

test("capabilities read two minutes before the stored time are no longer current", () => {
  const readAt = 1_000_000;
  assert.equal(capabilityAgeMs, 120_000);
  assert.ok(capabilitiesCurrent(readAt, readAt));
  assert.ok(capabilitiesCurrent(readAt, readAt + capabilityAgeMs - 1));
  assert.ok(!capabilitiesCurrent(readAt, readAt + capabilityAgeMs));
  assert.ok(!capabilitiesCurrent(readAt, readAt - 1));
});

test("gateway capability evidence expires at Watch's sample gap", () => {
  const readAt = 1_000_000;
  const expiresAt = readAt + DEFAULT_MAX_SAMPLE_GAP_MS;
  assert.ok(capabilitiesCurrent(readAt, expiresAt - 1));
  assert.ok(!capabilitiesCurrent(readAt, expiresAt));
});

test("only an empty, unconnected subscription can lack its first capability time", () => {
  const cold = {
    ...capability,
    status: "unavailable",
    method: "unavailable",
    observedAt: 0,
  } as const;
  const empty = {
    ...route,
    observedAt: 0,
    connected: false,
    healthy: false,
    windows: [],
  };
  const acceptsCold = (r: Route) => completeInventory([slot], [r], [cold], [r]);
  assert.ok(acceptsCold(empty));
  assert.ok(!acceptsCold({ ...empty, observedAt: 1 }));
  assert.ok(!acceptsCold({ ...empty, connected: true }));
  assert.ok(!acceptsCold({ ...empty, healthy: true }));
  assert.ok(!acceptsCold({ ...empty, windows: route.windows }));
});
