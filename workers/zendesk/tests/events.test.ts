// Tickets that changed, from Zendesk's list to the event: where a first look starts, what each kind
// is, equal times, paging while things change, failures, and what stays out. The loop around it is
// changes()'s own, tested there.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { onAccountRemoved } from "../src/contracts.ts";
import type { TicketChanged } from "../src/contracts.ts";
import { ticketEvents } from "../src/events.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { WORDS } from "./fake-tickets.ts";

const HOUR = 3600;
const FIRST_PAGE =
  "GET /api/v2/tickets.json?include=metric_sets&page%5Bsize%5D=25&sort=-updated_at";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const range = (length: number) => Array.from({ length }, (_, n) => n);
const kindsOf = (events: readonly TicketChanged[]) =>
  events.map(({ kind, ticket_id }) => `${ticket_id} ${kind}`);
const refused = (status: number, headers = {}): Answer => ({
  body: null,
  headers,
  status,
});
/** The page of a walk, not the first of a look. */
const isWalk = (sent: Sent) => sent.query?.["page[after]"] !== undefined;

test("a first look tells nothing of what is there, and the next one what came since, each once", async () => {
  const { add, clock, later, look, sent, take } = world();
  const zendesk = add("work");
  zendesk.create(HOUR);
  zendesk.create(1);
  await look();
  assert.deepEqual(take(), []);
  clock.pass(30);
  const made = zendesk.create();
  await later();
  assert.deepEqual(take(), [
    {
      account: "work",
      at: "2026-12-20T10:00:30.000Z",
      event_id: `work/${made.id}/2026-12-20T10:00:30.000Z`,
      kind: "created",
      status: "new",
      ticket_id: made.id,
    },
  ]);
  await later();
  await later(HOUR);
  assert.deepEqual(take(), []);
  assert.deepEqual(
    sent.map(wentTo),
    range(4).map(() => FIRST_PAGE)
  );
});

test("a Zendesk without a ticket starts from its own clock, and one that says no time is not guessed at", async () => {
  let date = true;
  const { add, later, look, run, take } = world({
    instead: (_, own) => (date ? undefined : { ...own, headers: {} }),
  });
  date = false;
  const zendesk = add("work");
  const failure = await run(Effect.flip(call(ticketEvents.spec, {})));
  assert.equal(failure._tag, "PollFailed");
  date = true;
  await look();
  await later();
  zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()), ["1 created"]);
});

test("each kind: solved, closed, reopened, and changed for the rest", async () => {
  const { add, clock, later, look, take } = world();
  const zendesk = add("work");
  const ticket = zendesk.create(HOUR, "open");
  await look();
  const steps = [
    ["open", "changed"],
    ["pending", "changed"],
    ["solved", "solved"],
    // A comment on a solved ticket that stays so.
    ["solved", "changed"],
    ["open", "reopened"],
    ["solved", "solved"],
    ["closed", "closed"],
    ["closed", "changed"],
  ] as const;
  for (const [status, kind] of steps) {
    clock.pass(HOUR);
    zendesk.change(ticket, status);
    // oxlint-disable-next-line no-await-in-loop -- one step after another.
    await later();
    const [event, ...more] = take();
    assert.equal(event?.kind, kind, `${status} is ${kind}`);
    assert.equal(event.status, status);
    assert.deepEqual(more, []);
  }
});

test("the kinds within two minutes, where a ticket is seen again", async () => {
  const { add, later, look, take } = world();
  const zendesk = add("work");
  await look();
  const ticket = zendesk.create();
  const told: string[] = [];
  for (const status of ["new", "solved", "solved", "open", "open", "closed"]) {
    zendesk.change(ticket, status);
    // oxlint-disable-next-line no-await-in-loop -- one step after another.
    await later(20);
    told.push(...take().map(({ kind }) => kind));
  }
  assert.deepEqual(told, [
    "created",
    "solved",
    "changed",
    "reopened",
    "changed",
    "closed",
  ]);
});

test("a ticket that came and was solved between two looks is told once, as created, and reopened after", async () => {
  const { add, clock, later, look, take } = world();
  const zendesk = add("work");
  zendesk.create(HOUR);
  await look();
  const ticket = zendesk.create();
  clock.pass(10);
  zendesk.change(ticket, "solved");
  await later();
  assert.deepEqual(
    take().map(({ kind, status }) => [kind, status]),
    [["created", "solved"]]
  );
  clock.pass(HOUR);
  zendesk.change(ticket, "open");
  await later();
  assert.deepEqual(kindsOf(take()), [`${ticket.id} reopened`]);
});

