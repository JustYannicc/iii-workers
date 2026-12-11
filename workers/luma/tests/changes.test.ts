// What counts as a change between two looks, as plain data.
import assert from "node:assert/strict";
import { test } from "node:test";

import { eventChanges, guestChanges, sourceChanges } from "../src/changes.ts";
import type { Seen, SeenGuest } from "../src/contracts.ts";

const seen = (over: Partial<Seen> = {}): Seen => ({
  end_at: "2027-01-15T21:00:00.000Z",
  id: "evt-A",
  name: "Meetup",
  place: "Main Hall",
  registration_open: true,
  spots_remaining: 5,
  start_at: "2027-01-15T18:00:00.000Z",
  url: "https://luma.com/a",
  waitlist: true,
  ...over,
});

const kinds = (found: readonly { kind: string }[]) => found.map((f) => f.kind);

await test("a new time and place is one event.changed naming both", () => {
  const [change, ...rest] = eventChanges(
    seen(),
    seen({ place: "Other Hall", start_at: "2027-01-15T19:00:00.000Z" })
  );
  assert.equal(rest.length, 0);
  assert.equal(change?.kind, "event.changed");
  assert.deepEqual(change?.fields, ["time", "place"]);
  assert.equal(change?.before?.place, "Main Hall");
});

await test("the same instant written differently is no change", () => {
  assert.deepEqual(
    eventChanges(seen(), seen({ start_at: "2027-01-15T18:00:00Z" })),
    []
  );
});

await test("registration opening and closing", () => {
  assert.deepEqual(
    kinds(eventChanges(seen({ registration_open: false }), seen())),
    ["registration.opened"]
  );
  assert.deepEqual(
    kinds(eventChanges(seen(), seen({ registration_open: false }))),
    ["registration.closed"]
  );
});

await test("a full event with a place again is spot.freed, unless registration is closed", () => {
  assert.deepEqual(
    kinds(
      eventChanges(seen({ spots_remaining: 0 }), seen({ spots_remaining: 1 }))
    ),
    ["spot.freed"]
  );
  assert.deepEqual(
    kinds(
      eventChanges(
        seen({ spots_remaining: 0 }),
        seen({ spots_remaining: null })
      )
    ),
    ["spot.freed"]
  );
  assert.deepEqual(
    kinds(
      eventChanges(
        seen({ spots_remaining: 0 }),
        seen({ registration_open: false, spots_remaining: 2 })
      )
    ),
    ["registration.closed"]
  );
  assert.deepEqual(
    eventChanges(seen({ spots_remaining: 3 }), seen({ spots_remaining: 4 })),
    []
  );
});

await test("across a source: added, changed, and gone before it started is cancelled", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  const gone = seen({ id: "evt-Gone" });
  const ended = seen({
    end_at: "2026-12-01T21:00:00Z",
    id: "evt-Ended",
    start_at: "2026-12-01T18:00:00Z",
  });
  const { found, next } = sourceChanges(
    { "evt-A": seen(), "evt-Ended": ended, "evt-Gone": gone },
    {
      "evt-A": seen({ name: "Meetup (moved)" }),
      "evt-New": seen({ id: "evt-New" }),
    },
    now
  );
  assert.deepEqual(kinds(found).toSorted(), [
    "event.added",
    "event.canceled",
    "event.changed",
  ]);
  assert.equal(
    found.find((f) => f.kind === "event.canceled")?.event.id,
    "evt-Gone"
  );
  assert.deepEqual(Object.keys(next).toSorted(), ["evt-A", "evt-New"]);
});

await test("a read cut short by paging keeps, and does not cancel, what it did not reach", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  const late = seen({ id: "evt-Late", start_at: "2027-06-01T18:00:00Z" });
  const missing = seen({ id: "evt-Missing", start_at: "2027-01-10T18:00:00Z" });
  const { found, next } = sourceChanges(
    { "evt-A": seen(), "evt-Late": late, "evt-Missing": missing },
    { "evt-A": seen() },
    now,
    { horizon: "2027-01-15T18:00:00.000Z" }
  );
  assert.deepEqual(
    found.map((f) => `${f.kind}:${f.event.id}`),
    ["event.canceled:evt-Missing"]
  );
  assert.deepEqual(Object.keys(next).toSorted(), ["evt-A", "evt-Late"]);
});

const person = (
  status: SeenGuest["status"],
  checked_in = false
): SeenGuest => ({
  checked_in,
  email: "ada@example.com",
  id: "gst-1",
  name: "Ada",
  status,
});

await test("guests: registering, being approved, checking in; an invitation alone is nothing", () => {
  const event = seen();
  assert.deepEqual(
    kinds(guestChanges(event, {}, { "gst-1": person("approved") })),
    ["guest.registered"]
  );
  assert.deepEqual(guestChanges(event, {}, { "gst-1": person("invited") }), []);
  assert.deepEqual(
    kinds(
      guestChanges(
        event,
        { "gst-1": person("invited") },
        { "gst-1": person("pending_approval") }
      )
    ),
    ["guest.registered"]
  );
  const approved = guestChanges(
    event,
    { "gst-1": person("pending_approval") },
    { "gst-1": person("approved") }
  );
  assert.deepEqual(kinds(approved), ["guest.updated"]);
  assert.equal(approved[0]?.guest_before?.status, "pending_approval");
  assert.deepEqual(
    kinds(
      guestChanges(
        event,
        { "gst-1": person("approved") },
        { "gst-1": person("approved", true) }
      )
    ),
    ["guest.updated"]
  );
  assert.deepEqual(
    kinds(
      guestChanges(
        event,
        { "gst-1": person("invited") },
        { "gst-1": person("declined") }
      )
    ),
    ["guest.updated"]
  );
});
