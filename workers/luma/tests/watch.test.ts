// Changes as iii events: a first look only remembers; the next raises luma::on-change for each
// difference, from a watched calendar's feed, the hosted calendar's events and
// guests, and the person's own feed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { Sent } from "connect/testing";
import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { addWatch, check, listWatches, removeWatch } from "../src/contracts.ts";
import { SCOPE } from "../src/record.ts";
import { tick } from "../src/watch.ts";
import { event, guest, ics, inDays, luma, ok, text } from "./fixtures.ts";
import {
  beginEvent,
  following,
  pass,
  status,
  watchingWhile,
} from "./watch-worker.ts";

/** Everything Luma would answer, changed between looks by the test. */
const world = {
  club: [
    {
      end: "20990110T200000Z",
      id: "evt-Talk1",
      location: "Room 1",
      name: "Talk",
      start: "20990110T180000Z",
    },
  ],
  guests: [guest("ada", "pending_approval")],
  hosted: { ...event },
  mine: [
    {
      end: "20990301T200000Z",
      id: "evt-Mine1",
      name: "Mine",
      start: "20990301T180000Z",
    },
  ],
};

const answer = (sent: Sent) => {
  switch (sent.path) {
    case "/v1/calendars/events/list": {
      return ok({ entries: [world.hosted], has_more: false });
    }
    case "/v1/events/guests/list": {
      return ok({ entries: world.guests, has_more: false });
    }
    case "/ics/get": {
      return text(ics(world.mine));
    }
    default: {
      return { body: { message: `unexpected ${sent.path}` }, status: 500 };
    }
  }
};

