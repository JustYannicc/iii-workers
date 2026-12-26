import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { identity } from "../src/alert-event.ts";
import { sweepAlerts } from "../src/alert-state.ts";
import { alert } from "../src/contracts.ts";
import type { Change } from "../src/contracts.ts";
import {
  added,
  city,
  club,
  deliver,
  enabled,
  event,
  worker,
} from "./alert-worker.ts";

const moved: Change = {
  ...added({ start_at: "1970-01-04T12:00:00.000Z" }),
  kind: "event.changed",
  before: event,
  fields: ["time"],
};

test.each([
  {},
  { on: true },
  { interests: ["AI"] },
  { on: true, interests: ["  "] },
])(
  "defaults and empty interests stop before any watch or history read (%j)",
  async (config) => {
    const { calls, run, notices } = worker(config);
    await run(deliver(added()));
    assert.ok(calls.includes("observing"));
    assert.ok(!calls.some((id) => id.includes("state::")));
    assert.deepEqual(notices, []);
  }
);

test("turning off during the durable reservation prevents the send", async () => {
  const { run, mode, current, notices, history } = worker();
  mode.afterSwap = () => {
    current.alerts = { ...current.alerts, on: false };
  };
  await run(deliver(added()));
  assert.deepEqual(notices, []);
  assert.deepEqual(history(), [{ status: "released", at: null }]);
});

test("Unicode words and whole phrases match within a single public field", async () => {
  const { run, notices } = worker({
    on: true,
    interests: ["AI", "Data science", "café"],
  });
  await run(
    Effect.forEach(
      [
        { name: "Paid in Haiti" },
        { name: "ÉclairAI" },
        { name: "Data", place: "Science" },
        { name: "Data and science" },
        { name: "Data sciences" },
        { name: "About ai!" },
        { name: "Talk", place: "DATA Science Lab" },
        { name: "CAFÉ" },
      ],
      (patch, i) => deliver(added({ ...patch, id: `evt-T${i}` }))
    )
  );
  assert.deepEqual(
    notices.map((n) => n.title),
    ["Luma · About ai!", "Luma · Talk", "Luma · CAFÉ"]
  );
});

test("only the observer, public watched feeds and allowed kinds qualify", async () => {
  const { run, notices, current } = worker({ ...enabled, sources: [city.id] });
  await run(
    Effect.gen(function* sources() {
      yield* call(alert, { input: { ...added(), source: city } });
      yield* deliver(added());
      for (const kind of ["mine", "hosted", "event"] as const) {
        yield* deliver({ ...added(), source: { ...city, kind } });
      }
      for (const kind of [
        "event.left",
        "event.canceled",
        "spot.freed",
      ] as const) {
        yield* deliver({ ...added(), source: city, kind });
      }
      yield* deliver({ ...added(), source: city, account: "private" });
      assert.deepEqual(notices, []);
      yield* deliver({ ...added(), source: city });
      current.alerts = { ...current.alerts, sources: [] };
      for (const id of ["evt-Other", "cal-Unwatched"]) {
        yield* deliver({
          ...added({ id: "evt-Skip" }),
          source: { ...club, id },
        });
      }
      yield* deliver(added({ id: "evt-New" }));
    })
  );
  assert.equal(notices.length, 2);
});

test("duplicate raises and cross-feed ids, iCal UIDs and links collapse, opaque ids stay scoped", async () => {
  const { run, notices } = worker();
  await run(
    Effect.gen(function* repeats() {
      yield* deliver(added());
      yield* deliver(added());
      yield* deliver({
        ...added({ id: `${event.id}@events.lu.ma` }),
        source: city,
      });
      yield* deliver(
        added({ id: "first", url: "https://lu.ma/meet?ref=feed" })
      );
      yield* deliver({
        ...added({ id: "second", url: "https://luma.com/meet/" }),
        source: city,
      });
      assert.equal(notices.length, 2);
      yield* deliver(added({ id: "opaque" }));
      yield* deliver({ ...added({ id: "opaque" }), source: city });
    })
  );
  assert.equal(notices.length, 4);
});

