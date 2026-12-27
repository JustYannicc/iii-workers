// An account that is read and left out, because use beyond its plan would be
// paid, can stay out for weeks. It is told once. Whatever really stops being
// read is told as soon as without it.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { release } from "iii-effect-adapters/generation";
import { afterAll, onTestFinished, test } from "vitest";

import { capture, readings } from "../src/collector.ts";
import { openIncidents } from "../src/incidents.ts";
import { pageStatus } from "../src/page-status.ts";
import { readPageStatus } from "../src/queries.ts";
import { paidUsage } from "../src/readings.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { forecast } from "../src/runway.ts";
import { history as status } from "./status-data.ts";
import { directory, tick, timed } from "./support/monitor-history.ts";
import {
  fixture,
  health,
  held,
  provider,
  route,
  slot,
  start,
  time,
  unknown,
} from "./support/notice-pool.ts";

const roster = path.join(directory, "roster.json");
const names = JSON.stringify([slot.account, "peer"]);
writeFileSync(roster, names, { mode: 0o600 });
process.env.POOL_WATCH_ROSTER_FILE = roster;
afterAll(() => {
  delete process.env.POOL_WATCH_ROSTER_FILE;
});

const paid = { status: "paid_usage" };
const serving = { status: "connected" };
const unread = { status: "unknown_quota" };
const withdrawn = {
  status: "unavailable",
  hold: { kind: "admin_disconnected" as const },
};
const kinds = openIncidents.pipe(
  Effect.map((rows) => rows.map(({ kind, severity }) => [kind, severity]))
);
const isHealthy = Effect.promise(health).pipe(
  Effect.map(({ healthy }) => healthy)
);

test("an account left out for weeks is told once, also after a restart, and once more when it is used again", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* weeks() {
      const before = yield* connect;
      for (const i of [0, 1, 2, 3, 361, 362, 1441, 1442]) {
        yield* before.sample(i, paid, serving);
        yield* before.send;
        assert.equal(yield* isHealthy, true, `minute ${i}`);
      }
      assert.deepEqual(yield* kinds, [["paid_usage", "warning"]]);
      assert.equal(messages.length, 1);
      assert.match(
        messages[0] ?? "",
        /^WARNING · codex · opened\. Slot private-slot is left out on purpose\. It can spend credits.*Use the credits up elsewhere/u
      );
      yield* release(before.token);
      const after = yield* connect;
      for (const i of [1450, 1451, 1452, 20_000, 20_001]) {
        yield* after.sample(i, paid, serving);
        yield* after.send;
        assert.equal(yield* isHealthy, true, `minute ${i}`);
      }
      assert.equal(messages.length, 1);
      for (const i of [20_002, 20_003, 20_004, 20_005]) {
        yield* after.sample(i, serving, serving);
        yield* after.send;
      }
      assert.equal(messages.length, 2);
      assert.match(
        messages[1] ?? "",
        /^RECOVERED · codex · recovered\. Slot private-slot is used again, as far as its plan goes\./u
      );
      assert.deepEqual(yield* openIncidents, []);
    }).pipe(Effect.provide(client))
  );
});

test("another account that stops being read is told at the next check, and so is its return", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* realLoss() {
      const { sample, send } = yield* connect;
      for (let i = 0; i < 5; i += 1) {
        yield* sample(i, paid, serving);
        yield* send;
      }
      assert.equal(messages.length, 1);
      yield* sample(5, paid, unread);
      yield* send;
      assert.equal(yield* isHealthy, false);
      assert.deepEqual(yield* kinds, [
        ["paid_usage", "warning"],
        ["readings", "critical"],
      ]);
      assert.equal(messages.length, 2);
      assert.match(messages[1] ?? "", /^CRITICAL · codex · opened\. Readings/u);
      for (const i of [6, 7, 8]) {
        yield* sample(i, paid, serving);
        yield* send;
        assert.equal(yield* isHealthy, true);
      }
      assert.match(messages[2] ?? "", /^RECOVERED · codex .*Readings current/u);
      assert.equal(messages.length, 3);
      assert.deepEqual(yield* kinds, [["paid_usage", "warning"]]);
    }).pipe(Effect.provide(client))
  );
});

