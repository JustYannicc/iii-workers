import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import {
  accountsList,
  InstanceUnreachable,
  ManagementRefused,
  modelsList,
  status,
  UnexpectedAnswer,
  UnknownInstance,
  usageRead,
} from "../src/contracts.ts";
import {
  accountList,
  apiKey,
  claudeActive,
  versionHeaders,
} from "./fixtures.ts";
import { harness, instance, KEY } from "./harness.ts";

const PRIVATE = [
  "@example.com",
  "sk-the-api-key-itself",
  "acct-secret-id",
  "/data/auths/",
  KEY,
];

const assertNothingPrivate = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const fragment of PRIVATE) {
    assert.equal(text.includes(fragment), false, `${fragment} leaked`);
  }
};

await test("lists accounts with state, cooldowns and limits, and nothing that names a person or holds a key", async () => {
  const { eventsOf, run, seen } = harness({
    "auth-files": { body: accountList },
  });
  const result = await run(call(accountsList, {}));
  assert.ok(result._tag === "Success");
  const { accounts, instance: name, observedAt } = result.success;
  assert.equal(name, "main");
  assert.equal(observedAt, "2026-03-14T13:26:40.045Z");
  assert.deepEqual(
    accounts.map((account) => [
      account.label,
      account.kind,
      account.available,
      account.enabled,
    ]),
    [
      ["claude-aaaaaa", "claude", false, true],
      ["claude-bbbbbb", "claude", true, true],
      ["codex-cccccc", "codex", true, true],
      ["xai-dddddd", "xai", false, false],
    ]
  );
  const [spent, active, codex] = accounts;
  assert.deepEqual(spent?.limits.windows, [
    {
      leftPercent: 0,
      name: "7d",
      resetsAt: "2026-11-30T00:53:20.000Z",
      status: "rejected",
      usedPercent: 100,
    },
  ]);
  assert.equal(spent?.limits.status, "rejected");
  assert.equal(spent?.limits.observedAt, "2026-03-14T07:00:00.700Z");
  assert.equal(
    spent?.lastError,
    "rate_limit_error: Limit reached for [email]."
  );
  assert.equal(spent?.nextRetryAt, "2026-03-14T14:00:00.500Z");
  assert.deepEqual(spent?.cooldowns, [
    {
      reason: "credential_quota",
      remainingSeconds: 3600,
      retryAt: "2026-03-14T14:00:00.500Z",
      scope: "credential",
    },
    {
      httpStatus: 429,
      model: "claude-sonnet-5-5",
      reason: "quota",
      remainingSeconds: 3600,
      retryAt: "2026-03-14T14:00:00.500Z",
      scope: "model",
    },
  ]);
  assert.deepEqual(Object.keys(spent?.modelLimits ?? {}), [
    "claude-sonnet-5-5",
  ]);
  assert.equal(active?.limits.windows[0]?.leftPercent, 15);
  assert.equal(active?.lastError, undefined);
  // The scope id is an identifier, not a figure: dropped.
  assert.equal(JSON.stringify(active).includes("Usage-Scope"), false);
  assert.equal(codex?.plan, "plus");
  assert.equal(codex?.subscriptionUntil, "2027-01-01T00:00:00.000Z");
  assert.deepEqual(codex?.limits, { signals: {}, windows: [] });
  assertNothingPrivate(result.success);
  const [event] = await eventsOf("gateway::accounts::list");
  assertNothingPrivate(event);
  // One GET with the key, nothing else.
  assert.deepEqual(
    seen.map(({ authorization, method, url }) => [
      method,
      url.href,
      authorization,
    ]),
    [
      [
        "GET",
        "https://proxy.example.com/v0/management/auth-files",
        `Bearer ${KEY}`,
      ],
    ]
  );
  assert.deepEqual(event?.gateway, {
    accounts: [
      {
        available: false,
        kind: "claude",
        label: "claude-aaaaaa",
        limits: ["7d:100%"],
      },
      {
        available: true,
        kind: "claude",
        label: "claude-bbbbbb",
        limits: ["7d:85%"],
      },
      { available: true, kind: "codex", label: "codex-cccccc", limits: [] },
      { available: false, kind: "xai", label: "xai-dddddd", limits: [] },
    ],
    instance: "main",
  });
});

