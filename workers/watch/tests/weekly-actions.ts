import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { release } from "iii-effect-adapters/generation";

import { digestActions } from "../src/delivery.ts";
import { authorized, deliveryFailed, settle } from "../src/dispatch.ts";
import { setup } from "../src/monitor.ts";
import { claim } from "../src/outbox.ts";
import { pageStatus } from "../src/page-status.ts";
import { readGauges, readPageStatus, readProject } from "../src/queries.ts";
import { directory, tick, timed } from "./support/monitor-history.ts";
import {
  ageReceipts,
  connection,
  day,
  held,
  monday,
  provider,
} from "./support/weekly-monitor.ts";

export { bootstrap } from "./support/weekly-monitor.ts";

export const weeklyActions = Effect.gen(function* repeatedWeeks() {
  const first = yield* connection;
  const opening = monday - 2 * day;
  yield* first.sample(opening);
  yield* first.send(opening);
  yield* first.send(opening);
  assert.equal(
    first.messages.filter((text) => text.includes("was interrupted")).length,
    1
  );
  yield* release(first.token);
  const next = yield* connection;
  yield* next.sample(opening + day, held, 1, "paused");
  yield* ageReceipts;
  for (const age of [2, 9, 16]) {
    const at = opening + age * day;
    yield* next.sample(at);
    yield* tick(next.config, at + 15_000);
    yield* next.send(at);
    yield* next.send(at);
    const text = next.messages.at(-1) ?? "";
    assert.match(text, /Service checks for week/u);
    assert.match(text, /Still needs action/u);
    assert.ok(text.includes(`open ${age} days`));
    assert.equal(
      text.match(/Disconnect it with pools admin disconnect/gu)?.length,
      1
    );
  }
  assert.equal(next.messages.length, 3);
  const now = monday + 14 * day + 17_000;
  const page = pageStatus(yield* timed(now, readPageStatus()));
  assert.deepEqual(page.incidents, [
    {
      kind: "disconnected",
      provider,
      severity: "critical",
      openedAt: null,
      updatedAt: null,
    },
  ]);
  const gauges = yield* timed(now, readGauges);
  const forecast = yield* timed(now, readProject({ teamSizes: [] }));
  assert.doesNotMatch(
    JSON.stringify({ page, gauges, forecast }),
    /Still needs action|private-slot|Reconcile|interrupted|pools admin|sign-in|occurrence|a{64}/iu
  );
  const [message] = next.messages;
  assert.match(
    message ?? "",
    /^INFO · Service checks for week starting 2035-01-01\nexample: disconnect observed, coverage unknown\nStill needs action:\nexample · Slot disconnected · open 2 days\. Credential renewal was interrupted\. Disconnect it with pools admin disconnect, then sign in again\.\nSee "accountsOut" in the operator report for which account\.\nSign in: https:\/\/example\.org\/sign-in\nOn-call: Operations · Runbook: https:\/\/example\.org\/runbook\nEvent [a-f0-9-]{36}$/u
  );
  assert.doesNotMatch(
    next.messages.join("\n"),
    /private-|other-model|occurrence|signal_key|[a-f0-9]{64}|streams|requests|balance|budget|failures|reserve|capacity|tokens|usage|member/iu
  );
  yield* release(next.token);
});

export const afterRestore = Effect.gen(function* restored() {
  const watch = yield* connection;
  const last = monday + 14 * day;
  yield* watch.sample(last + 60_000);
  yield* watch.send(last + 60_000);
  assert.deepEqual(watch.attempts, []);
  const fresh = last + day;
  const replacement = {
    ...held,
    hold: { ...held.hold, occurrence: "b".repeat(64) },
  };
  yield* watch.sample(fresh, replacement);
  yield* watch.send(fresh);
  assert.match(
    watch.messages[0] ?? "",
    /Disconnect it with pools admin disconnect/u
  );
  yield* ageReceipts;
  yield* watch.sample(last + 7 * day, replacement);
  yield* watch.send(last + 7 * day);
  assert.match(watch.messages[1] ?? "", /Still needs action/u);
  assert.equal(watch.messages.length, 2);
  yield* release(watch.token);
});