test("the account's own reading that fails is told as fast, and does not pass for its return", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* ownLoss() {
      const { sample, send } = yield* connect;
      for (let i = 0; i < 3; i += 1) {
        yield* sample(i, paid, serving);
        yield* send;
      }
      for (let i = 3; i < 8; i += 1) {
        yield* sample(i, unread, serving);
        yield* send;
        assert.equal(yield* isHealthy, false);
      }
      assert.deepEqual(yield* kinds, [
        ["paid_usage", "warning"],
        ["readings", "critical"],
      ]);
      for (let i = 8; i < 13; i += 1) {
        yield* sample(i, paid, serving);
        yield* send;
        assert.equal(yield* isHealthy, true);
      }
      assert.deepEqual(yield* kinds, [["paid_usage", "warning"]]);
      assert.deepEqual(
        messages.map((text) => text.split(".")[0]),
        [
          "WARNING · codex · opened",
          "CRITICAL · codex · opened",
          "RECOVERED · codex · recovered",
        ]
      );
    }).pipe(Effect.provide(client))
  );
});

const others = [
  ["no other account", false],
  ["the other one out for the same reason", paid],
  ["the other one signed out by an administrator", withdrawn],
  ["the other one without a sign-in", { status: "disconnected" }],
] as const;
test.each(others)(
  "a provider nobody can use is told once in plain words, and its return: %s",
  async (name, other) => {
    const { client, connect, messages } = await fixture();
    await Effect.runPromise(
      Effect.gen(function* outage() {
        const { sample, send } = yield* connect;
        const all = messages.filter.bind(messages);
        const outages = () => all((text) => text.includes("Nobody can use"));
        for (const i of [0, 1, 2, 361, 1441]) {
          yield* sample(i, paid, other);
          yield* send;
          yield* send;
          yield* send;
          // The readings are fine. A lost sign-in is a fault of its own.
          assert.equal(
            yield* isHealthy,
            name !== "the other one without a sign-in"
          );
        }
        assert.equal(outages().length, 1);
        assert.match(
          outages()[0] ?? "",
          /^CRITICAL · codex · opened\. Nobody can use codex now\. .*would be paid\. Use the credits up elsewhere.*https:\/\/example\.org\/sign-in/u
        );
        // Without a reading nobody can say that it is over.
        yield* sample(1442, unread, other);
        yield* sample(1443, unread, other);
        yield* sample(1444, unread, other);
        assert.ok(
          (yield* kinds).some(
            ([kind, severity]) =>
              kind === "paid_usage" && severity === "critical"
          )
        );
        for (const i of [1445, 1446, 1447, 1448]) {
          yield* sample(i, serving, other);
          yield* send;
          yield* send;
          yield* send;
        }
        assert.equal(outages().length, 1);
        assert.equal(
          all((text) => text.includes("An account serves again.")).length,
          1
        );
        assert.ok(
          !(yield* kinds).some(([, severity]) => severity === "critical") ||
            name === "the other one without a sign-in"
        );
      }).pipe(Effect.provide(client))
    );
  }
);

const count = (texts: readonly string[], words: string) =>
  texts.filter((text) => text.includes(words)).length;

test("an account that comes back used up is no all-clear for its provider", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* usedUp() {
      const { sample, send } = yield* connect;
      const empty = { status: "connected", remaining: 0 };
      for (let i = 0; i < 3; i += 1) {
        yield* sample(i, paid, paid);
        yield* send;
        yield* send;
        yield* send;
      }
      assert.equal(count(messages, "Nobody can use"), 1);
      for (let i = 3; i < 8; i += 1) {
        yield* sample(i, paid, empty);
        yield* send;
        yield* send;
      }
      assert.equal(count(messages, "used again, as far as its plan goes"), 1);
      assert.equal(count(messages, "serves again"), 0);
      for (let i = 8; i < 12; i += 1) {
        yield* sample(i, paid, serving);
        yield* send;
        yield* send;
      }
      assert.equal(count(messages, "An account serves again."), 1);
      const open = yield* kinds;
      assert.deepEqual(
        open.filter(([kind]) => kind === "paid_usage"),
        [["paid_usage", "warning"]]
      );
    }).pipe(Effect.provide(client))
  );
});