test("updates require an acknowledged addition and a new time or place", async () => {
  const { run, notices, current } = worker();
  await run(
    Effect.gen(function* updates() {
      yield* deliver(added());
      yield* deliver(moved);
      assert.equal(notices.length, 1);
      current.alerts = { ...current.alerts, updates: true };
      yield* deliver({ ...moved, event: { ...moved.event, id: "evt-Other" } });
      yield* deliver({ ...moved, fields: ["name"] });
      yield* deliver({ ...moved, event });
      assert.equal(notices.length, 1);
      yield* deliver(moved);
      yield* deliver({ ...moved, source: city });
      // A later look: one look raises one change per event.
      yield* deliver({
        ...moved,
        before: moved.event,
        fields: ["place"],
        event: { ...moved.event, place: "Room B" },
        seen_at: "1970-01-01T01:00:00.000Z",
      });
    })
  );
  assert.equal(notices.length, 3);
  assert.match(notices[1]?.body ?? "", /1970-01-04/u);
  assert.match(notices[2]?.body ?? "", /Room B/u);
});

test("the rolling cap drops excess events, including replays after rollover", async () => {
  const { run, notices, events, history } = worker({
    ...enabled,
    mostPerDay: 1,
  });
  const excess = added({ id: "evt-Excess" });
  await run(
    Effect.gen(function* rollover() {
      yield* deliver(added());
      yield* TestClock.adjust("23 hours");
      yield* deliver(excess);
      assert.equal(notices.length, 1);
      assert.match(JSON.stringify(events), /"dropped":1/u);
      yield* TestClock.adjust("1 hour");
      yield* deliver(excess);
      assert.equal(notices.length, 1);
      yield* deliver(added({ id: "evt-New" }));
    })
  );
  assert.equal(notices.length, 2);
  assert.equal(history().filter((row) => row.at !== null).length, 1);
});

test.each([added(), added({ id: "evt-Other" })])(
  "racing on empty state cannot double-send or overrun the cap ($event.id)",
  async (other) => {
    const { mode, run, notices } = worker({
      ...enabled,
      mostPerDay: other.event.id === event.id ? 10 : 1,
    });
    await run(
      Effect.gen(function* race() {
        const ready = yield* Deferred.make<boolean>();
        let reads = 0;
        mode.afterRead = () => {
          reads += 1;
          return Effect.asVoid(
            reads === 1 ? Deferred.await(ready) : Deferred.succeed(ready, true)
          );
        };
        yield* Effect.all([deliver(added()), deliver(other)], {
          concurrency: 2,
        });
      })
    );
    assert.equal(notices.length, 1);
  }
);

test("an ambiguous intent survives restart and does not authorize updates", async () => {
  const { mode, run, notices, history, events } = worker({
    ...enabled,
    updates: true,
  });
  mode.loseReply = true;
  await run(deliver(added()));
  assert.equal(history()[0]?.status, "intent");
  mode.loseReply = false;
  events.length = 0;
  await run(deliver(added()));
  assert.match(JSON.stringify(events), /ambiguous/u);
  await run(deliver(moved));
  assert.equal(notices.length, 1);
});

test("a state worker that does not confirm a flush cannot authorize a notification", async () => {
  const { mode, run, notices } = worker();
  mode.durable = false;
  await run(deliver(added()));
  assert.deepEqual(notices, []);
});

test("a sweep prunes receipts seven days after start even when alerts are off", async () => {
  const { run, current, history } = worker();
  await run(
    Effect.gen(function* pruning() {
      yield* deliver(added());
      current.alerts = { ...current.alerts, on: false };
      yield* TestClock.adjust("9 days");
      yield* sweepAlerts;
      assert.equal(history().length, 1);
      yield* TestClock.adjust("1 day");
      yield* sweepAlerts;
      assert.deepEqual(history(), []);
    })
  );
});

