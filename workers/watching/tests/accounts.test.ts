// Account discovery on a first page and the sources a later page must keep.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, implement } from "iii-effect";
import { test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import {
  listLists,
  providerContracts,
  ServiceFailed,
  versionLive,
} from "../src/contracts.ts";
import { untilSettled, withWatching } from "../src/testing.ts";

const readAsked = Schema.decodeUnknownOption(
  Schema.Struct({ asked: Schema.Array(Schema.String) })
);
const demo = providerContracts("demo");
const page = (account = "default", cursor?: string) => ({
  account,
  lists: [
    {
      editable: false,
      id: cursor ?? account,
      kind: "playlist" as const,
      name: "Playlist",
      service: "demo",
    },
  ],
  next_cursor: cursor === undefined ? `more-${account}` : null,
});

test("each suggested account has its own lists, cursor and problem", async () => {
  const { run, events } = withWatching([
    versionLive("demo"),
    implement(demo.accounts, () =>
      Effect.succeed({ accounts: ["a", "b", "a"] })
    ),
    implement(demo.lists, ({ account, cursor }) =>
      Effect.succeed(page(account, cursor))
    ),
  ]);
  const result = await run(call(listLists, { accounts: { other: ["c"] } }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    events.flatMap(({ watching }) => {
      const found = readAsked(watching);
      return found._tag === "Some" ? [found.value.asked] : [];
    }),
    [["demo", "demo"]]
  );
  const { lists, next_cursors, problems } = result.success;
  assert.deepEqual(
    lists.map(({ account, id }) => [account, id]),
    [
      ["a", "a"],
      ["b", "b"],
    ]
  );
  assert.deepEqual(next_cursors, { "demo/a": "more-a", "demo/b": "more-b" });
  assert.deepEqual(
    problems.map(({ account, code }) => [account, code]),
    [
      ["a", "cut_short"],
      ["b", "cut_short"],
    ]
  );
});

test("named accounts and cursors, including an old default cursor, skip discovery", async () => {
  let asked = 0;
  const { run } = withWatching([
    versionLive("demo"),
    implement(demo.accounts, () =>
      Effect.sync(() => {
        asked += 1;
        return { accounts: ["b"] };
      })
    ),
    implement(demo.lists, ({ account, cursor }) =>
      Effect.succeed(page(account, cursor))
    ),
  ]);
  const result = await run(
    Effect.all([
      call(listLists, { accounts: { demo: ["a"] } }),
      call(listLists, { cursors: { "demo/a": "more-a" } }),
      call(listLists, { cursors: { demo: "old" } }),
    ])
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.map(({ lists }) => lists.map(({ id }) => id)),
    [["a"], ["more-a"], ["old"]]
  );
  assert.equal(asked, 0);
});

test("a service without the optional operation still gets one unnamed read", async () => {
  assert.ok(!("accounts" in backendContracts("demo")));
  const { run } = withWatching([
    versionLive("demo"),
    implement(demo.lists, ({ account }) => Effect.succeed(page(account))),
  ]);
  const result = await run(call(listLists, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.next_cursors, { demo: "more-default" });
});

const failedListing = new ServiceFailed({
  code: "quota_exceeded",
  reason: "offline",
  service: "demo",
});
const noChannel = new ServiceFailed({
  code: "no_channel",
  reason: "no channel",
  service: "demo",
});

for (const [why, answer] of [
  ["failed", Effect.fail(failedListing)],
  ["empty", Effect.succeed({ accounts: [] })],
  ["slow", Effect.as(Effect.sleep("3 seconds"), { accounts: ["a"] })],
] as const) {
  test(`a successful default read after a ${why} account listing explains any missing accounts`, async () => {
    const { runOnTestClock } = withWatching(
      [
        versionLive("demo"),
        implement(demo.accounts, () => answer),
        implement(demo.lists, ({ account }) =>
          Effect.succeed(page(account, "only"))
        ),
      ],
      { service_timeout_seconds: 2 }
    );
    const result = await runOnTestClock(untilSettled(call(listLists, {})));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { lists, problems } = result.success;
    assert.deepEqual(
      lists.map(({ account }) => account),
      ["default"]
    );
    if (why === "empty") {
      assert.deepEqual(problems, []);
      return;
    }
    assert.deepEqual(
      problems.map(({ service, code }) => [service, code]),
      [["demo", why === "slow" ? "timed_out" : "quota_exceeded"]]
    );
    const message = problems[0]?.message ?? "";
    assert.match(message, /only the default account was read/iu);
    assert.match(message, why === "slow" ? /within/u : /offline/u);
  });

  test(`a ${why} account listing leaves the default read's failure visible`, async () => {
    let asked = 0;
    const { runOnTestClock } = withWatching(
      [
        versionLive("demo"),
        implement(demo.accounts, () =>
          Effect.suspend(() => {
            asked += 1;
            return answer;
          })
        ),
        implement(demo.lists, ({ account }) =>
          account === undefined
            ? Effect.fail(noChannel)
            : Effect.succeed(page(account))
        ),
      ],
      { service_timeout_seconds: 2 }
    );
    const result = await runOnTestClock(untilSettled(call(listLists, {})));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(asked, 1);
    assert.deepEqual(
      result.success.problems.map(({ code }) => code),
      ["no_channel"]
    );
  });
}

test("account discovery spends part of the service's deadline", async () => {
  const { runOnTestClock } = withWatching(
    [
      versionLive("demo"),
      implement(demo.accounts, () =>
        Effect.as(Effect.sleep("400 millis"), { accounts: ["a"] })
      ),
      implement(demo.lists, ({ account }) =>
        Effect.as(Effect.sleep("1800 millis"), page(account))
      ),
    ],
    { service_timeout_seconds: 2 }
  );
  const result = await runOnTestClock(untilSettled(call(listLists, {})));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.problems.map(({ account, code }) => [account, code]),
    [["a", "timed_out"]]
  );
});
