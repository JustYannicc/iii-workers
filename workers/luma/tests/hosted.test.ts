// A hosted calendar watched over several looks: events that have started keep their guests in
// view, a new event's first guests are raised, a refused raise is raised again, one that may have
// landed is given up after `eventAttempts` tries without holding anything else, a paged list does
// not cancel what it did not reach, Luma's 429 stops the calendar's look, the person leaving an
// event is not its cancellation, and two looks at once raise nothing twice.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { Effect } from "effect";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";

import { check } from "../src/contracts.ts";
import { event, guest, ics, luma, ok, text } from "./fixtures.ts";

const hour = 60 * 60 * 1000;
// One clock for the whole file, so an event read twice has the same times.
const start = Date.now();
const at = (offset: number) => new Date(start + offset).toISOString();

/** A hosted calendar whose events and guests the test changes between looks. */
const calendar = () => {
  const state = {
    events: [] as Record<string, unknown>[],
    guests: {} as Record<string, ReturnType<typeof guest>[]>,
    mine: [] as { id: string; name: string; start: string; end: string }[],
    more: false,
    tooFast: false,
  };
  const answer = (sent: Sent) => {
    if (state.tooFast && sent.path === "/v1/events/guests/list") {
      return { body: { message: "Too many requests" }, status: 429 };
    }
    switch (sent.path) {
      case "/v1/calendars/events/list": {
        return ok({
          entries: state.events,
          // More than the worker pages through: every page says there is more.
          has_more: state.more,
          next_cursor: state.more ? "c2" : null,
        });
      }
      case "/v1/events/guests/list": {
        return ok({
          entries: state.guests[sent.query?.event_id ?? ""] ?? [],
          has_more: false,
        });
      }
      case "/ics/get": {
        return text(ics(state.mine));
      }
      default: {
        return { body: { message: `unexpected ${sent.path}` }, status: 500 };
      }
    }
  };
  return { answer, state };
};

const hosted = (id: string, startsIn: number, lasts = 3 * hour) => ({
  ...event,
  end_at: at(startsIn + lasts),
  id,
  start_at: at(startsIn),
});

const kinds = (
  raised: readonly {
    kind: string;
    event: { id: string };
    guest: { email: string } | null;
  }[]
) =>
  raised
    .map(
      (c) =>
        `${c.kind}:${c.event.id}${c.guest === null ? "" : `:${c.guest.email}`}`
    )
    .toSorted();

await test("an event that has started keeps its guests in view: a check-in is raised", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-Now1", -hour)];
  state.guests["evt-Now1"] = [guest("ada", "approved")];
  const { raised, run } = luma(answer);
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.guests["evt-Now1"] = [guest("ada", "approved", at(0))];
      return yield* call(check, {});
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(kinds(raised), ["guest.updated:evt-Now1:ada@example.com"]);
  assert.equal(raised[0]?.guest?.checked_in, true);
  assert.equal(raised[0]?.guest_before?.checked_in, false);
});

await test("a new event's first guests are raised with it", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-Old1", 10 * hour)];
  const { raised, run } = luma(answer);
  await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [...state.events, hosted("evt-New1", 20 * hour)];
      state.guests["evt-New1"] = [guest("bob", "approved")];
      yield* call(check, {});
    })
  );
  assert.deepEqual(kinds(raised), [
    "event.added:evt-New1",
    "guest.registered:evt-New1:bob@example.com",
  ]);
});

await test("a raise the engine refuses is raised again on the next look, and reported", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour)];
  let refuse = false;
  const { raised, run } = luma(answer, {
    raiseFails: () => (refuse ? "FORBIDDEN" : undefined),
  });
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [hosted("evt-A1", 11 * hour)];
      refuse = true;
      const refused = yield* call(check, {});
      refuse = false;
      const again = yield* call(check, {});
      return { again, refused };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.refused.changes.length, 0);
  assert.match(result.success.refused.skipped[0]?.reason ?? "", /not raised/u);
  assert.deepEqual(kinds(raised), ["event.changed:evt-A1"]);
});

/** What each look said under `field` on its wide event. */
const said = (events: readonly WideEvent[], field: string) =>
  events.flatMap((e) => (e.action === check.id ? [e[field] ?? null] : []));