test("a comment on a ticket solved before the watch began is changed, not solved, and without Zendesk's date a status is no claim", async () => {
  const { add, later, look, take } = world();
  const zendesk = add("work");
  const old = zendesk.create(HOUR, "solved");
  const undated = zendesk.create(HOUR, "open");
  for (const _ of range(30)) {
    zendesk.create(HOUR / 2);
  }
  await look();
  zendesk.change(old);
  zendesk.change(undated, "solved");
  undated.moved = null;
  await later();
  assert.deepEqual(kindsOf(take()).toSorted(), [
    `${old.id} changed`,
    `${undated.id} changed`,
  ]);
});

for (const beside of [true, false]) {
  test(`the metrics are read ${beside ? "beside" : "inside"} the tickets`, async () => {
    const { add, later, look, take } = world({ beside });
    const zendesk = add("work");
    const ticket = zendesk.create(HOUR, "open");
    await look();
    zendesk.change(ticket, "solved");
    await later();
    assert.deepEqual(kindsOf(take()), [`${ticket.id} solved`]);
  });
}

test("many tickets that change in one second are each told once, over several looks", async () => {
  const { add, clock, later, lookOn, look, sent, take } = world();
  const zendesk = add("work");
  const all = range(260).map(() => zendesk.create(HOUR));
  await look();
  for (const ticket of all) {
    zendesk.change(ticket);
  }
  clock.pass(60);
  sent.length = 0;
  assert.equal(await lookOn(), 4);
  const told = take();
  assert.equal(told.length, 260);
  assert.equal(new Set(told.map(({ event_id }) => event_id)).size, 260);
  // The first of a look asks for 25, the pages after it for 100.
  assert.deepEqual(
    sent.map(({ query }) => query?.["page[size]"]),
    ["25", "100", "100", "100"]
  );
  // One more walk goes over the two minutes again, and tells nothing twice.
  await later();
  await lookOn();
  assert.deepEqual(take(), []);
});

test("nothing is passed over or told twice while tickets change during a long walk", async () => {
  const { add, clock, lookOn, look, take } = world();
  const zendesk = add("work");
  const all = range(500).map((n) => zendesk.create(HOUR + n));
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket);
  }
  let step = 0;
  await lookOn(() => {
    clock.pass(2);
    // One the walk has not come to yet, and one it has told already: both are told again as they are.
    const early = all[step];
    const late = all.at(-1 - step);
    assert.ok(early !== undefined && late !== undefined);
    zendesk.change(early, "pending");
    zendesk.change(late, "solved");
    step += 1;
  });
  clock.pass(60);
  await lookOn();
  const told = take();
  assert.equal(new Set(told.map(({ event_id }) => event_id)).size, told.length);
  const last = new Map(told.map((event) => [event.ticket_id, event.at]));
  for (const ticket of all) {
    assert.equal(
      last.get(ticket.id),
      new Date(ticket.updated_at).toISOString(),
      `the last change of ${ticket.id} was told`
    );
  }
});

test("a change that turns up up to two minutes late is told", async () => {
  const { add, clock, later, look, take } = world();
  const zendesk = add("work");
  const slow = zendesk.create(HOUR);
  await look();
  const changedAt = new Date(clock.now()).toISOString();
  clock.pass(100);
  zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()), ["2 created"]);
  slow.updated_at = changedAt.replace(".000Z", "Z");
  await later();
  assert.deepEqual(kindsOf(take()), [`${slow.id} changed`]);
});

test("a change dated exactly where the reading ends is told, and the page that ends there is not the last", async () => {
  const { add, clock, look, lookOn, take } = world();
  const zendesk = add("work");
  const late = range(31).map((n) => zendesk.create(HOUR + n));
  await look();
  zendesk.create();
  clock.pass(60);
  await lookOn();
  assert.deepEqual(kindsOf(take()), ["32 created"]);
  // The next look reads back to two minutes before that ticket, itself included.
  const end = new Date(clock.now() - 60_000 - 120_000).toISOString();
  for (const ticket of late) {
    ticket.updated_at = end.replace(".000Z", "Z");
  }
  await lookOn();
  assert.equal(take().length, late.length);
});