test("what began before anybody could be told is told once delivery is set up", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* laterDelivery() {
      const { sample, send, config } = yield* connect;
      const { delivery } = config;
      config.delivery = null;
      yield* sample(0, paid);
      yield* sample(1, paid);
      yield* sample(2, paid);
      assert.equal((yield* openIncidents).length, 2);
      config.delivery = delivery;
      for (let i = 3; i < 8; i += 1) {
        yield* sample(i, paid);
        yield* send;
        yield* send;
      }
      assert.equal(messages.length, 2);
      assert.equal(count(messages, "Nobody can use codex now"), 1);
      assert.equal(count(messages, "is left out on purpose"), 1);
    }).pipe(Effect.provide(client))
  );
});

test("without a list of the slots the notice says where to look", async () => {
  const { client, connect, messages } = await fixture();
  writeFileSync(roster, "[]");
  onTestFinished(() => {
    writeFileSync(roster, names);
  });
  await Effect.runPromise(
    Effect.gen(function* unnamed() {
      const { sample, send } = yield* connect;
      yield* sample(0, paid, serving);
      yield* sample(1, paid, serving);
      // The week's digest goes first.
      yield* send;
      yield* send;
      assert.equal(messages.length, 1);
      assert.match(
        messages[0] ?? "",
        /opened\. A slot is left out on purpose\..*"leftOut" in the operator report says which one\./u
      );
      assert.doesNotMatch(messages[0] ?? "", /private-slot/u);
    }).pipe(Effect.provide(client))
  );
});

test("a real loss is told beside a provider that nobody can use, and when captures stop", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* lastOne() {
      const { sample, config } = yield* connect;
      yield* sample(0, paid);
      yield* sample(1, paid);
      assert.equal(yield* isHealthy, true);
      yield* sample(2, unread);
      assert.equal(yield* isHealthy, false);
      assert.ok((yield* kinds).some(([kind]) => kind === "readings"));
      yield* sample(3, paid);
      assert.equal(yield* isHealthy, true);
      yield* tick(config, time(4) + 45_000);
      assert.equal(yield* isHealthy, true);
      yield* tick(config, time(5) + 15_000);
      assert.equal(yield* isHealthy, false);
      assert.ok((yield* kinds).some(([kind]) => kind === "heartbeat"));
    }).pipe(Effect.provide(client))
  );
});

test.each([
  ["signs the account out", withdrawn],
  ["takes it from the pool", null],
] as const)(
  "an administrator who %s ends it without a message",
  async (_name, state) => {
    const { client, connect, messages } = await fixture();
    await Effect.runPromise(
      Effect.gen(function* removed() {
        const { sample, send } = yield* connect;
        yield* sample(0, paid, serving);
        yield* sample(1, paid, serving);
        yield* send;
        yield* sample(2, state, serving);
        yield* sample(1442, state, serving);
        yield* send;
        assert.deepEqual(yield* openIncidents, []);
        assert.equal(messages.length, 1);
      }).pipe(Effect.provide(client))
    );
  }
);

test("a pool that was stopped for days does not tell it again", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* weekend() {
      const { sample, send } = yield* connect;
      yield* sample(0, paid, serving);
      yield* sample(1, paid, serving);
      yield* send;
      // The first capture after a start can come before any reading.
      yield* sample(4000, unread, serving);
      yield* sample(4001, paid, serving);
      yield* sample(4002, paid, serving);
      yield* sample(4003, paid, serving);
      yield* send;
      yield* send;
      yield* send;
      assert.equal(
        messages.filter((text) => text.includes("left out")).length,
        1
      );
      assert.deepEqual(yield* kinds, [["paid_usage", "warning"]]);
    }).pipe(Effect.provide(client))
  );
});

const lastMinute = status.at(-1)?.at ?? 0;
const alpha = (
  change: (route: RouteReading, at: number) => RouteReading
): readonly Reading[] =>
  status.map((row) => ({
    ...row,
    routes: row.routes.map((r) =>
      r.account === "alpha-account-canary-0" ? change(r, row.at) : r
    ),
  }));
const leftOut = (observed: (at: number) => number) =>
  alpha((r, at) => ({
    ...r,
    connected: false,
    healthy: false,
    observedAt: observed(at),
    windows: [],
    hold: { kind: paidUsage },
  }));

