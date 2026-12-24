// Changes as iii events: a first look only remembers; the next raises luma::on-change for each
// difference, from a watched calendar's feed, a watched event, the hosted calendar's events and
// guests, and the person's own feed.
import assert from "node:assert/strict";

import { AccountNotFound, getAccount } from "connect/contracts";
import type { Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { CallFailed, call, implement, serve, testLayer } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { test } from "vitest";

import {
  addWatch,
  check,
  listWatches,
  onChange,
  removeWatch,
} from "../src/contracts.ts";
import type { Change } from "../src/contracts.ts";
import { webFetch } from "../src/feeds.ts";
import { handlers } from "../src/functions.ts";
import { SCOPE } from "../src/record.ts";
import { settings } from "../src/settings.ts";
import { event, guest, ics, inDays, luma, ok, text } from "./fixtures.ts";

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
  ] as {
    id: string;
    name: string;
    start: string;
    end: string;
    location?: string;
  }[],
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
  other: {
    ...event,
    access: "view",
    id: "evt-Other1",
    registration_open: true,
    spots_remaining: 0,
  } as Record<string, unknown> | undefined,
};

const answer = (sent: Sent) => {
  switch (sent.path) {
    case "/v1/calendars/events/list": {
      return ok({ entries: [world.hosted], has_more: false });
    }
    case "/v1/events/guests/list": {
      return ok({ entries: world.guests, has_more: false });
    }
    case "/v1/events/get": {
      return world.other === undefined
        ? { body: { message: "Event not found" }, status: 404 }
        : ok(world.other);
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
      yield* call(addWatch, { id: "evt-Other1" });
      const again = yield* call(addWatch, { id: "cal-Club1" });
      assert.equal(again.watch.note, "the book club");

      const first = yield* call(check, {});
      assert.deepEqual(first.skipped, []);
      assert.deepEqual(first.first_look.toSorted(), [
        "calendar:cal-Club1",
        "event:evt-Other1",
        "hosted:work",
        "mine:work",
      ]);
      assert.equal(raised.length, 0);

      const [talk] = world.club;
      assert.ok(talk !== undefined);
      // Between looks: the club adds an event and moves its talk; a place frees up on the full
      // event; the hosted event moves, Ada is approved and Bob registers; the person registers for
      // one more.
      world.club = [
        { ...talk, location: "Room 2" },
        {
          end: "20990120T200000Z",
          id: "evt-Talk2",
          name: "Second talk",
          start: "20990120T180000Z",
        },
      ];
      world.other = { ...world.other, spots_remaining: 2 };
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

      // A watched event Luma no longer has was cancelled.
      const before = raised.length;
      world.other = undefined;
      yield* call(check, {});
      const canceled = raised.slice(before);

      const listed = yield* call(listWatches, {});
      const removed = yield* call(removeWatch, { id: "cal-Club1" });
      return { canceled, listed, removed, second };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { canceled, listed, removed, second } = result.success;
  const seen = raised
    .slice(0, second.changes.length)
    .map(
      (c) =>
        `${c.source.kind}:${c.kind}:${c.event.id}${c.guest ? `:${c.guest.email}` : ""}`
    );
  assert.deepEqual(seen.toSorted(), [
    "calendar:event.added:evt-Talk2",
    "calendar:event.changed:evt-Talk1",
    "event:spot.freed:evt-Other1",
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
  assert.equal(second.changes.length, 7);
  assert.deepEqual(
    canceled.map((c) => `${c.kind}:${c.event.id}`),
    ["event.canceled:evt-Other1"]
  );
  // The cancelled event's watch ended with it.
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

/** Watch a public feed without an account. Each queued failure rejects one raise. */
const watchingWhile = (feed: (url: string) => string) => {
  const failures: string[] = [];
  const dispatched: (string | undefined)[] = [];
  const raised: Change[] = [];
  const standIns = serve(
    implement(onChange, (change) =>
      Effect.sync(() => {
        raised.push(change);
        return change;
      })
    ),
    implement(webFetch, ({ url }) =>
      Effect.sync(() => ({ body: feed(url), ok: true, status: 200 }))
    ),
    implement(getAccount, (input) =>
      Effect.fail(
        new AccountNotFound({
          available: [],
          service: input.service,
          sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
        })
      )
    )
  );
  const worker = Layer.mergeAll(serve(...handlers), standIns).pipe(
    Layer.provide([
      settings.of(Schema.decodeUnknownSync(settings.schema)({})),
      keyValueStore({ scope: SCOPE }),
    ]),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          if (made.functionId !== onChange.id) {
            return proceed;
          }
          dispatched.push(made.dispatch);
          assert.equal(made.dispatch, "remote");
          const code = failures.shift();
          return code === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code,
                  functionId: made.functionId,
                  message: `${code}: the engine did not take the event`,
                })
              );
        },
        name: "luma",
      })
    )
  );
  return { dispatched, failures, raised, worker };
};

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