test("a ticket read in the second it changed is left for the next look, with all that happened in it", async () => {
  const { add, clock, later, look, take } = world();
  const zendesk = add("work");
  const ticket = zendesk.create(HOUR);
  await look();
  clock.pass(60);
  zendesk.change(ticket);
  await look();
  assert.deepEqual(take(), []);
  zendesk.change(ticket, "solved");
  await later();
  assert.deepEqual(kindsOf(take()), [`${ticket.id} solved`]);
});

test("a ticket dated ahead is told once and hides none of the others", async () => {
  const { add, clock, later, look, take } = world();
  const zendesk = add("work");
  await look();
  const ahead = zendesk.create(-10 * HOUR);
  await later();
  assert.deepEqual(kindsOf(take()), [`${ahead.id} created`]);
  clock.pass(HOUR);
  const next = zendesk.create();
  await later();
  await later();
  assert.deepEqual(kindsOf(take()), [`${next.id} created`]);
});

test("a ticket that cannot be read is named, holds up none, and an odd field costs only itself", async () => {
  const { add, later, logs, look, take } = world();
  const zendesk = add("work");
  await look();
  const odd = zendesk.create();
  odd.odd = { status: 7 };
  const undated = zendesk.create();
  undated.odd = { created_at: "long ago" };
  const good = zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()).toSorted(), [
    `${undated.id} changed`,
    `${good.id} created`,
  ]);
  assert.match(logs(), new RegExp(`"unreadable":\\[[^\\]]*"${odd.id}"`, "u"));
});

