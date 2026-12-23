import assert from "node:assert/strict";

import { Effect } from "effect";
import type { Route } from "pool-routing";
import { test } from "vitest";

import type { Capability } from "../src/proxy/client.ts";
import type { TeamConfig } from "../src/team/config.ts";
import { expectedQuota } from "../src/team/quota-expectations.ts";
import { completeInventory } from "../src/team/quota-sampling.ts";
import type { sampleQuota } from "../src/team/quota-sampling.ts";
import { meter } from "./routing-meter.ts";

const now = 1_800_000_001_000;
const scope = { pool: "example", generation: 2, revision: 1 };
const slot = {
  account: "first",
  provider: "codex",
  service: false,
  inactive: false,
};
const host = {
  ...scope,
  now,
  exclusions: [{ provider: "codex", model: "two" }],
  maxAgeMs: 500,
  slots: [slot] satisfies TeamConfig["slots"],
};
const model = { model: "one", restricted: false };
const disabled = { model: "two", restricted: false };
const restricted = { model: "three", restricted: true };
const account = {
  ...slot,
  bucket: "quota",
  shared: false,
  models: [model, disabled, restricted],
};
const evidence = {
  ...scope,
  observedAt: now - 10,
  validUntil: now + 1000,
  accounts: [account],
};
const route: Route = {
  account: "first",
  provider: "codex",
  model: "one",
  aliases: ["other"],
  restriction: null,
  billing: "quota",
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 2,
  windows: ["quota-primary", "quota-secondary"].map((bucket) => ({
    bucket,
    kind: "quota",
    unit: "basis_points",
    limit: 10_000,
    remaining: 0,
    periodMs: 60_000,
    observedAt: now,
    resetAt: now + 60_000,
    shared: false,
  })),
};
const blocked = { ...route, model: "two" };
const hidden = {
  ...route,
  model: "three",
  restriction: {
    organization: "org",
    workspace: "ws",
    project: "project",
    product: "product",
    group: "group",
    expiresAt: now + 1000,
  },
};
const routes = [route, blocked, hidden];
const capability: Capability = {
  account: "first",
  provider: "codex",
  status: "connected",
  method: "loopback",
};

test("the sampler checks a complete canonical inventory, independent of both reads", () => {
  const expected: Parameters<typeof sampleQuota>[1]["expected"] = Effect.sync(
    () => expectedQuota(host, evidence)
  );
  const slots = Effect.runSync(expected);
  assert.ok(slots);
  assert.deepEqual(
    slots[0]?.models.map((m) => [m.model, m.billing, m.eligible]),
    [
      ["one", "quota", true],
      ["two", "quota", false],
      ["three", "quota", false],
    ]
  );
  assert.ok(completeInventory(slots, routes, [capability], [route]));
  assert.ok(!completeInventory(slots, [route], [capability], [route]));
  assert.ok(!completeInventory(slots, routes, [capability], [route, blocked]));
  const partial = { ...route, windows: route.windows.slice(0, 1) };
  assert.ok(
    !completeInventory(
      slots,
      [partial, blocked, hidden],
      [capability],
      [partial]
    )
  );
  assert.ok(!completeInventory(slots, routes, [], [route]));
});

test("a lone subscription must agree with the declared sharing of every window", () => {
  for (const shared of [false, true]) {
    const slots = expectedQuota(host, {
      ...evidence,
      accounts: [{ ...account, shared }],
    });
    assert.ok(slots);
    const matches = (first: boolean, second: boolean) => {
      const inventory = routes.map((r) => ({
        ...r,
        windows: r.windows.map((w, i) => ({
          ...w,
          shared: i === 0 ? first : second,
        })),
      }));
      return completeInventory(
        slots,
        inventory,
        [capability],
        inventory.slice(0, 1)
      );
    };
    assert.ok(matches(shared, shared));
    assert.ok(!matches(!shared, !shared));
    assert.ok(!matches(shared, !shared));
  }
});

