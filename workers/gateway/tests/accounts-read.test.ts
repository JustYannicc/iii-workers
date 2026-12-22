import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { accountsList } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { accountList, claudeActive } from "./fixtures.ts";
import {
  assertNothingPrivate,
  emailCallers,
  harness,
  instance,
  KEY,
} from "./harness.ts";

test("account listings give email only to the app caller", async () => {
  await Promise.all(
    emailCallers.map(async ({ caller, seesEmail }) => {
      const { run } = harness(
        { "auth-files": { body: accountList } },
        { caller }
      );
      const result = await run(call(accountsList, {}));
      assert.ok(result._tag === "Success");
      const active = result.success.accounts.find(
        (account) => account.index === claudeActive.auth_index
      );
      assert.ok(active);
      assert.equal(active.label, "claude-bbbbbb");
      assert.equal("email" in active, seesEmail);
      if (seesEmail) {
        assert.equal(active.email, claudeActive.email);
      } else {
        assertNothingPrivate(JSON.stringify(result.success));
      }
    })
  );
});

test("lists accounts with state, cooldowns and limits, with email in the output only", async () => {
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
  assert.deepEqual(
    accounts.map((account) => account.email),
    ["spent@example.com", "active@example.com", "codex@example.com", undefined]
  );
  assertNothingPrivate(
    JSON.stringify({
      ...result.success,
      accounts: accounts.map(({ email: _email, ...account }) => account),
    })
  );
  const [event] = await eventsOf("gateway::accounts::list");
  assertNothingPrivate(JSON.stringify(event));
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

test("names accounts by the instance's labels setting", async () => {
  const { eventsOf, run } = harness(
    {
      "auth-files": {
        body: { files: [claudeActive], observed_at: accountList.observed_at },
      },
    },
    {
      instances: [
        {
          ...instance,
          labels: { bbbbbb2222222222: "claude-work active@example.com" },
        },
      ],
    }
  );
  const result = await run(call(accountsList, { instance: "main" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.accounts[0]?.label, "claude-work [email]");
  assertNothingPrivate(
    JSON.stringify(await eventsOf("gateway::accounts::list"))
  );
});

test("the public README documents the account email output and storage boundaries", () => {
  const readme = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf-8"
  );
  assert.match(
    readme,
    /`gateway::accounts::list`, `gateway::usage::accounts` and `gateway::balance::explain` return available account emails only to the gateway worker and console callers, never through `mcp-apps`/u
  );
  assert.match(
    readme,
    /`browser:`, so pages from other workers in the same console can read these emails too/u
  );
  assert.match(
    readme,
    /Account emails stay out of events, logs, traces and stored history/u
  );
});

test("the account list carries the configured weekly reserve including zero", async () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.equal(Object.hasOwn(decode({}), "weeklyReservePercent"), false);
  const { schema } = Schema.toJsonSchemaDocument(settings.schema);
  assert.partialDeepStrictEqual(schema, {
    properties: { weeklyReservePercent: { default: 10 } },
  });
  for (const value of [-1, 1.5, 91]) {
    assert.throws(() => decode({ weeklyReservePercent: value }));
  }
  await Promise.all(
    [undefined, 0, 25, 90].map(async (value) => {
      const options =
        value === undefined ? {} : { weeklyReservePercent: value };
      assert.equal(decode(options).weeklyReservePercent, value);
      const { run } = harness({ "auth-files": { body: accountList } }, options);
      const result = await run(call(accountsList, {}));
      assert.ok(result._tag === "Success");
      assert.equal(result.success.weeklyReservePercent, value ?? 10);
    })
  );
});