test("a ticket that cannot be read is named once per change of it", async () => {
  const { add, later, look, take } = world();
  const zendesk = add("work");
  await look();
  const odd = zendesk.create();
  odd.odd = { status: 7 };
  const named: number[] = [];
  for (const n of range(6)) {
    if (n === 3) {
      zendesk.change(odd);
    }
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    const { codes = [] } = await later();
    named.push(codes.includes("unreadable") ? 1 : 0);
  }
  assert.deepEqual(named, [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(take(), []);
});

test("a list in another order is a failure, not a quiet account", async () => {
  let turned = false;
  const { add, later, look, run, take } = world({
    instead: (_, own) =>
      turned
        ? {
            ...own,
            body: { tickets: zendesk.tickets, meta: { has_more: false } },
          }
        : undefined,
  });
  const zendesk = add("work");
  zendesk.create(HOUR);
  await look();
  zendesk.create();
  turned = true;
  const failure = await run(Effect.flip(call(ticketEvents.spec, {})));
  assert.equal(failure._tag, "PollFailed");
  turned = false;
  await later();
  assert.deepEqual(kindsOf(take()), ["2 created"]);
});

test("a list that is in another order from the start is not read a ticket at a time, which would look quiet", async () => {
  let isTurned = false;
  const { add, logs, look, run, sent } = world({
    instead: ({ query }) =>
      isTurned
        ? {
            body: {
              meta: { has_more: true },
              // By number, as Zendesk lists them unless asked otherwise.
              tickets: zendesk.tickets.slice(0, Number(query?.["page[size]"])),
            },
            headers: { date: "Sun, 20 Dec 2026 10:01:00 GMT" },
            status: 200,
          }
        : undefined,
  });
  const zendesk = add("work");
  for (const n of range(30)) {
    zendesk.create(HOUR - n);
  }
  await look();
  zendesk.create();
  isTurned = true;
  sent.length = 0;
  const failure = await run(Effect.flip(call(ticketEvents.spec, {})));
  assert.equal(failure._tag, "PollFailed");
  assert.equal(sent.length, 1);
  assert.match(logs(), /"failed":\{"work":"NotInOrder"\}/u);
});

test("a page too large for connect is asked for in smaller pieces", async () => {
  const { add, later, look, sent, take } = world({
    tooLarge: ({ query }) => Number(query?.["page[size]"]) > 5,
  });
  const zendesk = add("work");
  await look();
  zendesk.create();
  sent.length = 0;
  await later();
  assert.deepEqual(kindsOf(take()), ["1 created"]);
  assert.deepEqual(
    sent.map(({ query }) => query?.["page[size]"]),
    ["25", "5"]
  );
});

test("Zendesk's limit is waited for as long as it asks, one account waits alone, and a walk goes on where it was", async () => {
  let limited = false;
  const { add, clock, logs, look, lookOn, sent, take } = world({
    instead: ({ account }) =>
      limited && account === "work"
        ? refused(429, { "retry-after": "93" })
        : undefined,
  });
  const work = add("work");
  const home = add("home");
  const all = range(300).map(() => work.create(HOUR));
  await look();
  for (const ticket of all) {
    work.change(ticket);
  }
  clock.pass(60);
  await look();
  limited = true;
  const other = home.create();
  clock.pass(10);
  await look();
  assert.equal(take().filter(({ account }) => account === "home").length, 1);
  // The failure is named for its own account, though the other was looked at in the same look.
  assert.match(logs(), /"failed":\{"work":"ServiceRefused"\}/u);
  assert.equal(other.id, 1);
  limited = false;
  sent.length = 0;
  await lookOn();
  const walked = sent.find(({ account }) => account === "work");
  assert.ok(walked !== undefined && isWalk(walked));
  assert.equal(take().filter(({ account }) => account === "work").length, 275);
});

for (const status of [429, 503]) {
  test(`a ${status} carries the wait Zendesk asks for, and nothing more is asked`, async () => {
    const { add, run, sent } = world({
      instead: () => refused(status, { "retry-after": "93" }),
    });
    add("work");
    const failure = await run(Effect.flip(call(ticketEvents.spec, {})));
    assert.ok(failure._tag === "PollFailed");
    assert.equal(failure.retry_after_ms, 93_000);
    assert.equal(sent.length, 1);
  });
}

for (const status of [401, 403, 429]) {
  test(`a ${status} is never one page's fault: nothing smaller is tried, in a walk either`, async () => {
    let isRefused = false;
    const { add, clock, look, logs, lookOn, run, sent, take } = world({
      instead: () => (isRefused ? refused(status) : undefined),
    });
    const zendesk = add("work");
    const all = range(60).map(() => zendesk.create(HOUR));
    await look();
    for (const ticket of all) {
      zendesk.change(ticket);
    }
    clock.pass(60);
    await look();
    isRefused = true;
    sent.length = 0;
    for (const _ of range(7)) {
      // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
      await run(Effect.flip(call(ticketEvents.spec, {})));
    }
    assert.equal(sent.length, 7);
    isRefused = false;
    await lookOn();
    assert.equal(take().length, 60);
    assert.ok(!logs().includes("page_failed"));
  });
}

test("a slow page that fails is not tried in smaller pieces for longer than a look has", async () => {
  let failing = false;
  const { add, clock, look, sent, take } = world({
    instead: (each) => (failing && isWalk(each) ? refused(500) : undefined),
    // As long as connect waits for an answer.
    takes: 30_000,
  });
  const zendesk = add("work");
  const all = range(60).map(() => zendesk.create(HOUR));
  await look();
  for (const ticket of all) {
    zendesk.change(ticket);
  }
  clock.pass(60);
  await look();
  assert.equal(take().length, 25);
  failing = true;
  sent.length = 0;
  await look();
  // Two sizes of the page, and whether the list answers at all.
  assert.deepEqual(
    sent.map(({ query }) => query?.["page[size]"]),
    ["100", "25", "1"]
  );
});

test("a ticket left for the next look is told also when the reading is given up just behind it", async () => {
  let bad = 0;
  const { add, clock, later, look, logs, take } = world({
    instead: (_, own) =>
      bad > 0 && JSON.stringify(own.body).includes(`"id":${bad},`)
        ? refused(500)
        : undefined,
  });
  const zendesk = add("work");
  for (const n of range(30)) {
    zendesk.create(HOUR + n);
  }
  await look();
  bad = zendesk.create().id;
  clock.pass(60);
  const next = zendesk.create();
  // Each time the reading begins at the top, that ticket has just changed.
  await look();
  for (const _ of range(3)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later();
  }
  assert.match(logs(), /began_again/u);
  clock.pass(60);
  zendesk.change(next, "pending");
  await look();
  for (const _ of range(3)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later();
  }
  assert.match(logs(), /gave_up_reading/u);
  assert.deepEqual(take(), []);
  await later();
  assert.deepEqual(
    take().map(({ status, ticket_id }) => [ticket_id, status]),
    [[next.id, "pending"]]
  );
});

test("tickets left for the next look are told also when the reading had to begin again", async () => {
  let broken = "";
  const { add, clock, later, look, lookOn, logs, take } = world({
    instead: (sent) =>
      broken !== "" && wentTo(sent).includes(encodeURIComponent(broken))
        ? refused(500)
        : undefined,
  });
  const zendesk = add("work");
  const all = range(200).map((n) => zendesk.create(2 * HOUR + n));
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket);
  }
  // The last two changed within two seconds of the look.
  clock.pass(1);
  broken = all.at(-125)?.updated_at ?? "";
  for (
    let looks = 0;
    looks < 12 && !logs().includes("began_again");
    looks += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await look();
    clock.pass(60);
  }
  assert.ok(logs().includes("began_again"));
  broken = "";
  zendesk.create();
  await later(10);
  await lookOn();
  const told = new Set(take().map(({ ticket_id }) => ticket_id));
  assert.deepEqual(
    all.filter(({ id }) => !told.has(id)),
    []
  );
});