test("a disconnected subscription can omit balances but must retain a valid stream limit", () => {
  const slots = expectedQuota(host, evidence);
  assert.ok(slots);
  const disconnected = routes.map((r) => ({
    ...r,
    connected: false,
    healthy: false,
    windows: [],
  }));
  const caps = [{ ...capability, status: "disconnected" as const }];
  assert.ok(
    completeInventory(slots, disconnected, caps, disconnected.slice(0, 1))
  );
  const invalid = disconnected.map((r) => ({ ...r, maxStreams: 0 }));
  assert.ok(!completeInventory(slots, invalid, caps, invalid.slice(0, 1)));
});

test.each([
  { maxStreams: 0 },
  { observedAt: -1 },
  { windows: route.windows.map((w) => ({ ...w, periodMs: 0 })) },
  { windows: route.windows.map((w) => ({ ...w, limit: 0 })) },
  { windows: route.windows.map((w) => ({ ...w, remaining: -1 })) },
  { windows: route.windows.map((w) => ({ ...w, remaining: w.limit + 1 })) },
  { windows: route.windows.map((w) => ({ ...w, timeZone: "" })) },
  { windows: route.windows.map((w) => ({ ...w, timeZone: "x".repeat(129) })) },
  { windows: route.windows.map((w) => ({ ...w, resetAt: -1 })) },
  { windows: route.windows.map((w) => ({ ...w, observedAt: -1 })) },
])(
  "invalid inventory values withhold the reading before capture %#",
  (change) => {
    const slots = expectedQuota(host, evidence);
    assert.ok(slots);
    const bad = { ...route, ...change };
    assert.ok(
      !completeInventory(slots, [bad, blocked, hidden], [capability], [bad])
    );
  }
);

test("reject stale, future, unbound and changed policy evidence", () => {
  for (const change of [
    { pool: "other" },
    { generation: 1 },
    { revision: 0 },
    { observedAt: now + 1 },
    { observedAt: now - 501 },
    { validUntil: now },
    { validUntil: null },
    { exclusions: null },
    { exclusions: [] },
  ]) {
    assert.equal(expectedQuota(host, { ...evidence, ...change }), undefined);
  }
  assert.equal(
    expectedQuota({ ...host, now: now + 1000 }, evidence),
    undefined
  );
  assert.equal(expectedQuota({ ...host, revision: 2 }, evidence), undefined);
  assert.equal(expectedQuota({ ...host, maxAgeMs: 0 }, evidence), undefined);
  const updated = expectedQuota(
    { ...host, revision: 2, exclusions: [] },
    { ...evidence, revision: 2 }
  );
  assert.ok(updated);
  assert.ok(completeInventory(updated, routes, [capability], [route, blocked]));
  assert.ok(!completeInventory(updated, routes, [capability], [route]));
});

test("omissions, duplicate labels, sparse lists and unknown exclusions cannot become evidence", () => {
  const sparse = [model];
  sparse.length = 2;
  const missing = [...host.exclusions];
  missing.length = 3;
  for (const exclusions of [
    [],
    [{ provider: "codex", model: "other" }],
    [...host.exclusions, ...host.exclusions],
    [{ provider: "claude", model: "two" }],
    missing,
  ]) {
    assert.equal(expectedQuota({ ...host, exclusions }, evidence), undefined);
  }
  for (const change of [
    { accounts: [] },
    { accounts: [account, account] },
    { accounts: [{ ...account, provider: "meta" }] },
    { accounts: [{ ...account, models: [model, model] }] },
    { accounts: [{ ...account, models: sparse }] },
    { accounts: [{ ...account, models: [{ model: "one" }, disabled] }] },
    {
      accounts: [
        { ...account, models: [{ ...model, restricted: true }, disabled] },
      ],
    },
    {
      accounts: [
        { ...account, models: [{ ...model, aliases: ["two"] }, disabled] },
      ],
    },
    { accounts: [{ ...account, bucket: "" }] },
    { accounts: [{ ...account, service: true }] },
    { accounts: [slot] },
  ]) {
    assert.equal(expectedQuota(host, { ...evidence, ...change }), undefined);
  }
  assert.equal(
    expectedQuota({ ...host, slots: [slot, slot] }, evidence),
    undefined
  );
  assert.equal(
    expectedQuota(
      { ...host, slots: [slot, { ...slot, account: "missing" }] },
      evidence
    ),
    undefined
  );
  assert.equal(expectedQuota(host, undefined), undefined);
});

