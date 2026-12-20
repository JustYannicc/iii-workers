import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { identity } from "../src/alert-event.ts";
import type { Change } from "../src/contracts.ts";
import {
  added,
  city,
  club,
  deliver,
  enabled,
  event,
  hall,
  worker,
} from "./alert-worker.ts";

const updates = { ...enabled, updates: true };
const look = (hour: number) => new Date(hour * 3_600_000).toISOString();
const move = (
  place: string,
  hour: number,
  source: Change["source"] = club
): Change => ({
  ...added({ place }),
  before: event,
  fields: ["place"],
  kind: "event.changed",
  seen_at: look(hour),
  source,
});

test.each([city, hall])(
  "cal-Club wins a tie with $id in either order",
  async (other) => {
    const winner = move("Room A", 1, club);
    const loser = move("Room B", 1, other);
    const first = worker(updates);
    await first.run(Effect.forEach([added(), winner, loser], deliver));
    assert.equal(first.notices.length, 2);
    assert.match(JSON.stringify(first.events), /"outcome":"stale"/u);

    const last = worker(updates);
    await last.run(Effect.forEach([added(), loser, winner, loser], deliver));
    assert.deepEqual(
      last.notices.map((notice) => notice.body),
      [
        `${event.start_at} · Main Hall`,
        `${event.start_at} · Room B`,
        `${event.start_at} · Room A`,
      ]
    );
  }
);

test("an update can share the addition's look but cannot predate it", async () => {
  const { run, notices, events } = worker(updates);
  await run(
    Effect.forEach(
      [
        { ...added(), seen_at: look(2) },
        move("Older", 1),
        move("Same look", 2),
      ],
      deliver
    )
  );
  assert.match(JSON.stringify(events), /"outcome":"stale"/u);
  assert.equal(notices.length, 2);
  assert.match(notices[1]?.body ?? "", /Same look/u);
});

test("a released addition allows a retry but blocks an older copy", async () => {
  const { run, mode, notices, events } = worker();
  const latest = { ...added(), seen_at: look(2) };
  mode.refuse = "nowhere";
  await run(deliver(latest));
  mode.refuse = undefined;
  await run(deliver({ ...added(), source: city, seen_at: look(1) }));
  assert.deepEqual(notices, []);
  assert.match(JSON.stringify(events), /"outcome":"stale"/u);
  await run(deliver(latest));
  assert.equal(notices.length, 1);
});

test.each(["refusal", "settings change"] as const)(
  "an update released after a %s keeps its look but spends no slot",
  async (reason) => {
    const { run, mode, current, history, notices, events } = worker({
      ...updates,
      mostPerDay: 2,
    });
    await run(deliver(added()));
    const saved = current.alerts;
    if (reason === "refusal") {
      mode.refuse = "nowhere";
    } else {
      mode.afterSwap = () => {
        current.alerts = { ...saved, on: false };
      };
    }
    await run(deliver(move("New", 2)));
    mode.refuse = undefined;
    mode.afterSwap = (): void => undefined;
    current.alerts = saved;
    await run(deliver(move("Old", 1, city)));
    assert.match(JSON.stringify(events), /"outcome":"stale"/u);
    assert.deepEqual(history()[1], { status: "released", at: null });
    await run(deliver(move("New", 3)));
    assert.equal(notices.length, 2);
    assert.match(notices[1]?.body ?? "", /New/u);
  }
);

test("a capped move still blocks an older move and its own replay after the slot opens", async () => {
  const { run, notices, events } = worker({ ...updates, mostPerDay: 1 });
  await run(
    Effect.gen(function* replay() {
      yield* deliver(added());
      yield* TestClock.adjust("2 hours");
      yield* deliver(move("Capped", 2));
      yield* TestClock.adjust("22 hours");
      yield* deliver(move("Older", 1));
      yield* deliver(move("Capped", 2));
    })
  );
  assert.equal(notices.length, 1);
  assert.equal(JSON.stringify(events).match(/"outcome":"stale"/gu)?.length, 2);
});

test("an unreadable update look cannot send or even prune the history", async () => {
  const { run, notices, calls, events } = worker(updates);
  await run(
    Effect.gen(function* unreadable() {
      yield* deliver(added());
      yield* TestClock.adjust("1 day");
      calls.length = 0;
      yield* deliver({ ...move("Invalid", 1), seen_at: "unknown" });
    })
  );
  assert.match(JSON.stringify(events), /"outcome":"stale"/u);
  assert.equal(notices.length, 1);
  assert.ok(!calls.includes("luma::state::compare-and-set"));
});

test("an update stored before sources were kept still wins a tie in its look", async () => {
  const { run, seed, notices, events } = worker(updates);
  const announced = added();
  seed([
    {
      ...identity(announced),
      expires: 9e12,
      at: null,
      seen: 0,
      status: "sent",
    },
    {
      ...identity(move("Room A", 1, club)),
      expires: 9e12,
      at: null,
      seen: 3_600_000,
      status: "capped",
    },
  ]);
  await run(deliver(move("Room B", 1, city)));
  assert.deepEqual(notices, []);
  assert.match(JSON.stringify(events), /"outcome":"stale"/u);
});