test("a page of a walk in another order is given up like one that fails, and the account goes on", async () => {
  let isTurned = false;
  const { add, clock, look, logs, run, take } = world({
    instead: (sent, own) =>
      isTurned && isWalk(sent)
        ? {
            ...own,
            // The oldest first.
            body: { meta: { has_more: false }, tickets: zendesk.tickets },
          }
        : undefined,
  });
  const zendesk = add("work");
  const all = range(80).map((n) => zendesk.create(HOUR + n));
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket);
  }
  clock.pass(60);
  isTurned = true;
  await look();
  take();
  for (const _ of range(12)) {
    clock.pass(60);
    zendesk.create();
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await run(Effect.exit(call(ticketEvents.spec, {})));
  }
  assert.ok(logs().includes("gave_up_reading"));
  assert.ok(take().length > 0);
});

test("one ticket that breaks every page it is on costs only what lies behind it, once, and that is named", async () => {
  let bad = 0;
  const { add, clock, later, logs, look, run, sent, take } = world({
    instead: (_, own) =>
      bad > 0 && JSON.stringify(own.body).includes(`"id":${bad},`)
        ? refused(500)
        : undefined,
  });
  const zendesk = add("work");
  for (const n of range(60)) {
    zendesk.create(HOUR + n);
  }
  await look();
  const behind = zendesk.create();
  clock.pass(5);
  bad = zendesk.create().id;
  // Nothing can be read while it is the newest: that is said, and nothing is given up.
  const failure = await run(Effect.flip(call(ticketEvents.spec, {})));
  assert.equal(failure._tag, "PollFailed");
  clock.pass(60);
  const next = zendesk.create();
  for (const _ of range(12)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later();
  }
  assert.deepEqual(kindsOf(take()), [`${next.id} created`]);
  assert.match(logs(), /gave_up_reading/u);
  assert.match(logs(), /tickets that last changed from/u);
  assert.ok(behind.id < bad);
  // From here on it is never reached again: a quiet look asks no page it is on but the first, and
  // finds what is new.
  await later();
  sent.length = 0;
  const { codes = [] } = await later();
  assert.ok(!codes.includes("unreadable"));
  assert.ok(sent.length <= 3, `${sent.length} requests`);
  const last = zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()), [`${last.id} created`]);
});

test("what one failed page costs in size comes back step by step", async () => {
  let failing = false;
  const { add, clock, look, lookOn, sent, take } = world({
    instead: ({ query }) =>
      failing && Number(query?.["page[size]"]) > 5 ? refused(500) : undefined,
  });
  const zendesk = add("work");
  const all = range(400).map(() => zendesk.create(HOUR));
  await look();
  for (const ticket of all) {
    zendesk.change(ticket);
  }
  clock.pass(60);
  await look();
  failing = true;
  await look();
  failing = false;
  sent.length = 0;
  await lookOn();
  assert.deepEqual(
    sent.slice(0, 3).map(({ query }) => query?.["page[size]"]),
    ["25", "100", "100"]
  );
  assert.equal(take().length, 400);
});