export const retryActions = Effect.gen(function* retry() {
  const sql = yield* SqlClient.SqlClient;
  const watch = yield* connection;
  const replacement = {
    ...held,
    hold: { ...held.hold, occurrence: "b".repeat(64) },
  };
  const start = monday + 28 * day;
  for (const [index, result] of (["refused", "lost"] as const).entries()) {
    const at = start + index * 7 * day;
    yield* watch.sample(at, replacement);
    yield* watch.send(at, result);
    const attempted = watch.attempts.at(-1) ?? "";
    assert.match(attempted, /Still needs action/u);
    assert.equal(yield* deliveryFailed, true);
    yield* watch.send(at);
    assert.equal(watch.attempts.length, index * 2 + 1);
    const pending = yield* sql`UPDATE watch_outbox SET available_at=0
      WHERE status='pending' AND kind='digest' AND available_at=failed_at+30000
      RETURNING delivery_id`;
    assert.equal(pending.length, 1);
    yield* setup(watch.config);
    yield* watch.send(at);
    assert.equal(watch.attempts.at(-1), attempted);
    assert.equal(yield* deliveryFailed, false);
    assert.equal(
      watch.messages.filter((text) => text === attempted).length,
      result === "lost" ? 2 : 1
    );
    yield* watch.send(at);
    assert.equal(watch.attempts.length, (index + 1) * 2);
  }
  yield* release(watch.token);
});

export const changedActions = Effect.gen(function* changed() {
  const watch = yield* connection;
  const start = monday + 42 * day;
  const replacement = {
    ...held,
    hold: { ...held.hold, occurrence: "b".repeat(64) },
  };
  yield* watch.sample(start, replacement);
  yield* watch.sample(start + 3 * day, { status: "disconnected" });
  yield* watch.send(start + 3 * day);
  assert.match(
    watch.messages[0] ?? "",
    /Still needs action:.*\n.*Sign in again\./u
  );
  assert.doesNotMatch(watch.messages[0] ?? "", /reconcil/iu);
  const connected = { status: "connected" };
  yield* watch.sample(start + 6 * day, connected);
  yield* watch.sample(start + 7 * day, connected);
  yield* watch.send(start + 7 * day);
  assert.match(watch.messages[1] ?? "", /disconnect observed/u);
  assert.doesNotMatch(watch.messages[1] ?? "", /Still needs action/u);
  yield* watch.sample(start + 8 * day, replacement);
  yield* watch.sample(start + 14 * day, replacement);
  yield* watch.sample(start + 21 * day, replacement);
  yield* watch.send(start + 21 * day);
  assert.doesNotMatch(watch.messages[2] ?? "", /Still needs action/u);
  yield* watch.send(start + 21 * day);
  assert.match(watch.messages[3] ?? "", /Still needs action/u);
  const withdrawn = {
    status: "unavailable",
    hold: { kind: "admin_disconnected" },
  };
  yield* watch.sample(start + 28 * day, replacement);
  yield* watch.sample(start + 29 * day, withdrawn);
  yield* watch.send(start + 29 * day);
  yield* watch.sample(start + 35 * day, withdrawn);
  yield* watch.send(start + 35 * day);
  yield* watch.send(start + 35 * day);
  assert.equal(watch.messages.length, 6);
  for (const message of watch.messages.slice(4)) {
    assert.match(message, /Service checks for week/u);
    assert.doesNotMatch(message, /Still needs action|Reconcile|Sign in/u);
  }
  yield* release(watch.token);
});