test("watching: the first look remembers, the next raises what changed", async () => {
  const { raised, run } = luma(answer, {
    web: (url) =>
      url.includes("cal-Club1")
        ? { body: ics(world.club), status: 200 }
        : { body: "", status: 404 },
  });
  // One run, so every look shares one state worker, as on an engine.
  const result = await run(
    Effect.gen(function* watching() {
      yield* call(addWatch, { id: "cal-Club1", note: "the book club" });
      const again = yield* call(addWatch, { id: "cal-Club1" });
      assert.equal(again.watch.note, "the book club");

      const first = yield* call(check, {});
      assert.deepEqual(first.skipped, []);
      assert.deepEqual(first.first_look.toSorted(), [
        "calendar:cal-Club1",
        "hosted:work",
        "mine:work",
      ]);
      assert.equal(raised.length, 0);

      const [talk] = world.club;
      assert.ok(talk !== undefined);
      // Between looks: the club adds an event and moves its talk; the
      // hosted event moves, Ada is approved and Bob registers; the person registers for
      // one more.
      world.club = [
        { ...talk, location: "Room 2" },
        {
          end: "20990120T200000Z",
          id: "evt-Talk2",
          location: "Room 3",
          name: "Second talk",
          start: "20990120T180000Z",
        },
      ];
      world.hosted = { ...world.hosted, start_at: inDays(30, 1) };
      world.guests = [guest("ada", "approved"), guest("bob", "approved")];
      world.mine = [
        ...world.mine,
        {
          end: "20990401T200000Z",
          id: "evt-Mine2",
          name: "Another",
          start: "20990401T180000Z",
        },
      ];
      const second = yield* call(check, {});

      const listed = yield* call(listWatches, {});
      const removed = yield* call(removeWatch, { id: "cal-Club1" });
      return { listed, removed, second };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { listed, removed, second } = result.success;
  const seen = raised
    .slice(0, second.changes.length)
    .map(
      (c) =>
        `${c.source.kind}:${c.kind}:${c.event.id}${c.guest ? `:${c.guest.email}` : ""}`
    );
  assert.deepEqual(seen.toSorted(), [
    "calendar:event.added:evt-Talk2",
    "calendar:event.changed:evt-Talk1",
    "hosted:event.changed:evt-Meetup1",
    "hosted:guest.registered:evt-Meetup1:bob@example.com",
    "hosted:guest.updated:evt-Meetup1:ada@example.com",
    "mine:event.added:evt-Mine2",
  ]);
  const moved = raised.find(
    (c) => c.kind === "event.changed" && c.source.kind === "calendar"
  );
  assert.deepEqual(moved?.fields, ["place"]);
  assert.equal(moved?.before?.place, "Room 1");
  assert.equal(moved?.account, null);
  const approved = raised.find((c) => c.kind === "guest.updated");
  assert.equal(approved?.guest_before?.status, "pending_approval");
  assert.equal(approved?.account, "work");
  assert.equal(second.changes.length, 6);
  assert.deepEqual(
    listed.watches.map((w) => w.id),
    ["cal-Club1"]
  );
  assert.notEqual(listed.last_check, null);
  assert.ok(removed.removed);
  assert.equal(removed.watch?.note, "the book club");
});

test("a source that cannot be read is reported and the rest still looked at", async () => {
  const { run } = luma(answer, { web: () => "away" });
  const result = await run(
    call(addWatch, { id: "cal-Gone1" }).pipe(Effect.andThen(call(check, {})))
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.skipped[0]?.source, "calendar:cal-Gone1");
  assert.match(result.success.skipped[0]?.reason ?? "", /connection refused/u);
  assert.ok(result.success.checked.includes("hosted:work"));
});

test("a removed watch is forgotten; a feed that is down for a look is not", async () => {
  let feed = ics(world.club);
  const { raised, run } = luma(answer, {
    web: () => (feed === "away" ? "away" : { body: feed, status: 200 }),
  });
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(addWatch, { id: "cal-Down1" });
      yield* call(check, {});
      feed = "away";
      yield* call(check, {});
      feed = ics([
        ...world.club,
        {
          end: "20990301T200000Z",
          id: "evt-Back1",
          name: "Back",
          start: "20990301T180000Z",
        },
      ]);
      const back = yield* call(check, {});
      yield* call(removeWatch, { id: "cal-Down1" });
      yield* call(check, {});
      yield* call(addWatch, { id: "cal-Down1" });
      const again = yield* call(check, {});
      return { again, back };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.back.first_look.includes("calendar:cal-Down1"),
    false
  );
  assert.deepEqual(
    raised
      .filter((c) => c.source.kind === "calendar")
      .map((c) => `${c.kind}:${c.event.id}`),
    ["event.added:evt-Back1"]
  );
  assert.ok(result.success.again.first_look.includes("calendar:cal-Down1"));
});

test("a look reads the worker's clock: past the hosted event's end, its guests are no longer read", async () => {
  const later = Date.parse(event.end_at) + 60 * 60 * 1000;
  const { run, sent } = luma(answer, { now: later });
  const result = await run(call(check, {}));
  assert.ok(result._tag === "Success");
  assert.equal(
    sent.some((s) => s.path === "/v1/events/guests/list"),
    false
  );
  const { run: runNow, sent: sentNow } = luma(answer);
  await runNow(call(check, {}));
  assert.equal(
    sentNow.some((s) => s.path === "/v1/events/guests/list"),
    true
  );
});

test("a Discover watch raises public calendar changes without an account", async () => {
  const id = "discplace-City1";
  const talk = {
    end: "20990110T200000Z",
    id: "evt-City1",
    name: "Talk",
    start: "20990110T180000Z",
  };
  let body = ics([]);
  const { raised, worker } = watchingWhile((url) => {
    assert.equal(
      url,
      "https://api.lu.ma/ics/get?entity=discover&id=discplace-City1"
    );
    return body;
  });
  await Effect.runPromise(
    Effect.gen(function* looks() {
      const { watch } = yield* call(addWatch, { id });
      assert.equal(watch.kind, "calendar");
      const first = yield* call(check, {});
      assert.deepEqual(first.first_look, [`calendar:${id}`]);
      assert.equal(raised.length, 0);
      body = ics([talk]);
      yield* call(check, {});
      body = ics([{ ...talk, location: "Main Hall" }]);
      yield* call(check, {});
      body = ics([]);
      yield* call(check, {});
      const { removed } = yield* call(removeWatch, { id });
      assert.ok(removed);
    }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(
    raised.map((change) => change.kind),
    // Gone from a Discover page is only no longer listed there, never a cancellation.
    ["event.added", "event.changed", "event.left"]
  );
  for (const change of raised) {
    assert.deepEqual(change.source, { id, kind: "calendar" });
    assert.equal(change.account, null);
    assert.equal(change.event.id, talk.id);
  }
});

test("a raise that times out or is refused fails no look; the change is raised on a later one", async () => {
  const talk = {
    end: "20990110T200000Z",
    id: "evt-Talk9",
    location: "Room 1",
    name: "Talk",
    start: "20990110T180000Z",
  };
  let events = [talk];
  const { dispatched, failures, raised, worker } = watchingWhile(() =>
    ics(events)
  );
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* looks() {
        yield* call(addWatch, { id: "cal-Club2" });
        yield* call(check, {});
        events = [{ ...talk, location: "Room 9" }];
        failures.push("TIMEOUT", "FORBIDDEN");
        const timedOut = yield* call(check, {});
        const refused = yield* call(check, {});
        const again = yield* call(check, {});
        return { again, refused, timedOut };
      })
    ).pipe(Effect.provide(worker))
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { again, refused, timedOut } = result.success;
  assert.deepEqual(dispatched, ["remote", "remote", "remote"]);
  assert.equal(timedOut.changes.length, 0);
  assert.match(
    timedOut.skipped[0]?.reason ?? "",
    /not raised.*TIMEOUT: the engine did not take the event/u
  );
  assert.equal(refused.changes.length, 0);
  assert.match(
    refused.skipped[0]?.reason ?? "",
    /not raised.*FORBIDDEN: the engine did not take the event/u
  );
  assert.deepEqual(
    again.changes.map((change) => `${change.kind}:${change.event_id}`),
    ["event.changed:evt-Talk9"]
  );
  assert.deepEqual(
    raised.map((change) => `${change.kind}:${change.event.id}`),
    ["event.changed:evt-Talk9"]
  );
});

const fire = (minute: number) => {
  const at = new Date(minute * 60_000).toISOString();
  return call(
    tick.spec,
    {
      input: { scheduled_time: at, actual_time: at, expression: "* * * * *" },
    },
    { metadata: { __test_observer: "luma::watch::tick@cron::on-tick" } }
  );
};

test("only active alerts or another observer spend a scheduled look", async () => {
  let requests = 0;
  let body = ics([]);
  const { current, filters, raised, worker } = watchingWhile(() => {
    requests += 1;
    return body;
  });
  await Effect.runPromise(
    Effect.gen(function* scheduled() {
      yield* call(addWatch, { id: "cal-Club" });
      assert.equal(filters.length, 1);
      assert.ok((yield* fire(1)).ran);
      current.alerts = { ...current.alerts, on: true, interests: [" "] };
      yield* fire(2);
      assert.equal(requests, 0);
      assert.equal((yield* call(listWatches, {})).last_check, null);
      current.alerts = { ...current.alerts, interests: ["Talk"] };
      yield* fire(3);
      assert.equal(requests, 1);
      current.alerts = { ...current.alerts, on: false };
      body = ics([
        {
          id: "evt-New",
          name: "Talk",
          start: "20990110T180000Z",
          end: "20990110T200000Z",
        },
      ]);
      yield* TestClock.adjust("11 minutes");
      yield* fire(11);
      assert.equal(requests, 1);
      assert.equal(raised.length, 0);
      filters.push({});
      yield* fire(12);
      assert.equal(requests, 2);
      assert.deepEqual(
        raised.map((change) => change.kind),
        ["event.added"]
      );
    }).pipe(Effect.provide(worker))
  );
});

test("old event rows are dropped and event ids point to the new watch", async () => {
  const { state, worker } = watchingWhile(() => ics([]));
  const feed = {
    added_at: inDays(-1),
    id: "cal-Club",
    kind: "calendar",
    note: "club",
  };
  const slot = { scope: SCOPE, key: "watches" };
  state("state::set", {
    ...slot,
    value: JSON.stringify([feed, { ...feed, kind: "event", id: event.id }]),
  });
  await Effect.runPromise(
    Effect.gen(function* upgrade() {
      assert.deepEqual((yield* call(listWatches, {})).watches, [feed]);
      const refusal = yield* Effect.flip(call(addWatch, { id: event.id }));
      assert.match(refusal.message, /luma::events::watch/u);
      yield* call(check, {});
      assert.deepEqual(
        state("state::get", slot)?.value,
        JSON.stringify([feed])
      );
    }).pipe(Effect.provide(worker))
  );
});

test("a free spot waits for the chat, is told once and carries no event text", async () => {
  const { run, sent, told, world: one, returnToWatch } = following();
  Result.getOrThrow(
    await run(
      Effect.gen(function* changes() {
        const started = yield* beginEvent;
        assert.equal(started.snapshot.account, "work");
        assert.equal(started.snapshot.waitlist, true);
        assert.equal(sent[0]?.query?.event_id, event.id);
        // Nobody can check a guessed address against it: it is made with the worker's own key.
        const address = event.geo_address_json?.full_address;
        assert.notEqual(
          started.snapshot.place_id,
          createHash("sha256")
            .update(JSON.stringify([event.id, address]))
            .digest("hex")
        );
        assert.doesNotMatch(
          JSON.stringify(started),
          /Winter meetup|Main Hall|example.com/u
        );
        one.observed = false;
        one.answer = ok(event);
        yield* pass;
        assert.equal(sent.length, 1);
        assert.deepEqual(told, []);
        one.observed = true;
        yield* pass;
        assert.deepEqual(told, [["spot_freed"]]);
        yield* returnToWatch(ok(event));
        assert.equal(sent.length, 3);
        assert.deepEqual(told, [["spot_freed"]]);
        assert.deepEqual((yield* status).untold, []);
        yield* returnToWatch(ok({ ...event, registration_open: false }));
        yield* returnToWatch(
          ok({ ...event, start_at: inDays(29), geo_address_json: null })
        );
        assert.deepEqual(told.slice(1), [
          ["registration_closed"],
          ["registration_opened", "rescheduled", "place_changed"],
        ]);
      })
    )
  );
});

test.each(["ended", "canceled"])("the last event says %s", async (end) => {
  const { run, told, returnToWatch } = following();
  const result = await run(
    Effect.gen(function* finishing() {
      yield* beginEvent;
      yield* returnToWatch(
        end === "ended"
          ? ok({ ...event, start_at: inDays(-2), end_at: inDays(-1) })
          : { status: 404, body: {} }
      );
      yield* pass;
      return yield* status;
    })
  );
  const last = Result.getOrThrow(result);
  assert.deepEqual(
    [last.status, last.stopped_because, last.snapshot.state],
    ["completed", "done", end]
  );
  assert.deepEqual(told, [[end]]);
});

test("a missing event cannot start a watch and downtime keeps a running one", async () => {
  const { run, world: one, told, returnToWatch } = following();
  const result = await run(
    Effect.gen(function* unavailable() {
      one.answer = { status: 404, body: {} };
      assert.equal((yield* Effect.flip(beginEvent))._tag, "WatchUnreadable");
      one.answer = ok(event);
      yield* beginEvent;
      yield* returnToWatch({ status: 503, body: {} });
      return yield* status;
    })
  );
  const active = Result.getOrThrow(result);
  assert.equal(active.status, "active");
  assert.notEqual(active.health.last_error, undefined);
  assert.equal(active.health.failures, 0);
  assert.deepEqual(told, []);
});

test("a zero interval refuses a new event watch before asking Luma", async () => {
  const { run, sent } = following(0);
  const failure = Result.getOrThrow(await run(Effect.flip(beginEvent)));
  assert.equal(failure._tag, "WatchUnreadable");
  assert.deepEqual(sent, []);
});

test("adding a feed says how to hear changes until somebody listens", async () => {
  const { current, filters, worker } = watchingWhile(() => ics([]));
  const add = call(addWatch, { id: "cal-Club" });
  await Effect.runPromise(
    Effect.gen(function* adding() {
      const { notice } = yield* add;
      assert.match(notice ?? "", /Nobody.*luma::on-change.*alerts.interests/u);
      current.alerts = { ...current.alerts, on: true };
      assert.equal((yield* add).notice, notice);
      current.alerts = { ...current.alerts, interests: ["jazz"] };
      assert.equal((yield* add).notice, null);
      current.alerts = { ...current.alerts, on: false };
      const [own] = filters;
      assert.ok(own);
      filters.push(own);
      assert.equal((yield* add).notice, null);
    }).pipe(Effect.provide(worker))
  );
});