test("a page that always fails is tried three times, then the walk begins again, then the rest is given up and named", async () => {
  let broken = "";
  const { add, clock, later, look, logs, take } = world({
    instead: (sent) =>
      broken !== "" && wentTo(sent).includes(encodeURIComponent(broken))
        ? refused(500)
        : undefined,
  });
  const zendesk = add("work");
  const all = range(200).map((n) => zendesk.create(2 * HOUR + n));
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket);
  }
  clock.pass(60);
  // The page after the 125 newest.
  broken = all.at(-125)?.updated_at ?? "";
  for (const _ of range(12)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later(1);
  }
  const told = take();
  assert.equal(new Set(told.map(({ ticket_id }) => ticket_id)).size, 125);
  // The second walk leaves out what the first told, but for the one it stopped at.
  assert.ok(told.length <= 126);
  assert.ok(logs().includes("began_again"));
  assert.ok(logs().includes("gave_up_reading"));
  assert.ok(logs().includes("tickets that last changed from"));
  const next = zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()), [`${next.id} created`]);
});

test("while Zendesk is away in the middle of a walk nothing is given up", async () => {
  let away = false;
  const { add, clock, lookOn, look, run, take } = world({
    instead: () => (away ? refused(503) : undefined),
  });
  const zendesk = add("work");
  const all = range(200).map(() => zendesk.create(HOUR));
  await look();
  for (const ticket of all) {
    zendesk.change(ticket);
  }
  clock.pass(60);
  await look();
  away = true;
  for (const _ of range(8)) {
    clock.pass(60);
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await run(Effect.exit(call(ticketEvents.spec, {})));
  }
  away = false;
  await lookOn();
  assert.equal(take().length, 200);
});

test("an outage in a walk that had to begin again gives nothing up either", async () => {
  let away = false;
  let broken = "";
  const { add, clock, later, look, lookOn, logs, run, take } = world({
    instead: (sent) =>
      away ||
      (broken !== "" && wentTo(sent).includes(encodeURIComponent(broken)))
        ? refused(500)
        : undefined,
  });
  const zendesk = add("work");
  const all = range(300).map((n) => zendesk.create(2 * HOUR + n));
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket);
  }
  clock.pass(60);
  broken = all.at(-125)?.updated_at ?? "";
  for (
    let looks = 0;
    looks < 10 && !logs().includes("began_again");
    looks += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later(1);
  }
  broken = "";
  await look();
  away = true;
  for (const _ of range(8)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await run(Effect.exit(call(ticketEvents.spec, {})));
  }
  away = false;
  await lookOn();
  assert.ok(logs().includes("began_again"));
  assert.ok(!logs().includes("gave_up_reading"));
  assert.equal(new Set(take().map(({ ticket_id }) => ticket_id)).size, 300);
});

test("a raise that is lost is tried five times and never more, while the others go out", async () => {
  const tries = new Map<string, number>();
  const { add, later, look, logs, take } = world({
    loses: ({ event_id, ticket_id }) => {
      tries.set(event_id, (tries.get(event_id) ?? 0) + 1);
      return ticket_id === 1;
    },
  });
  const zendesk = add("work");
  await look();
  zendesk.create();
  zendesk.create();
  for (const _ of range(9)) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    await later();
  }
  assert.deepEqual(kindsOf(take()), ["2 created"]);
  assert.deepEqual(
    [...tries.values()].toSorted((a, b) => a - b),
    [1, 5]
  );
  assert.ok(logs().includes("gave_up"));
});

test("whatever changes, pages that fail and raises that are lost: every ticket's last change is told, none more often than the attempts", async () => {
  // A small generator of its own, so a run that fails is the same the next time.
  let seed = 20_261_227;
  const draw = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  let calm = false;
  let isAway = false;
  const tries = new Map<string, number>();
  const { add, clock, look, lookOn, run, take } = world({
    instead: () =>
      !calm && (isAway || draw(12) === 0) ? refused(500) : undefined,
    loses: ({ event_id }) => {
      const count = (tries.get(event_id) ?? 0) + 1;
      tries.set(event_id, count);
      return !calm && count < 4 && draw(15) === 0;
    },
  });
  const zendesk = add("work");
  for (const n of range(150)) {
    zendesk.create(HOUR + n);
  }
  calm = true;
  await look();
  calm = false;
  const changed = new Set<number>();
  let failures = 0;
  for (const _ of range(120)) {
    for (const __ of range(draw(8))) {
      clock.pass(draw(3));
      const ticket =
        draw(3) === 0
          ? zendesk.create()
          : zendesk.tickets[draw(zendesk.tickets.length)];
      assert.ok(ticket !== undefined);
      zendesk.change(
        ticket,
        ["new", "open", "pending", "solved"][draw(4)] ?? "open"
      );
      changed.add(ticket.id);
    }
    clock.pass(3 + draw(60));
    // Now and then nothing answers, however small the page.
    isAway = draw(8) === 0;
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    const failed = await run(
      call(ticketEvents.spec, {}).pipe(
        Effect.as(undefined),
        Effect.catchTag("PollFailed", ({ reason }) => Effect.succeed(reason))
      )
    );
    failures += failed === undefined ? 0 : 1;
    assert.ok([...tries.values()].every((count) => count <= 5));
  }
  assert.ok(failures > 0);
  assert.ok([...tries.values()].some((count) => count > 1));
  calm = true;
  clock.pass(60);
  await lookOn();
  const last = new Map(take().map((event) => [event.ticket_id, event]));
  for (const ticket of zendesk.tickets) {
    if (changed.has(ticket.id)) {
      const event = last.get(ticket.id);
      assert.equal(event?.at, new Date(ticket.updated_at).toISOString());
      assert.equal(event.status, ticket.status);
    }
  }
});