const buckets = (extra: Readonly<Record<string, readonly string[]>>) =>
  expectedQuota(
    { ...host, exclusions: [], revision: 0 },
    { ...evidence, revision: 0, accounts: [{ ...account, ...extra }] }
  )?.[0]?.models[0]?.buckets;

test("a Codex account without a list declares both windows, and a list must hold the week", () => {
  const both = ["quota-primary", "quota-secondary"];
  assert.deepEqual(buckets({}), both);
  assert.deepEqual(buckets({ codexWindows: ["secondary", "primary"] }), both);
  assert.deepEqual(buckets({ codexWindows: ["secondary"] }), [
    "quota-secondary",
  ]);
  for (const codexWindows of [
    [],
    ["primary"],
    ["secondary", "secondary"],
    ["secondary", "other"],
    ["seven_day"],
  ]) {
    assert.equal(buckets({ codexWindows }), undefined);
  }
  assert.equal(
    buckets({ codexWindows: ["secondary"], claudeWindows: ["seven_day"] }),
    undefined
  );
});

test("Claude requires the declared set, including a session limit only when present", () => {
  const claude = { ...slot, provider: "claude", account: "second" };
  const declaration = { ...account, ...claude, models: [disabled] };
  const current = { ...host, slots: [slot, claude] };
  const from = (windows?: readonly string[]) =>
    expectedQuota(current, {
      ...evidence,
      accounts: [
        account,
        windows === undefined
          ? declaration
          : { ...declaration, claudeWindows: windows },
      ],
    });
  for (const missing of [
    undefined,
    [],
    ["five_hour"],
    ["seven_day_opus"],
    ["five_hour", "seven_day", "other"],
    ["five_hour", "seven_day", "seven_day"],
  ]) {
    assert.equal(from(missing), undefined);
  }
  const prior = ["five_hour", "seven_day", "seven_day_sonnet"];
  const slots = from([...prior, "seven_day_fable"]);
  assert.ok(slots);
  const second = {
    ...route,
    ...claude,
    model: "two",
    windows: route.windows.map((w, i) => ({
      ...w,
      bucket: i === 0 ? "quota-five_hour" : "quota-seven_day",
    })),
  };
  const caps = [
    capability,
    { ...capability, provider: claude.provider, account: claude.account },
  ];
  assert.ok(
    !completeInventory(slots, [...routes, second], caps, [route, second])
  );
  const weekly = from(["seven_day"]);
  const both = from(["five_hour", "seven_day"]);
  assert.ok(weekly && both);
  const onlyWeek = {
    ...second,
    noSession: true as const,
    windows: second.windows
      .slice(1)
      .map((w) => ({ ...w, periodMs: 604_800_000, cadence: "fixed" as const })),
  };
  assert.ok(
    completeInventory(weekly, [...routes, onlyWeek], caps, [route, onlyWeek])
  );
  assert.ok(
    !completeInventory(both, [...routes, onlyWeek], caps, [route, onlyWeek])
  );
  assert.ok(
    !completeInventory(weekly, [...routes, second], caps, [route, second])
  );
  const [base] = second.windows;
  assert.ok(base);
  const earlier = {
    ...second,
    windows: [...second.windows, { ...base, bucket: "quota-seven_day_sonnet" }],
  };
  const full = {
    ...earlier,
    windows: [...earlier.windows, { ...base, bucket: "quota-seven_day_fable" }],
  };
  const old = from(prior);
  assert.ok(old);
  assert.ok(
    completeInventory(old, [...routes, earlier], caps, [route, earlier])
  );
  assert.ok(!completeInventory(old, [...routes, full], caps, [route, full]));
  assert.ok(
    !completeInventory(slots, [...routes, earlier], caps, [route, earlier])
  );
  assert.ok(completeInventory(slots, [...routes, full], caps, [route, full]));
});

