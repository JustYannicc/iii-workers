// What changed between what the last look saw and a new look at the memberships, with event ids
// that say which occurrence a change is, and that a held cursor asks again under the same ids.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Struct } from "effect";

import { diff } from "../src/changes.ts";
import type { Cursor } from "../src/changes.ts";
import type { MembershipEvent } from "../src/events.ts";
import type { Membership } from "../src/shapes.ts";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const HOUR = 3_600_000;

const membership = (
  id: string,
  fields: Partial<Membership> = {}
): Membership => ({
  campaign: {
    id: `c-${id}`,
    name: `Creator ${id}`,
    url: `https://www.patreon.com/${id}`,
  },
  currently_entitled_amount_cents: 500,
  id,
  patron_status: "active_patron",
  pledge_relationship_start: "2025-01-01T00:00:00Z",
  tiers: [{ id: "t1", title: "Supporter" }],
  will_pay_amount_cents: 500,
  ...fields,
});

/** One look after `before`: the events it finds, and the cursor once they all went out. */
const look = (
  before: Cursor | undefined,
  now: readonly Membership[],
  options: {
    readonly at?: number;
    readonly epoch?: string;
    readonly skipped?: readonly string[];
  } = {}
) => {
  const found = diff(before, now, {
    account: "personal",
    at: options.at ?? NOW,
    epoch: options.epoch ?? "e1",
    lapseDays: 3,
    skipped: options.skipped ?? [],
  });
  return { events: found.changes, next: found.cursor };
};

const changes = (events: readonly MembershipEvent[]) =>
  events.map(({ change, changed, membership_id }) =>
    changed === undefined
      ? `${membership_id}:${change}`
      : `${membership_id}:${change}:${changed.join("+")}`
  );

const idsOf = (events: readonly MembershipEvent[]) =>
  events.map(({ event_id }) => event_id);

/** Each look in turn, from a starting point; every id found. */
const ids = (looks: readonly (readonly Membership[])[]) => {
  let cursor = look(undefined, looks[0] ?? []).next;
  const found: string[] = [];
  for (const now of looks.slice(1)) {
    const { events, next } = look(cursor, now);
    found.push(...idsOf(events));
    cursor = next;
  }
  return found;
};

const ofKind = (kind: string) => (id: string) => id.includes(`:${kind}:`);

await test("the first look records a starting point and finds nothing, lapses included", () => {
  const cancelled = membership("b", {
    next_charge_date: "2026-12-13T00:00:00Z",
    will_pay_amount_cents: 0,
  });
  const first = look(undefined, [membership("a"), cancelled]);
  assert.deepEqual(first.events, []);
  // The lapse open at the start is part of the starting point: the next look does not raise it.
  assert.deepEqual(look(first.next, [membership("a"), cancelled]).events, []);
});

await test("a new or rejoined membership started, a gone or former one ended, and tier, status or amount changed", () => {
  const first = look(undefined, [
    membership("a"),
    membership("b"),
    membership("c"),
    membership("d"),
    membership("f", { patron_status: "former_patron" }),
  ]);
  const { events } = look(first.next, [
    membership("a", {
      tiers: [{ id: "t2", title: "Patron" }],
      will_pay_amount_cents: 1000,
    }),
    membership("b", { patron_status: "former_patron" }),
    membership("d", { patron_status: "declined_patron" }),
    membership("e"),
    membership("f"),
  ]);
  // A declined payment also opens a lapse, with an id of its own.
  assert.deepEqual(changes(events), [
    "a:changed:tier+amount",
    "b:ended",
    "d:changed:status",
    "d:lapsing",
    "e:started",
    "f:started",
    "c:ended",
  ]);
  // What a listed membership's event says of its status; one no longer listed says none.
  assert.deepEqual(
    events.map(({ patron_status }) => patron_status ?? "left out"),
    [
      "active_patron",
      "former_patron",
      "declined_patron",
      "declined_patron",
      "active_patron",
      "active_patron",
      "left out",
    ]
  );
});

