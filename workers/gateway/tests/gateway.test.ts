import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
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
import { workerOptions } from "../src/managed/worker-options.ts";
import {
  accountList,
  apiKey,
  claudeActive,
  versionHeaders,
} from "./fixtures.ts";
import { assertNothingPrivate, harness, instance } from "./harness.ts";

test("reports the instance: version, statistics, routing, accounts by vendor", async () => {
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

test("reads usage per account with 10-minute buckets dated from the list's time", async () => {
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
  assertNothingPrivate(JSON.stringify(result.success));
});

test("lists models across accounts, asking for each account's by its id", async () => {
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

test("a refused key is not sent again: the second read fails without a request", async () => {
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
  assertNothingPrivate(
    JSON.stringify(await eventsOf("gateway::accounts::list", 2))
  );
});

test("a key not yet accepted goes out once, however many calls arrive together", async () => {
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

test("an unknown instance names the configured ones", async () => {
  const { run, seen } = harness({});
  const result = await run(call(accountsList, { instance: "other" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownInstance
  );
  assert.deepEqual(result.failure.known, ["main"]);
  assert.equal(seen.length, 0);
});

test("no instance configured fails with UnknownInstance", async () => {
  const { run } = harness({}, { instances: [] });
  const result = await run(call(status, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownInstance
  );
  assert.match(result.failure.message, /No instance is configured/u);
});

test("a broken connection is InstanceUnreachable, a strange answer UnexpectedAnswer", async () => {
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

const refusedKey = {
  body: { error: "invalid management key" },
  status: 401,
} as const;

test("a key the proxy stops accepting is refused once by a status read, not once per request", async () => {
  let accepts = true;
  const { run, seen } = harness(
    {
      "auth-files": { body: { files: [] } },
      "routing/strategy": { body: { strategy: "round-robin" } },
      "usage-statistics-enabled": {
        body: { "usage-statistics-enabled": true },
      },
    },
    { respond: () => (accepts ? undefined : refusedKey) }
  );
  const result = await run(
    Effect.gen(function* turned() {
      yield* call(status, {});
      accepts = false;
      seen.length = 0;
      return yield* Effect.flip(call(status, {}));
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success instanceof ManagementRefused);
  assert.equal(seen.length, 1);
});

/** The most refusals CLIProxyAPI ever has counted: on until two hours without one, looked at hourly. */
const mostCounted = (minutes: readonly number[]) => {
  let counted = 0;
  let most = 0;
  let last = 0;
  for (const each of minutes) {
    counted = each - last >= 180 ? 1 : counted + 1;
    most = Math.max(most, counted);
    last = each;
  }
  return most;
};

/** The minutes a wrong key was refused at, asked about every five for a day, `reads` at a time. */
const refusedAt = async (
  reads: number,
  answered: (minute: number) => number | undefined,
  instances = [instance]
) => {
  const at: number[] = [];
  let minute = 0;
  const options: Parameters<typeof harness>[1] = {
    respond: () => {
      const other = answered(minute);
      if (other !== undefined) {
        return { body: { error: "not from the key's check" }, status: other };
      }
      at.push(minute);
      return refusedKey;
    },
  };
  const { run } = harness({}, { ...options, instances });
  const names = instances.map(({ name }) => name);
  const result = await run(
    Effect.gen(function* allDay() {
      for (minute = 0; minute < 24 * 60; minute += 5) {
        yield* Effect.all(
          Array.from({ length: reads }, () => names)
            .flat()
            .map((name) => Effect.flip(call(status, { instance: name }))),
          { concurrency: "unbounded" }
        );
        yield* TestClock.adjust("5 minutes");
      }
    })
  );
  assert.ok(result._tag === "Success");
  return at;
};

test("a wrong key asked about all day never reaches the five refusals that ban the address", async () => {
  const at = await refusedAt(1, () => {});
  assert.deepEqual(at.slice(0, 5), [0, 30, 60, 260, 290]);
  assert.equal(mostCounted(at), 3);
});

test.each([502, 504, 404, 500, 302])(
  "an answer of %i, which says nothing of the key, neither forgets its refusals nor lets it out in parallel",
  async (code) => {
    const between = await refusedAt(1, (at) => (at === 60 ? code : undefined));
    assert.equal(mostCounted(between), 3);
    const first = await refusedAt(6, (at) => (at === 0 ? code : undefined));
    assert.equal(mostCounted(first), 3);
  }
);

test("two instances at one proxy count together, whatever they are called", async () => {
  const at = await refusedAt(1, () => {}, [
    instance,
    { ...instance, name: "second", url: `${instance.url}/v0/management` },
  ]);
  assert.equal(mostCounted(at), 3);
});

test("two proxies at one host count apart: a wrong key at one neither gets forgotten by the other's successes nor holds its key back", async () => {
  const refused: number[] = [];
  let good = 0;
  let minute = 0;
  const other = { ...instance, name: "second", url: `${instance.url}/second` };
  const { run } = harness(
    { "auth-files": { body: { files: [] } } },
    {
      instances: [instance, other],
      respond: ({ url }) => {
        if (!url.pathname.includes("/second/")) {
          good += 1;
          return;
        }
        refused.push(minute);
        return refusedKey;
      },
    }
  );
  const result = await run(
    Effect.gen(function* allDay() {
      for (minute = 0; minute < 24 * 60; minute += 5) {
        yield* call(accountsList, { instance: instance.name });
        yield* Effect.flip(call(accountsList, { instance: other.name }));
        yield* TestClock.adjust("5 minutes");
      }
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(good, 288);
  assert.equal(mostCounted(refused), 3);
});

test("a success that was on its way when the key was refused does not open the way for it", async () => {
  let refuses = false;
  const at: number[] = [];
  let minute = 0;
  const { run } = harness(
    { "auth-files": { body: { files: [] } } },
    {
      respond: () => {
        if (!refuses) {
          // Accepted once; the next success comes only after the refusal.
          return minute === 0
            ? undefined
            : { after: 4, body: { files: [] }, status: 200 };
        }
        at.push(minute);
        return refusedKey;
      },
    }
  );
  const result = await run(
    Effect.gen(function* crossing() {
      yield* call(accountsList, {});
      minute = 1;
      const late = yield* Effect.forkChild(call(accountsList, {}));
      yield* TestClock.adjust("1 second");
      refuses = true;
      yield* Effect.flip(call(accountsList, {}));
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(late);
      for (minute = 35; minute < 24 * 60; minute += 35) {
        yield* TestClock.adjust("35 minutes");
        yield* Effect.all(
          Array.from({ length: 6 }, () => Effect.flip(call(accountsList, {}))),
          { concurrency: "unbounded" }
        );
      }
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(mostCounted(at) <= 3, at.slice(0, 8).join(", "));
});

const refusedForTwoHours = Effect.gen(function* asking() {
  for (let half = 0; half < 4; half += 1) {
    yield* Effect.flip(call(status, {}));
    yield* TestClock.adjust("30 minutes");
  }
});

test("a new key is tried at once after three refusals, and not repeated when it is wrong too", async () => {
  let key = "first-wrong-key";
  const { run, seen } = harness(
    { "auth-files": refusedKey },
    { secret: () => key }
  );
  const result = await run(
    Effect.gen(function* twoKeys() {
      yield* refusedForTwoHours;
      const first = seen.length;
      key = "second-wrong-key";
      yield* refusedForTwoHours;
      return [first, seen.length];
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [3, 4]);
});

/** The tag a status read fails with. */
const tagOf = async (
  answers: Parameters<typeof harness>[0],
  options: Parameters<typeof harness>[1] = {}
) => {
  const result = await harness(answers, options).run(call(status, {}));
  assert.ok(result._tag === "Failure");
  return result.failure._tag;
};

test("the failures connect is told of are those of an unusable and of a refused key", async () => {
  const { not_set, read, refused } = manifest.connections.works;
  assert.equal(read, status.id);
  assert.ok(not_set.includes(await tagOf({}, { instances: [] })));
  assert.ok(not_set.includes(await tagOf({}, { secret: () => " " })));
  assert.ok(refused.includes(await tagOf({ "auth-files": refusedKey })));
});

test.each(["INVALID_REFERENCE", "SECRET_FORBIDDEN", "SECRET_NOT_FOUND"])(
  "a key the secret store answers with %s for is told as one that is not set",
  async (secretFailure) => {
    const tag = await tagOf({}, { secretFailure });
    assert.equal(tag, "KeyUnavailable");
    assert.ok(manifest.connections.works.not_set.includes(tag));
  }
);

test.each([
  ["the proxy does not answer", { "auth-files": "unreachable" }, {}],
  [
    "the proxy manages nothing from here",
    {
      "auth-files": {
        body: { error: "remote management disabled" },
        status: 403,
      },
    },
    {},
  ],
  ["the vault is locked", {}, { secretFailure: "KEY_UNAVAILABLE" }],
  [
    "what keeps the key is away",
    {},
    { secretFailure: "SECRET_BACKEND_UNAVAILABLE" },
  ],
  ["a store of tomorrow says something new", {}, { secretFailure: "NEW" }],
] as const)(
  "while %s, nothing is said of the key",
  async (_when, answers, options) => {
    const { not_set, refused } = manifest.connections.works;
    const tag = await tagOf(answers, options);
    assert.ok(![...not_set, ...refused].includes(tag), tag);
  }
);

test("a managed gateway, which serves no status, names none", () => {
  const { connections } = workerOptions({ console: false, page: "team" });
  assert.deepEqual(connections, {
    needs: manifest.connections.needs,
    settings: manifest.connections.settings,
  });
  assert.equal(workerOptions({ page: "personal" }).connections, undefined);
});