export const boundedActions = Effect.gen(function* bounded() {
  const watch = yield* connection;
  const at = monday + 84 * day;
  const fresh = { ...held, hold: { ...held.hold, occurrence: "c".repeat(64) } };
  const roster = path.join(directory, "roster");
  writeFileSync(
    roster,
    JSON.stringify(["peer-0", "private-slot", "unrelated"]),
    { flag: "wx", mode: 0o600 }
  );
  process.env.POOL_WATCH_ROSTER_FILE = roster;
  yield* watch.sample(at - 3 * day, fresh);
  yield* watch.send(at - 3 * day);
  yield* watch.send(at - 3 * day);
  yield* watch.sample(at - day, fresh, 11);
  for (let index = 0; index < 10; index += 1) {
    yield* watch.send(at - day);
  }
  yield* ageReceipts;
  yield* watch.sample(at, fresh, 11);
  yield* watch.sample(at + 20_000, { status: "connected" }, 1, "extra");
  yield* watch.send(at + 20_000);
  const text = watch.messages.at(-1) ?? "";
  assert.match(
    text,
    /Still needs action:\nexample · Slot private-slot disconnected · open 3 days/u
  );
  assert.equal(
    text.match(/Disconnect it with pools admin disconnect/gu)?.length,
    8
  );
  assert.match(text, /and 3 more, see administrator status/u);
  assert.doesNotMatch(text, /unrelated|peer-[1-9]|[a-f0-9]{64}/u);
  // Some of those shown are not in the list of slots.
  assert.equal(text.match(/accountsOut/gu)?.length, 1);
  const later = at + 7 * day;
  yield* watch.sample(later, fresh);
  yield* watch.send(later + 120_000);
  assert.match(watch.messages.at(-1) ?? "", /Service checks for week/u);
  assert.doesNotMatch(watch.messages.at(-1) ?? "", /Still needs action/u);
  const missing = {
    status: "unavailable",
    unavailableReason: "writer_unconfirmed",
  };
  yield* watch.sample(later + 7 * day, missing);
  yield* watch.send(later + 7 * day);
  assert.match(watch.messages.at(-1) ?? "", /Service checks for week/u);
  assert.doesNotMatch(watch.messages.at(-1) ?? "", /Still needs action/u);
  const newest = {
    ...held,
    hold: { ...held.hold, occurrence: "d".repeat(64) },
  };
  yield* watch.sample(later + 8 * day, newest, 1, "paused");
  yield* watch.sample(later + 14 * day, { status: "disconnected" });
  yield* watch.send(later + 14 * day);
  assert.match(watch.messages.at(-1) ?? "", /Service checks for week/u);
  assert.doesNotMatch(watch.messages.at(-1) ?? "", /Still needs action/u);
  yield* watch.sample(later + 15 * day, newest);
  yield* watch.send(later + 15 * day);
  assert.match(
    watch.messages.at(-1) ?? "",
    /Disconnect it with pools admin disconnect/u
  );
  // The only one shown has its name.
  assert.doesNotMatch(watch.messages.at(-1) ?? "", /accountsOut/u);
  yield* watch.sample(later + 21 * day, newest);
  yield* watch.send(later + 21 * day);
  assert.match(watch.messages.at(-1) ?? "", /Service checks for week/u);
  assert.doesNotMatch(watch.messages.at(-1) ?? "", /Still needs action/u);
  yield* ageReceipts;
  yield* watch.sample(later + 28 * day, newest);
  yield* watch.send(later + 28 * day);
  assert.match(watch.messages.at(-1) ?? "", /Still needs action/u);
  const race = later + 35 * day;
  const empty = yield* timed(race, digestActions(watch.config.delivery));
  assert.equal(empty.current.actions.length, 0);
  yield* watch.sample(race, newest);
  const sql = yield* SqlClient.SqlClient;
  const [clock] = yield* sql<{
    now: number;
  }>`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now`;
  assert.ok(clock);
  const item = yield* sql.withTransaction(
    claim({
      now: clock.now,
      owner: "sender",
      notices: true,
      leaseMs: 30_000,
    })
  );
  assert.ok(item);
  assert.equal(item.kind, "digest");
  const current = yield* timed(
    race + 16_000,
    digestActions(watch.config.delivery)
  );
  assert.equal(current.current.actions.length, 1);
  const accepts = (snapshot: typeof current) =>
    timed(race + 30_000, authorized(watch.token, item, snapshot));
  assert.equal(yield* accepts(empty), false);
  yield* watch.sample(race + 20_000, newest, 1, "extra");
  assert.equal(yield* accepts(current), true);
  const incident = current.incidents.find((row) =>
    row.dedupe_key.endsWith(newest.hold.occurrence)
  );
  assert.ok(incident);
  yield* sql`UPDATE watch_incidents SET state='closed' WHERE incident_id=${incident.incident_id}`;
  assert.equal(yield* accepts(current), false);
  yield* sql`UPDATE watch_incidents SET state='open' WHERE incident_id=${incident.incident_id}`;
  assert.equal(yield* accepts(current), true);
  yield* watch.sample(race + 60_000, { status: "connected" });
  assert.equal(yield* accepts(current), false);
  yield* settle(watch.token, item, { kind: "failed", failure: "transient" });
  yield* sql`UPDATE watch_outbox SET available_at=0 WHERE delivery_id=${item.eventId}`;
  yield* watch.send(race + 60_000);
  const retried = watch.messages.at(-1) ?? "";
  assert.ok(retried.includes(item.eventId));
  assert.doesNotMatch(retried, /Still needs action/u);
  yield* release(watch.token);
});