await test("a raise that may have landed and fails every time is tried eventAttempts times, given up once, and holds nothing else", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour), hosted("evt-B1", 20 * hour)];
  const tried: string[] = [];
  const { events, raised, run } = luma(answer, {
    raiseFails: (change) => {
      const failing = change.event.id === "evt-A1";
      if (failing) {
        tried.push(change.kind);
      }
      return failing ? "TIMEOUT" : undefined;
    },
    settings: { eventAttempts: 3 },
  });
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [hosted("evt-A1", 11 * hour), hosted("evt-B1", 20 * hour)];
      yield* call(check, {});
      // B changes while A is still due: B is raised, A is tried again.
      state.events = [hosted("evt-A1", 11 * hour), hosted("evt-B1", 21 * hour)];
      for (let n = 0; n < 4; n += 1) {
        yield* call(check, {});
      }
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(tried, ["event.changed", "event.changed", "event.changed"]);
  assert.deepEqual(kinds(raised), ["event.changed:evt-B1"]);
  const due = { "hosted:work/event.changed/evt-A1": "TIMEOUT" };
  assert.deepEqual(said(events, "not_raised"), [
    null,
    due,
    due,
    due,
    null,
    null,
  ]);
  assert.deepEqual(said(events, "gave_up"), [
    null,
    null,
    null,
    ["hosted:work/event.changed/evt-A1"],
    null,
    null,
  ]);
});

await test("a raise the engine refuses every time counts no try and stays due until it lands", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour)];
  let refuse = true;
  let tries = 0;
  const { events, raised, run } = luma(answer, {
    raiseFails: () => {
      tries += 1;
      return refuse ? "FORBIDDEN" : undefined;
    },
    settings: { eventAttempts: 2 },
  });
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [hosted("evt-A1", 11 * hour)];
      for (let n = 0; n < 5; n += 1) {
        yield* call(check, {});
      }
      refuse = false;
      yield* call(check, {});
      yield* call(check, {});
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(tries, 6);
  assert.deepEqual(kinds(raised), ["event.changed:evt-A1"]);
  const refused = { "hosted:work/event.changed/evt-A1": "FORBIDDEN" };
  assert.deepEqual(said(events, "not_raised"), [
    null,
    refused,
    refused,
    refused,
    refused,
    refused,
    null,
    null,
  ]);
  assert.deepEqual(
    said(events, "gave_up"),
    Array.from({ length: 8 }, () => null)
  );
});

await test("a change undone while its raise is due is not raised; one changed again is raised once, from where it started", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour), hosted("evt-B1", 20 * hour)];
  let failing = true;
  const { raised, run } = luma(answer, {
    raiseFails: () => (failing ? "TIMEOUT" : undefined),
  });
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [hosted("evt-A1", 11 * hour), hosted("evt-B1", 21 * hour)];
      yield* call(check, {});
      // A goes back to where it was; B moves again.
      state.events = [hosted("evt-A1", 10 * hour), hosted("evt-B1", 22 * hour)];
      failing = false;
      yield* call(check, {});
      yield* call(check, {});
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(kinds(raised), ["event.changed:evt-B1"]);
  assert.equal(raised[0]?.before?.start_at, at(20 * hour));
  assert.equal(raised[0]?.event.start_at, at(22 * hour));
});

await test("a list cut short by paging does not cancel the events past what it read", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour), hosted("evt-Late1", 100 * hour)];
  const { raised, run } = luma(answer);
  await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      // A new early event; the late one falls past the page, and the list says there is more.
      state.events = [
        hosted("evt-Early1", 5 * hour),
        hosted("evt-A1", 10 * hour),
      ];
      state.more = true;
      yield* call(check, {});
      // All on one page again: the late one is still there and nothing was ever cancelled.
      state.more = false;
      state.events = [...state.events, hosted("evt-Late1", 100 * hour)];
      yield* call(check, {});
    })
  );
  assert.deepEqual(kinds(raised), ["event.added:evt-Early1"]);
});

await test("Luma saying too many requests stops the calendar's look at once", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour), hosted("evt-B1", 20 * hour)];
  const { run, sent } = luma(answer);
  const result = await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.tooFast = true;
      sent.length = 0;
      return yield* call(check, {});
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.skipped[0]?.source, "hosted:default");
  assert.equal(
    sent.filter((s) => s.path === "/v1/events/guests/list").length,
    1
  );
});

await test("an event leaving the person's own feed is event.left, not a cancellation", async () => {
  const { answer, state } = calendar();
  state.mine = [
    {
      end: "20990101T200000Z",
      id: "evt-Mine1",
      name: "Mine",
      start: "20990101T180000Z",
    },
  ];
  const { raised, run } = luma(answer);
  await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.mine = [];
      yield* call(check, {});
    })
  );
  assert.deepEqual(kinds(raised), ["event.left:evt-Mine1"]);
});

await test("two looks at once raise each change once", async () => {
  const { answer, state } = calendar();
  state.events = [hosted("evt-A1", 10 * hour)];
  const { raised, run } = luma(answer);
  await run(
    Effect.gen(function* looks() {
      yield* call(check, {});
      state.events = [hosted("evt-A1", 12 * hour)];
      yield* Effect.all([call(check, {}), call(check, {})], { concurrency: 2 });
    })
  );
  assert.deepEqual(kinds(raised), ["event.changed:evt-A1"]);
});