await test("declined, fine, declined, fine, declined: every change has its own id", () => {
  const declined = membership("a", { patron_status: "declined_patron" });
  const fine = membership("a");
  assert.deepEqual(
    ids([[fine], [declined], [fine], [declined], [fine], [declined]]).filter(
      ofKind("changed")
    ),
    [
      "patreon:personal:membership:a:changed:e1.1",
      "patreon:personal:membership:a:changed:e1.2",
      "patreon:personal:membership:a:changed:e1.3",
      "patreon:personal:membership:a:changed:e1.4",
      "patreon:personal:membership:a:changed:e1.5",
    ]
  );
});

await test("asked again from a held cursor, a change keeps its id whatever else changed meanwhile and whenever asked", () => {
  const start = look(undefined, [membership("a"), membership("b")]).next;
  const declined = membership("a", { patron_status: "declined_patron" });
  const once = look(start, [declined, membership("b")]);
  // The cursor is held: b changes, and the look is asked again a day later from the same cursor.
  const again = look(
    start,
    [declined, membership("b", { will_pay_amount_cents: 900 })],
    { at: NOW + 24 * HOUR }
  );
  assert.deepEqual(idsOf(once.events), [
    "patreon:personal:membership:a:changed:e1.1",
    "patreon:personal:membership:a:lapsing:e1.1",
  ]);
  assert.deepEqual(idsOf(again.events), [
    "patreon:personal:membership:a:changed:e1.1",
    "patreon:personal:membership:a:lapsing:e1.1",
    "patreon:personal:membership:b:changed:e1.1",
  ]);
  // The cursor that moves past them carries the counters on: the next change takes the next id.
  const after = look(again.next, [membership("a"), membership("b")]);
  assert.deepEqual(idsOf(after.events), [
    "patreon:personal:membership:a:changed:e1.2",
    "patreon:personal:membership:b:changed:e1.2",
  ]);
});

await test("a lapse comes within lapse_days by the clock, and its id depends on the cursor, not on when it was asked", () => {
  const ending = membership("a", {
    next_charge_date: "2026-12-16T12:00:00Z",
    will_pay_amount_cents: 0,
  });
  const start = look(undefined, [membership("a")]).next;
  // Five days ahead: the cancellation is a change, the lapse not yet.
  const early = look(start, [ending]);
  assert.deepEqual(changes(early.events), ["a:changed:amount"]);
  // Asked again from the same cursor two and three days later: the lapse, under one id.
  const later = look(start, [ending], { at: NOW + 48 * HOUR });
  const latest = look(start, [ending], { at: NOW + 72 * HOUR });
  assert.deepEqual(idsOf(later.events), idsOf(latest.events));
  assert.deepEqual(idsOf(latest.events), [
    "patreon:personal:membership:a:changed:e1.1",
    "patreon:personal:membership:a:lapsing:e1.1",
  ]);
});

await test("an end, a rejoin, and a new run of pledging between two looks are each their own event", () => {
  assert.deepEqual(ids([[membership("a")], [], [membership("a")]]), [
    "patreon:personal:membership:a:ended:e1.1",
    "patreon:personal:membership:a:started:e1.2",
  ]);
  assert.deepEqual(
    ids([
      [membership("a")],
      [membership("a", { pledge_relationship_start: "2026-12-01T00:00:00Z" })],
    ]),
    ["patreon:personal:membership:a:started:e1.1"]
  );
});

await test("a lapse is raised once while it lasts, and each new lapse has its own id", () => {
  const ok = membership("a");
  const lapsing = (date: string) =>
    membership("a", {
      next_charge_date: date,
      patron_status: "declined_patron",
    });
  const far = membership("b", {
    next_charge_date: "2027-01-11T00:00:00Z",
    will_pay_amount_cents: 0,
  });
  assert.deepEqual(
    ids([
      [ok, far],
      [lapsing("2026-12-12T00:00:00Z"), far],
      [lapsing("2026-12-12T00:00:00Z"), far],
      [ok, far],
      [lapsing("2026-12-13T00:00:00Z"), far],
    ]).filter(ofKind("lapsing")),
    [
      "patreon:personal:membership:a:lapsing:e1.1",
      "patreon:personal:membership:a:lapsing:e1.2",
    ]
  );
});