test("only public facts and a validated event link leave the worker", async () => {
  const { run, notices, events } = worker({
    on: true,
    interests: ["PRACTICAL ai", "personal phrase"],
  });
  await run(
    Effect.forEach(
      [
        "https://lu.ma/event/evt-X?private=yes#fragment",
        "https://luma.com.example.com/meet",
        "http://luma.com/meet",
        "https://luma.com@example.com/meet",
        "https://luma.com/settings",
        "https://luma.com/calendar/manage",
        "not a url",
      ],
      (url, i) =>
        deliver(
          added({
            id: `evt-Link${i}`,
            url,
            place: "Hall https://example.org/private",
          })
        )
    )
  );
  const deliveryId = notices[0]?.deliveryId;
  assert.ok(deliveryId !== undefined && /^[a-f0-9]{64}$/u.test(deliveryId));
  assert.deepEqual(notices[0], {
    deliveryId,
    title: "Luma · Practical AI",
    body: `${event.start_at} · Hall`,
    link: "https://luma.com/event/evt-X",
  });
  assert.equal(notices.length, 7);
  assert.ok(notices.slice(1).every((notice) => notice.link === undefined));
  assert.doesNotMatch(
    JSON.stringify({ notices, events }),
    /PRACTICAL ai|personal phrase|private|fragment/u
  );
});

test.each(["nowhere", "not_found", "invalid", "unsaid"] as const)(
  "notify answering that nothing was delivered (%s) gives the slot back and says why",
  async (refusal) => {
    const { mode, run, notices, history, events } = worker({
      ...enabled,
      mostPerDay: 1,
    });
    mode.refuse = refusal;
    await run(deliver(added()));
    assert.deepEqual(notices, []);
    assert.deepEqual(history(), [{ status: "released", at: null }]);
    const said = JSON.stringify(events);
    assert.match(said, /"outcome":"undelivered"/u);
    assert.match(
      said,
      {
        nowhere: /NowhereToTell/u,
        invalid: /NotificationLinkRefused/u,
        not_found: /CallFailed:function_not_found/u,
        unsaid: /CallFailed:caller_unanswered/u,
      }[refusal]
    );
    assert.doesNotMatch(said, /no own chat|not installed/u);
    mode.refuse = undefined;
    await run(deliver(added()));
    await run(deliver(added()));
    assert.equal(notices.length, 1, "neither the slot nor the key was spent");
  }
);

test("a refusal cannot release an intent from another look at the same reservation time", async () => {
  const { mode, run, seed, history, events } = worker();
  mode.refuse = "nowhere";
  mode.afterSwap = () => {
    mode.afterSwap = (): void => undefined;
    seed([
      { ...identity(added()), status: "intent", at: 0, seen: 1, expires: 9e12 },
    ]);
  };
  await run(deliver(added()));
  assert.deepEqual(history(), [{ status: "intent", at: 0 }]);
  assert.match(JSON.stringify(events), /"outcome":"undelivered_unrecorded"/u);
});

test("a refusal with an unconfirmed release reports undelivered_unrecorded", async () => {
  const { mode, run, events } = worker();
  mode.refuse = "nowhere";
  let swaps = 0;
  mode.afterSwap = () => {
    swaps += 1;
    mode.durable = swaps === 1;
  };
  await run(deliver(added()));
  assert.equal(swaps, 2);
  assert.match(JSON.stringify(events), /"outcome":"undelivered_unrecorded"/u);
});

test("a lost reply says what failed and keeps its intent", async () => {
  const { mode, run, history, events } = worker();
  mode.loseReply = true;
  await run(deliver(added()));
  assert.equal(history()[0]?.status, "intent");
  assert.match(JSON.stringify(events), /"failure":"CallFailed:TIMEOUT"/u);
  assert.doesNotMatch(JSON.stringify(events), /Lost reply/u);
});