await test("names accounts by the instance's labels setting", async () => {
  const { run } = harness(
    {
      "auth-files": {
        body: { files: [claudeActive], observed_at: accountList.observed_at },
      },
    },
    {
      instances: [{ ...instance, labels: { bbbbbb2222222222: "claude-work" } }],
    }
  );
  const result = await run(call(accountsList, { instance: "main" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.accounts[0]?.label, "claude-work");
});

await test("reports the instance: version, statistics, routing, accounts by vendor", async () => {
  const { run, seen } = harness({
    "auth-files": { body: accountList, headers: versionHeaders },
    "routing/strategy": {
      body: { strategy: "round-robin" },
      headers: versionHeaders,
    },
    "usage-statistics-enabled": { body: { "usage-statistics-enabled": true } },
  });
  const result = await run(call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    accounts: {
      claude: { available: 1, failed: 1, succeeded: 19, total: 2 },
      codex: { available: 1, failed: 0, succeeded: 0, total: 1 },
      xai: { available: 0, failed: 0, succeeded: 0, total: 1 },
    },
    buildDate: "2026-01-01T00:00:00Z",
    commit: "abc1234",
    instance: "main",
    routingStrategy: "round-robin",
    usageStatistics: true,
    version: "v8.1.0",
  });
  assert.ok(seen.every(({ method }) => method === "GET"));
});

await test("reads usage per account with 10-minute buckets dated from the list's time", async () => {
  const { run } = harness({ "auth-files": { body: accountList } });
  const result = await run(call(usageRead, {}));
  assert.ok(result._tag === "Success");
  const active = result.success.accounts.find(
    (account) => account.label === "claude-bbbbbb"
  );
  assert.deepEqual(active, {
    failed: 0,
    kind: "claude",
    label: "claude-bbbbbb",
    recent: [
      { failed: 0, start: "2026-03-14T13:10:00.000Z", succeeded: 7 },
      { failed: 0, start: "2026-03-14T13:20:00.000Z", succeeded: 9 },
    ],
    succeeded: 16,
  });
  assert.deepEqual(result.success.byKind.claude, {
    available: 1,
    failed: 1,
    succeeded: 19,
    total: 2,
  });
  assertNothingPrivate(result.success);
});

await test("lists models across accounts, asking for each account's by its id", async () => {
  const { resolved, run, seen } = harness({
    "auth-files": { body: { files: [claudeActive, apiKey] } },
    "auth-files/models": {
      body: {
        models: [
          {
            display_name: "Opus",
            id: "claude-opus-5-5",
            owned_by: "anthropic",
          },
        ],
      },
    },
  });
  const result = await run(call(modelsList, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.models, [
    {
      accounts: 2,
      displayName: "Opus",
      id: "claude-opus-5-5",
      kinds: ["claude", "xai"],
      ownedBy: "anthropic",
    },
  ]);
  // The key is resolved once for the whole call.
  assert.equal(resolved(), 1);
  // The list once, then each account by its id.
  assert.deepEqual(
    seen.map(({ url }) => `${url.pathname}${url.search}`).toSorted(),
    [
      "/v0/management/auth-files",
      `/v0/management/auth-files/models?name=${encodeURIComponent(claudeActive.id)}`,
      `/v0/management/auth-files/models?name=${apiKey.id}`,
    ]
  );
});

await test("a refused key is not sent again: the second read fails without a request", async () => {
  const { eventsOf, run, seen } = harness({
    "auth-files": { body: { error: "invalid management key" }, status: 401 },
  });
  const result = await run(
    Effect.gen(function* twice() {
      const first = yield* Effect.flip(call(accountsList, {}));
      const second = yield* Effect.flip(call(accountsList, {}));
      return [first, second];
    })
  );
  assert.ok(result._tag === "Success");
  const [first, second] = result.success;
  assert.ok(
    first instanceof ManagementRefused && second instanceof ManagementRefused
  );
  assert.equal(first.remembered, false);
  assert.equal(first.reason, "invalid management key");
  assert.equal(second.remembered, true);
  assert.equal(seen.length, 1);
  assertNothingPrivate(await eventsOf("gateway::accounts::list", 2));
});

await test("a key not yet accepted goes out once, however many calls arrive together", async () => {
  const refused = { body: { error: "invalid management key" }, status: 401 };
  const { run, seen } = harness({
    "auth-files": refused,
    "routing/strategy": refused,
    "usage-statistics-enabled": refused,
  });
  const result = await run(
    Effect.all(
      [
        Effect.flip(call(status, {})),
        Effect.flip(call(status, {})),
        Effect.flip(call(accountsList, {})),
        Effect.flip(call(usageRead, {})),
      ],
      { concurrency: "unbounded" }
    )
  );
  assert.ok(result._tag === "Success");
  const failures = result.success;
  assert.ok(failures.every((failure) => failure instanceof ManagementRefused));
  // CLIProxyAPI bans an address at 5 refusals: one went out, the rest were stopped here.
  assert.equal(seen.length, 1);
});

await test("an unknown instance names the configured ones", async () => {
  const { run, seen } = harness({});
  const result = await run(call(accountsList, { instance: "other" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownInstance
  );
  assert.deepEqual(result.failure.known, ["main"]);
  assert.equal(seen.length, 0);
});

await test("no instance configured fails with UnknownInstance", async () => {
  const { run } = harness({}, { instances: [] });
  const result = await run(call(status, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownInstance
  );
  assert.match(result.failure.message, /No instance is configured/u);
});

await test("a broken connection is InstanceUnreachable, a strange answer UnexpectedAnswer", async () => {
  const down = harness({ "auth-files": "unreachable" });
  const unreachable = await down.run(call(accountsList, {}));
  assert.ok(
    unreachable._tag === "Failure" &&
      unreachable.failure instanceof InstanceUnreachable
  );
  assert.equal(unreachable.failure.instance, "main");

  const strange = harness({ "auth-files": { body: { files: "nope" } } });
  const unexpected = await strange.run(call(accountsList, {}));
  assert.ok(
    unexpected._tag === "Failure" &&
      unexpected.failure instanceof UnexpectedAnswer
  );

  const missing = harness({
    "auth-files": { body: { error: "gone" }, status: 404 },
  });
  const notFound = await missing.run(call(accountsList, {}));
  assert.ok(
    notFound._tag === "Failure" && notFound.failure instanceof UnexpectedAnswer
  );
  assert.equal(notFound.failure.status, 404);
});