await test("tiers missing from one look are not a change, and the next look with tiers sees one", () => {
  const first = look(undefined, [membership("a")]).next;
  const without = look(first, [Struct.omit(membership("a"), ["tiers"])]);
  assert.deepEqual(without.events, []);
  const moved = look(without.next, [
    membership("a", { tiers: [{ id: "t2", title: "Patron" }] }),
  ]);
  assert.deepEqual(changes(moved.events), ["a:changed:tier"]);
});

await test("a held cursor asked once with tiers and once without finds one change under one id", () => {
  const start = look(undefined, [membership("a")]).next;
  const withTiers = membership("a", {
    patron_status: "declined_patron",
    tiers: [{ id: "t2", title: "Patron" }],
  });
  const tiered = look(start, [withTiers]);
  const untiered = look(start, [Struct.omit(withTiers, ["tiers"])]);
  assert.deepEqual(changes(tiered.events), [
    "a:changed:status+tier",
    "a:lapsing",
  ]);
  assert.deepEqual(changes(untiered.events), ["a:changed:status", "a:lapsing"]);
  assert.deepEqual(idsOf(tiered.events), idsOf(untiered.events));
  // Moved on without tiers, the tier change is the next change, under the next id.
  const after = look(untiered.next, [withTiers]);
  assert.deepEqual(idsOf(after.events), [
    "patreon:personal:membership:a:changed:e1.2",
  ]);
});

await test("the cursor keeps fingerprints and counters, never what Patreon said", () => {
  const first = look(undefined, [membership("a")]).next;
  const { next } = look(first, [
    membership("a", {
      campaign_lifetime_support_cents: 12_345,
      last_charge_status: "Declined",
      patron_status: "declined_patron",
      will_pay_amount_cents: 777,
    }),
  ]);
  const kept = JSON.stringify(next);
  for (const word of [
    "Creator a",
    "Supporter",
    "declined_patron",
    "777",
    "12345",
    "Declined",
    "2025-01-01",
    "t1",
  ]) {
    assert.ok(!kept.includes(word), `the cursor holds ${word}`);
  }
});

await test("a cursor cleared and started again never gives an id already used", () => {
  const declined = [membership("a", { patron_status: "declined_patron" })];
  const before = look(undefined, [membership("a")], { epoch: "e1" }).next;
  const cleared = look(undefined, [membership("a")], { epoch: "e2" }).next;
  const [first] = look(before, declined).events;
  const [again] = look(cleared, declined).events;
  assert.equal(first?.event_id, "patreon:personal:membership:a:changed:e1.1");
  assert.equal(again?.event_id, "patreon:personal:membership:a:changed:e2.1");
});

await test("a membership this look could not read is kept as recorded, not ended", () => {
  const before = look(undefined, [membership("a"), membership("c")]).next;
  const { events, next } = look(before, [membership("a")], {
    skipped: ["c"],
  });
  assert.deepEqual(events, []);
  assert.deepEqual(next.memberships.c, before.memberships.c);
});

await test("a membership skipped at the starting point raises nothing once it can be read", () => {
  const start = look(undefined, [membership("a")], { skipped: ["b"] }).next;
  assert.deepEqual(start.unread, ["b"]);
  const { events, next } = look(start, [membership("a"), membership("b")]);
  assert.deepEqual(events, []);
  assert.deepEqual(next.unread, []);
});

await test("after the starting point, a new membership first seen skipped starts once it can be read", () => {
  const start = look(undefined, [membership("a")]).next;
  const skippedLook = look(start, [membership("a")], { skipped: ["b"] });
  assert.deepEqual(skippedLook.events, []);
  assert.deepEqual(skippedLook.next.unread, []);
  const readable = look(skippedLook.next, [membership("a"), membership("b")]);
  assert.deepEqual(changes(readable.events), ["b:started"]);
});

await test("a membership unread at the starting point, gone and back, starts", () => {
  const start = look(undefined, [membership("a")], { skipped: ["b"] }).next;
  const gone = look(start, [membership("a")]).next;
  assert.deepEqual(gone.unread, []);
  const back = look(gone, [membership("a"), membership("b")]);
  assert.deepEqual(changes(back.events), ["b:started"]);
});
