// A hosted calendar watched over several looks: events that have started keep their guests in
// view, a new event's first guests are raised, a refused raise is raised again, a paged list does
// not cancel what it did not reach, Luma's 429 stops the calendar's look, the person leaving an
// event is not its cancellation, and two looks at once raise nothing twice.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { Effect } from "effect";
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
  const { raised, run } = luma(answer, { raiseFails: () => refuse });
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
