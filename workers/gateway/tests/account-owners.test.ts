import assert from "node:assert/strict";

import { Effect, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  claudeAccountsDescribe,
  claudeAccountsList,
  codexAccountsList,
  codexAccountsDescribe,
  InstanceUnreachable,
} from "../src/contracts.ts";
import {
  accountList,
  claudeActive,
  claudeSpent,
  codexIdle,
  FIXTURE_NOW,
} from "./fixtures.ts";
import { harness, instance } from "./harness.ts";

const list = call(claudeAccountsList, { harness: "claude-code" });
const family = {
  id: "claude-code",
  name: "Claude Code",
  multi: true,
  runs: ["claude-code"],
  sign_in: [],
  can: {
    add: false,
    set_default: false,
    update: false,
    remove: false,
    sign_out: false,
    rules: false,
    usage: true,
    pin: [],
  },
};

const checkPublicFields = (value: Schema.Json): void => {
  if (Predicate.isString(value)) {
    assert.doesNotMatch(value, /@|\[email\]/u);
  }
  if (!Predicate.isObject(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    assert.doesNotMatch(
      key,
      /^(?:email|folder|organization|signals|lastError)$/u
    );
    checkPublicFields(Schema.decodeUnknownSync(Schema.Json)(child));
  }
};

test("description offers only usage and needs no proxy", async () => {
  const { run, seen } = harness({});
  const result = await run(call(claudeAccountsDescribe, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    contract: 1,
    owner: true,
    can_own: true,
    families: [family],
  });
  assert.equal(seen.length, 0);
});

test("Claude accounts keep proxy order and ids, redact address labels and date old usage", async () => {
  const { run } = harness(
    { "auth-files": { body: accountList } },
    {
      instances: [
        {
          ...instance,
          labels: { [claudeActive.auth_index]: "Work active@example.com" },
        },
      ],
    }
  );
  const result = await run(list);
  assert.ok(result._tag === "Success");
  checkPublicFields(result.success);
  assert.equal(result.success.contract, 1);
  assert.equal(result.success.harnesses.length, 1);
  const [owner] = result.success.harnesses;
  assert.ok(owner);
  const { accounts, revision, ...info } = owner;
  assert.deepEqual(info, {
    ...family,
    owner: "gateway-claude",
    state: "ready",
    default: null,
    sign_ins: [],
  });
  assert.equal(revision, Date.parse(accountList.observed_at));
  assert.deepEqual(
    accounts.map(({ id, name }) => [id, name]),
    [
      [claudeSpent.auth_index, "claude-aaaaaa"],
      [claudeActive.auth_index, "Account 2"],
    ]
  );
  assert.equal(accounts[0]?.state, "at_limit");
  assert.deepEqual(accounts[0]?.usage, {
    as_of_ms: Date.parse("2026-03-14T07:00:00.700Z"),
    windows: [
      { kind: "week", used_percent: 100, resets_at_ms: 1_796_000_000_000 },
    ],
  });
});

test("no quota or no utilization means no usage", async () => {
  const files = [
    { ...claudeActive, quota: undefined },
    {
      ...claudeSpent,
      quota: {
        observed_at: claudeActive.quota.observed_at,
        signals: { "anthropic-ratelimit-unified-5h-reset": "1798000000" },
      },
    },
  ];
  const { run } = harness({ "auth-files": { body: { files } } });
  const result = await run(call(claudeAccountsList, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.harnesses[0]?.accounts.map((account) => account.usage),
    [null, null]
  );
});

test("concurrent and repeated lists share one read, but a cached window expires at reset", async () => {
  const reset = FIXTURE_NOW + 10_000;
  const files = [
    {
      ...claudeActive,
      quota: {
        observed_at: new Date(FIXTURE_NOW).toISOString(),
        signals: {
          "anthropic-ratelimit-unified-5h-utilization": "0.45",
          "anthropic-ratelimit-unified-5h-reset": String(reset / 1000),
        },
      },
    },
  ];
  const { run, seen } = harness({ "auth-files": { body: { files } } });
  const result = await run(
    Effect.gen(function* result() {
      const pair = yield* Effect.all([list, list], { concurrency: 2 });
      assert.deepEqual(pair[0], pair[1]);
      assert.deepEqual(pair[0].harnesses[0]?.accounts[0]?.usage?.windows, [
        { kind: "five_hour", used_percent: 45, resets_at_ms: reset },
      ]);
      yield* TestClock.adjust(10_000);
      assert.equal((yield* list).harnesses[0]?.accounts[0]?.usage, null);
      assert.equal(seen.length, 1);
      yield* TestClock.adjust(20_000);
      yield* list;
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(seen.length, 2);
});

test("use over the limit counts as full", async () => {
  const files = [
    {
      ...claudeActive,
      quota: {
        observed_at: new Date(FIXTURE_NOW).toISOString(),
        signals: {
          "anthropic-ratelimit-unified-5h-utilization": "1.03",
          "anthropic-ratelimit-unified-5h-reset": "1798000000",
        },
      },
    },
  ];
  const { run } = harness({ "auth-files": { body: { files } } });
  const result = await run(list);
  assert.ok(result._tag === "Success");
  const account = result.success.harnesses[0]?.accounts[0];
  assert.equal(account?.state, "at_limit");
  assert.deepEqual(account?.usage?.windows, [
    { kind: "five_hour", used_percent: 100, resets_at_ms: 1_798_000_000_000 },
  ]);
});

// The provider refuses the window; `used` is its number, when it gives one.
const refused = (name: string, used: string[]) => {
  const window = `anthropic-ratelimit-unified-${name}`;
  return {
    ...claudeActive,
    auth_index: `${name}-${used.length}`,
    quota: {
      observed_at: new Date(FIXTURE_NOW).toISOString(),
      signals: {
        ...Object.fromEntries(
          used.map((value) => [`${window}-utilization`, value])
        ),
        [`${window}-reset`]: "1798000000",
        [`${window}-status`]: "rejected",
      },
    },
  };
};

test("an account the provider refuses below 100 % is at its limit, and one of a model's own window isn't", async () => {
  const files = [
    refused("5h", ["0.97"]),
    refused("5h", []),
    refused("7d_opus", ["0.97"]),
    // A window nobody here knows by name does not show.
    refused("7d_oi", ["0.97"]),
  ];
  const { run } = harness({ "auth-files": { body: { files } } });
  const result = await run(list);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.harnesses[0]?.accounts.map(({ state, usage }) => [
      state,
      usage?.windows[0]?.used_percent,
    ]),
    [
      ["at_limit", 97],
      ["at_limit", 100],
      ["ok", 97],
      ["ok", undefined],
    ]
  );
});

test("a turned-off account is left out and takes no number", async () => {
  const off = { ...claudeSpent, disabled: true };
  const { run } = harness(
    { "auth-files": { body: { files: [off, claudeActive] } } },
    {
      instances: [
        {
          ...instance,
          labels: { [claudeActive.auth_index]: "active@example.com" },
        },
      ],
    }
  );
  const result = await run(list);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.harnesses[0]?.accounts.map(({ id, name }) => [id, name]),
    [[claudeActive.auth_index, "Account 1"]]
  );
});

test("a proxy outage fails the entire list", async () => {
  const { run } = harness({ "auth-files": "unreachable" });
  const result = await run(list);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof InstanceUnreachable
  );
  assert.match(result.failure.message, /main could not be reached/u);
});

const codex = call(codexAccountsList, { harness: "codex" });

test("Codex uses exact window lengths and shares the proxy read with Claude", async () => {
  const signals = {
    "x-codex-primary-used-percent": "50",
    "x-codex-primary-window-minutes": "10080",
    "x-codex-primary-reset-at": "1796000000",
    "x-codex-secondary-used-percent": "12",
    "x-codex-secondary-window-minutes": "300",
    "x-codex-secondary-reset-at": "1795000000",
  };
  const observed_at = "2026-03-12T07:00:00Z";
  const files = [
    claudeSpent,
    { ...codexIdle, quota: { signals, observed_at } },
  ];
  const { run, seen } = harness(
    { "auth-files": { body: { files } } },
    {
      instances: [
        { ...instance, labels: { [codexIdle.auth_index]: "test@example.com" } },
      ],
    }
  );
  const result = await run(
    Effect.all([list, codex, call(codexAccountsDescribe, {})], {
      concurrency: 3,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(seen.length, 1);
  const [, answer, description] = result.success;
  checkPublicFields(answer);
  const info = {
    ...family,
    id: "codex",
    name: "Codex",
    runs: ["openai-codex", "acp-codex"],
  };
  assert.deepEqual(description, {
    contract: 1,
    owner: true,
    can_own: true,
    families: [info],
  });
  const [owner] = answer.harnesses;
  assert.ok(owner);
  assert.equal(owner.owner, "gateway-codex");
  assert.equal(owner.default, null);
  assert.deepEqual(owner.can, info.can);
  assert.equal(owner.accounts.length, 1);
  assert.equal(owner.accounts[0]?.name, "Account 1");
  assert.equal(owner.accounts[0]?.id, codexIdle.auth_index);
  assert.deepEqual(owner.accounts[0]?.usage, {
    as_of_ms: Date.parse(observed_at),
    windows: [
      { kind: "five_hour", used_percent: 12, resets_at_ms: 1_795_000_000_000 },
      { kind: "week", used_percent: 50, resets_at_ms: 1_796_000_000_000 },
    ],
  });
});

test("Codex omits expired, missing and unsupported durations without guessing from the plan", async () => {
  const files = [
    codexIdle,
    ...[300, 1440].map((minutes) => ({
      ...codexIdle,
      auth_index: String(minutes),
      quota: {
        observed_at: "2026-03-12T07:00:00Z",
        signals: {
          "x-codex-primary-used-percent": "60",
          "x-codex-primary-window-minutes": String(minutes),
          "x-codex-primary-reset-at":
            minutes === 300 ? "1700000000" : "1796000000",
          "x-codex-secondary-used-percent": "12",
        },
      },
    })),
  ];
  const { run } = harness({ "auth-files": { body: { files } } });
  const result = await run(codex);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.harnesses[0]?.accounts.map((account) => account.usage),
    [null, null, null]
  );
});