test("a shortage of the accounts that serve is forecast as if the one left out were not there", () => {
  const without = status.map((row) => ({
    ...row,
    routes: row.routes.filter((r) => r.account !== "alpha-account-canary-0"),
  }));
  const out = forecast(
    "alpha",
    leftOut((at) => at),
    lastMinute
  );
  const { paid: _all, withdrawn: some, ...rest } = out;
  const { paid: _some, ...absent } = forecast("alpha", without, lastMinute);
  assert.equal(some, "some");
  assert.notEqual(rest.state, "learning");
  assert.notEqual(rest.exhaustionAt, null);
  assert.deepEqual(rest, absent);
});

test("an answer that gets too old before the check makes the readings stale, like an old balance", () => {
  const minute = 60_000;
  const paidAt = (age: number) =>
    forecast(
      "alpha",
      leftOut((at) => at - age),
      lastMinute + minute
    ).state;
  const balanceAt = (age: number) =>
    forecast(
      "alpha",
      alpha((r, at) => ({
        ...r,
        observedAt: at - age,
        windows: r.windows.map((w) => ({ ...w, observedAt: at - age })),
      })),
      lastMinute + minute
    ).state;
  for (const age of [0, minute - 1]) {
    assert.notEqual(paidAt(age), "stale");
    assert.notEqual(balanceAt(age), "stale");
  }
  assert.equal(paidAt(minute), "stale");
  assert.equal(balanceAt(minute), "stale");
});

test("an interrupted renewal and a silent writer are told as without it", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* writer() {
      const { sample } = yield* connect;
      const lost = held("e".repeat(64));
      yield* sample(0, { ...paid, ...lost, status: "unavailable" }, serving);
      assert.deepEqual(yield* kinds, [["disconnected", "critical"]]);
      yield* sample(1, paid, serving);
      yield* sample(2, paid, unread);
      assert.ok((yield* kinds).some(([kind]) => kind === "readings"));
      yield* sample(3, unknown, serving);
      const [last] = yield* readings(time(3), time(3));
      assert.equal(last?.routes[0]?.unavailable, true);
    }).pipe(Effect.provide(client))
  );
});

test("only an answer as young as a balance has to be leaves an account out", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* oldAnswer() {
      yield* connect;
      const maxAge = 60_000;
      const record = (i: number, age: number) =>
        Effect.gen(function* store() {
          const at = time(i);
          const observedAt = at - age;
          yield* timed(
            at,
            capture(
              [{ ...route(at), healthy: false, observedAt: 0, windows: [] }],
              { charges: [], streams: [] },
              [{ ...slot, ...paid, method: "loopback", observedAt }],
              "regular",
              undefined,
              undefined,
              (row, now) => row.observedAt > 0 && now - row.observedAt <= maxAge
            )
          );
          const [minute] = yield* readings(at, at);
          return minute?.routes[0];
        });
      const young = yield* record(0, maxAge);
      assert.deepEqual(young?.hold, { kind: "paid_usage" });
      assert.equal(young?.unavailable, undefined);
      assert.equal(young?.observedAt, start - maxAge);
      const old = yield* record(1, maxAge + 1);
      assert.equal(old?.hold, undefined);
      assert.equal(old?.unavailable, true);
    }).pipe(Effect.provide(client))
  );
});

test("the page says that a provider has such an account, never which", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* page() {
      const { sample } = yield* connect;
      yield* sample(0, paid, serving);
      yield* sample(1, paid, serving);
      const view = pageStatus(yield* timed(time(1), readPageStatus()));
      const [row] = view.providers;
      assert.equal(row?.provider, provider);
      assert.equal(row?.paidUsage, true);
      assert.equal(row?.adminDisconnected, undefined);
      assert.equal(row?.healthy, 1);
      assert.equal(row?.paid, 2);
      assert.deepEqual(view.incidents, []);
      assert.doesNotMatch(JSON.stringify(view), /private-slot|peer/u);
      const sql = yield* SqlClient.SqlClient;
      const stored = yield* sql<{
        payload: string;
      }>`SELECT payload FROM watch_outbox`;
      assert.doesNotMatch(JSON.stringify(stored), /private-slot|paid_usage/u);
    }).pipe(Effect.provide(client))
  );
});