test("metered slots retain both sets of limits and inactive models stay out", () => {
  const service = {
    account: "paid",
    provider: "gemini-api",
    service: true,
    inactive: false,
  };
  const retired = { ...service, account: "retired", inactive: true };
  const paid = {
    ...service,
    shared: true,
    bucket: "project",
    models: [{ ...model, model: "gemini-3.6-flash" }],
  };
  const current = { ...host, slots: [service, retired] };
  const inactiveAccount = { ...paid, ...retired };
  const declared = {
    ...evidence,
    accounts: [paid, inactiveAccount],
    revision: 0,
  };
  const read = (overrides = {}) =>
    expectedQuota(
      { ...current, revision: 0, exclusions: [] },
      {
        ...declared,
        accounts: [{ ...paid, ...overrides }, inactiveAccount],
      }
    );
  const slots = read();
  assert.ok(slots);
  assert.equal(slots[0]?.models[0]?.buckets.length, 8);
  assert.equal(slots[1]?.models[0]?.eligible, false);
  const active = meter(
    { ...route, model: "gemini-3.6-flash", provider: service.provider },
    service.account,
    now
  );
  const inactive = {
    ...meter(active, retired.account, now),
    inactive: true,
    connected: false,
    healthy: false,
  };
  const caps: Capability[] = [
    { ...service, method: "service", status: "connected" },
    { ...retired, method: "unavailable", status: "inactive" },
  ];
  assert.ok(completeInventory(slots, [active, inactive], caps, [active]));
  // The bucket IDs do not include the project. All keys might agree on
  // the same wrong project, including a key retained for prior charges.
  const other = { ...active, quotaScope: "other" };
  const otherRetired = { ...inactive, quotaScope: "other" };
  assert.ok(!completeInventory(slots, [other, otherRetired], caps, [other]));
  assert.ok(!completeInventory(slots, [active, otherRetired], caps, [active]));
  const partial = { ...active, windows: active.windows.slice(1) };
  assert.ok(!completeInventory(slots, [partial, inactive], caps, [partial]));
  assert.equal(read({ shared: false }), undefined);
  assert.equal(read({ models: [model] }), undefined);
  assert.equal(read({ bucket: "elsewhere" }), undefined);
});

test("shared account declarations agree on the full window set", () => {
  const peer = { ...slot, account: "peer" };
  const current = { ...host, slots: [slot, peer] };
  const two = { ...account, ...peer };
  assert.equal(
    expectedQuota(current, { ...evidence, accounts: [account, two] }),
    undefined
  );
  assert.ok(
    expectedQuota(current, {
      ...evidence,
      accounts: [
        { ...account, shared: true },
        { ...two, shared: true },
      ],
    })
  );
  const claude = { ...slot, provider: "claude" };
  const other = { ...peer, provider: "claude" };
  const same = {
    ...account,
    ...claude,
    shared: true,
    claudeWindows: ["five_hour", "seven_day"],
  };
  const bound = {
    ...host,
    slots: [claude, other],
    exclusions: [{ provider: "claude", model: "two" }],
  };
  const from = (claudeWindows: string[]) =>
    expectedQuota(bound, {
      ...evidence,
      accounts: [same, { ...same, ...other, claudeWindows }],
    });
  assert.ok(from(["seven_day", "five_hour"]));
  assert.equal(from(["seven_day", "five_hour", "seven_day_opus"]), undefined);
});