test("a move back to an earlier time is told again, a redelivered older move is not", async () => {
  const { run, notices } = worker({ ...enabled, updates: true });
  const back: Change = {
    ...moved,
    before: moved.event,
    event,
    seen_at: "1970-01-01T02:00:00.000Z",
  };
  const again: Change = { ...moved, seen_at: "1970-01-01T03:00:00.000Z" };
  await run(
    Effect.gen(function* flips() {
      yield* deliver(added());
      yield* deliver(moved);
      yield* deliver(back);
      // The first move raised again after the second: no news.
      yield* deliver(moved);
      assert.equal(notices.length, 3);
      yield* deliver(again);
      yield* deliver({ ...again, source: city });
    })
  );
  assert.equal(notices.length, 4);
  assert.match(notices[3]?.body ?? "", /1970-01-04/u);
});

const receipt = (status: "sent" | "capped" | "released", n: number) => ({
  event: `seeded-${n}`,
  link: null,
  revision: "added",
  expires: 9e12,
  at: null,
  status,
});

test.each(["capped", "released"] as const)(
  "a full history makes room by dropping a %s receipt",
  async (status) => {
    const { seed, run, notices, history } = worker();
    seed(
      Array.from({ length: 4096 }, (_, n) =>
        receipt(n === 1 ? status : "sent", n)
      )
    );
    await run(deliver(added()));
    assert.equal(notices.length, 1);
    assert.equal(history().length, 4096);
    assert.ok(history().every((row) => row.status === "sent"));
  }
);

test("a full history never drops a sent receipt", async () => {
  const sent = worker();
  sent.seed(Array.from({ length: 4096 }, (_, n) => receipt("sent", n)));
  await sent.run(deliver(added()));
  assert.deepEqual(sent.notices, []);
  assert.match(JSON.stringify(sent.events), /"outcome":"full"/u);
});

const at = (hour: number) =>
  `1970-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
const move = (from: string, to: string, hour: number): Change => ({
  ...moved,
  before: { ...event, start_at: from },
  event: { ...event, start_at: to },
  seen_at: at(hour),
});
const DAY3 = "1970-01-03T12:00:00.000Z";
const DAY4 = "1970-01-04T12:00:00.000Z";
const DAY5 = "1970-01-05T12:00:00.000Z";

test("a late copy of an older move, from either feed, never leaves the person on a stale time", async () => {
  const { run, notices } = worker({ ...enabled, updates: true });
  await run(
    Effect.gen(function* lateCopies() {
      yield* deliver(added());
      yield* deliver(move(DAY3, DAY4, 1));
      yield* deliver(move(DAY4, DAY5, 3));
      // The Discover feed's look at 02:00 saw the first move only.
      yield* deliver({ ...move(DAY3, DAY4, 2), source: city });
    })
  );
  assert.deepEqual(
    notices.map((notice) => notice.body.slice(0, 10)),
    ["1970-01-03", "1970-01-04", "1970-01-05"]
  );
});

test("an older move arriving after a newer one is dropped", async () => {
  const { run, notices } = worker({ ...enabled, updates: true });
  await run(
    Effect.gen(function* outOfOrder() {
      yield* deliver(added());
      yield* deliver(move(DAY4, DAY5, 2));
      yield* deliver(move(DAY3, DAY4, 1));
    })
  );
  assert.deepEqual(
    notices.map((notice) => notice.body.slice(0, 10)),
    ["1970-01-03", "1970-01-05"]
  );
});

test("a capped move is not what was told: moving back to the told time is no news", async () => {
  const { run, notices } = worker({
    ...enabled,
    updates: true,
    mostPerDay: 2,
  });
  await run(
    Effect.gen(function* cappedThenBack() {
      yield* deliver(added());
      yield* deliver(move(DAY3, DAY4, 1));
      yield* TestClock.adjust("12 hours");
      yield* deliver(move(DAY4, DAY5, 13));
      yield* TestClock.adjust("13 hours");
      // Seen the next day, after the capped move: not stale, and not news either.
      yield* deliver({
        ...move(DAY5, DAY4, 2),
        seen_at: "1970-01-02T02:00:00.000Z",
      });
    })
  );
  assert.equal(notices.length, 2);
});