test("a deleted ticket is not reported, and hides none of the others", async () => {
  const { add, later, look, take } = world();
  const zendesk = add("work");
  const spam = zendesk.create();
  await look();
  zendesk.remove(spam);
  const next = zendesk.create();
  await later();
  assert.deepEqual(kindsOf(take()), [`${next.id} created`]);
});

test("a name given to another person's account starts from now there", async () => {
  const { add, connected, later, look, take } = world();
  const zendesk = add("work");
  zendesk.create(HOUR);
  await look();
  zendesk.create();
  connected.change("work", { identity: { id: "somebody", name: "eve" } });
  await later();
  assert.deepEqual(take(), []);
  zendesk.create();
  await later();
  await later();
  assert.deepEqual(kindsOf(take()), ["3 created"]);
});

test("only the accounts a person names are asked", async () => {
  const { add, look, sent } = world({ eventAccounts: ["home"] });
  add("work").create();
  add("home").create();
  await look();
  assert.deepEqual(
    sent.map(({ account }) => account),
    ["home"]
  );
});

test("what is kept of a removed account goes, another's stays", async () => {
  const { add, connected, kept, later, look, run } = world();
  add("work").create(HOUR);
  add("home").create(HOUR);
  await look();
  await later();
  assert.ok(kept("work").every((each) => each !== undefined));
  connected.remove("work");
  await run(
    call(onAccountRemoved, {
      input: { account: "work", service: "zendesk", status: "removed" },
    })
  );
  assert.ok(kept("work").every((each) => (each ?? null) === null));
  assert.ok(kept("home").every((each) => (each ?? null) !== null));
});

test("what a first look alone kept of a removed account goes too", async () => {
  const { add, connected, kept, look, run } = world();
  add("work").create(HOUR);
  await look();
  assert.ok(kept("work").every((each) => (each ?? null) !== null));
  connected.remove("work");
  await run(
    call(onAccountRemoved, {
      input: { account: "work", service: "zendesk", status: "removed" },
    })
  );
  assert.ok(kept("work").every((each) => (each ?? null) === null));
});

test("no word of a ticket is in an event, in the logs or in anything written to state, also while raises fail", async () => {
  let isLost = true;
  const { add, clock, later, logs, look, lookOn, stateCalls, take } = world({
    loses: () => isLost,
  });
  const zendesk = add("work");
  const all = range(140).map((n) => zendesk.create(HOUR + n, "open"));
  // As a status Zendesk does not have would be: a text like any other.
  zendesk.create(HOUR).odd = { status: WORDS };
  await look();
  for (const ticket of all) {
    clock.pass(1);
    zendesk.change(ticket, "solved");
  }
  zendesk.create().odd = { status: WORDS };
  zendesk.create().odd = { status: null };
  const held = await later();
  // What failed waits in the due list, written beside the bookmark.
  assert.ok(
    held.looks?.some(
      ({ codes }) => codes?.includes("raise_failed") === true
    ) === true
  );
  const due = stateCalls.filter((each) => each.includes("#due"));
  assert.ok(due.some((each) => each.includes(`work/${all.at(-1)?.id}/`)));
  isLost = false;
  await lookOn();
  assert.ok(take().length > 100);
  const written = [...stateCalls, logs()].join("\n");
  assert.ok(written.includes("solved"));
  assert.ok(!written.includes(WORDS));
});
