// Whose calendar a write is in, who sees it, and what Google does not say: on somebody else's primary
// calendar nothing is written without asking, and an answer that leaves something out is never read
// as none.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  AsksFirst,
  CannotTellUid,
  createBirthday,
  createEvent,
  createFocusTime,
  deleteAnyEvent,
  deleteEvent,
  describeDeleteAny,
  describeUpdateCalendarAny,
  duplicateEvent,
  FieldNotTaken,
  importEvent,
  importIcs,
  moveEvent,
  SomebodyElsesPrimary,
  updateAnyCalendar,
  updateAnyEvent,
  updateCalendar,
  updateEvent,
  updateListEntry,
} from "../src/contracts.ts";
import { AS_IT_IS, allowed, lineOf, runs, untyped } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at } from "./harness.ts";
import {
  BOS,
  CALENDAR,
  GARDEN_ID,
  MINE_ALONE,
  MOVED_DATE,
  OWN,
  SERIES,
  SHARED,
  TEAM_ID,
  there,
} from "./there.ts";

const when = { end: "2026-12-09T11:00:00Z", start: "2026-12-09T10:00:00Z" };
const plain = { ...when, summary: "Plants" };
const ICS = (...lines: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:u1",
    "DTSTART:20261209T100000Z",
    ...lines,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

/** Google with other rules for the calendar a request is about. */
const rulesBy =
  (rulesOf: (path: string) => typeof SHARED, google: Route = there()): Route =>
  (asked) =>
    asked.path.endsWith("/acl")
      ? { items: rulesOf(asked.path) }
      : google(asked);

/** Google without the calendar's events under a UID. */
const empty: Route = (asked) =>
  asked.path.endsWith("/events") && asked.method === "GET"
    ? { items: [] }
    : there()(asked);

const reasonOf = async (ran: ReturnType<typeof runs>) => {
  const { changes, failure } = await ran;
  assert.deepEqual(changes, []);
  assert.ok(failure instanceof AsksFirst, JSON.stringify(failure));
  return failure.reason;
};

for (const [name, ran] of [
  [
    "making an event",
    async () =>
      await runs(createEvent, { ...plain, calendar_id: BOS }, there()),
  ],
  [
    "changing one that says the calendar organizes it",
    async () =>
      await runs(
        updateEvent,
        { calendar_id: BOS, id: "e1", summary: "x" },
        there()
      ),
  ],
  [
    "recolouring one",
    async () =>
      await runs(
        updateEvent,
        { calendar_id: BOS, color_id: "5", id: "e1" },
        there()
      ),
  ],
  [
    "deleting one",
    async () =>
      await runs(deleteEvent, { calendar_id: BOS, id: "e1" }, there()),
  ],
  [
    "moving one out of it",
    async () =>
      await runs(
        moveEvent,
        { calendar_id: BOS, destination: TEAM_ID, id: "e1" },
        there({ rules: MINE_ALONE })
      ),
  ],
  [
    "moving one into it",
    async () =>
      await runs(
        moveEvent,
        { destination: BOS, id: "e1" },
        there({ rules: MINE_ALONE })
      ),
  ],
  [
    "copying one into it",
    async () =>
      await runs(
        duplicateEvent,
        { destination: BOS, id: "e1" },
        there({ rules: MINE_ALONE })
      ),
  ],
  [
    "copying one within it",
    async () =>
      await runs(duplicateEvent, { calendar_id: BOS, id: "e1" }, there()),
  ],
  [
    "renaming it",
    async () =>
      await runs(updateCalendar, { calendar_id: BOS, summary: "x" }, there()),
  ],
  [
    "making an event in a room's calendar, which nobody can tell from a person's",
    async () =>
      await runs(
        createEvent,
        // check-public: allow-next-line a made-up room, at the address Google gives rooms
        { ...plain, calendar_id: "c_room1@resource.calendar.google.com" },
        there()
      ),
  ],
] as const) {
  test(`somebody else's primary calendar asks: ${name}`, async () => {
    assert.equal(await reasonOf(ran()), "anothers_primary");
  });
}

test("what no function does in somebody else's primary calendar is refused there", async () => {
  const results = await Promise.all([
    runs(importEvent, { ...plain, calendar_id: BOS, ical_uid: "u1" }, empty),
    runs(importIcs, { calendar_id: BOS, ics: ICS() }, empty),
    runs(
      createBirthday,
      { calendar_id: BOS, date: "2026-12-09", summary: "Bo's birthday" },
      empty
    ),
  ]);
  for (const { changes, failure } of results) {
    assert.ok(failure instanceof SomebodyElsesPrimary, JSON.stringify(failure));
    assert.deepEqual(changes, []);
  }
});

test("the person's own view of somebody else's calendar still changes", async () => {
  const reminded = await runs(
    updateEvent,
    { calendar_id: BOS, id: "e1", reminders: [] },
    there()
  );
  assert.equal(reminded.changes.length, 1);
  const hidden = await runs(
    updateListEntry,
    { calendar_id: BOS, hidden: true },
    () => ({ accessRole: "reader", id: BOS })
  );
  assert.equal(hidden.changes.length, 1);
});

test("the account's own calendar by its address, in any case, is its own", async () => {
  const { changes } = await runs(
    createEvent,
    { ...plain, calendar_id: "Ada@example.com" },
    there()
  );
  assert.equal(changes.length, 1);
});

const isTeam = (path: string) => path.includes("team1");

test("an event leaves a calendar others see only once the person approved it", async () => {
  const input = { calendar_id: TEAM_ID, destination: GARDEN_ID, id: "e1" };
  const leaving = rulesBy((path) => (isTeam(path) ? SHARED : MINE_ALONE));
  const arriving = rulesBy((path) => (isTeam(path) ? MINE_ALONE : SHARED));
  assert.equal(
    await reasonOf(runs(moveEvent, input, leaving)),
    "other_calendar"
  );
  assert.equal(
    await reasonOf(runs(moveEvent, input, arriving)),
    "other_calendar"
  );
  const { changes } = await runs(
    moveEvent,
    input,
    there({ rules: MINE_ALONE })
  );
  assert.equal(changes.length, 1);
});

test("an event is made more private without asking only where nobody else has access", async () => {
  const input = { id: "e1", visibility: "private" as const };
  assert.equal(
    await reasonOf(runs(updateEvent, input, there())),
    "hides_details"
  );
  const { changes } = await runs(
    updateEvent,
    input,
    there({ rules: MINE_ALONE })
  );
  assert.equal(at(changes[0]?.body, "visibility"), "private");
  assert.equal(
    await reasonOf(
      runs(
        updateEvent,
        { id: "e1", visibility: "default" },
        there({ event: { ...OWN, visibility: "private" }, rules: MINE_ALONE })
      )
    ),
    "public_event"
  );
});

interface Page {
  readonly items?: readonly { id: string; status: string }[];
}

/** Google whose events under a UID come in these pages, one after the other. */
const pages =
  (...lists: readonly Page[]): Route =>
  (asked) => {
    if (!asked.path.endsWith("/events") || asked.method !== "GET") {
      return there()(asked);
    }
    const page = Number(asked.query?.pageToken ?? 0);
    const answer = lists[page] ?? {};
    return page < lists.length - 1
      ? { ...answer, nextPageToken: `${page + 1}` }
      : { ...answer };
  };
const NONE: Page = { items: [] };
const importing = { ...plain, ical_uid: "u1" };

test("an import follows Google's pages, an empty first one too, before it says a UID is free", async () => {
  const later = await runs(
    importEvent,
    importing,
    pages(NONE, NONE, { items: [{ id: "e9", status: "confirmed" }] })
  );
  assert.deepEqual(later.changes, []);
  assert.equal(at(later.failure, "event_id"), "e9");
  const free = await runs(importEvent, importing, pages(NONE, NONE));
  assert.equal(free.changes.length, 1);
  const file = await runs(
    importIcs,
    { ics: ICS() },
    pages(NONE, { items: [{ id: "e9", status: "cancelled" }] })
  );
  assert.deepEqual(file.changes, []);
  assert.deepEqual(
    file.result._tag === "Success" && file.result.success.already_there,
    [{ deleted: true, id: "e9", uid: "u1" }]
  );
});

test("an import is refused while Google does not say whether the UID is there", async () => {
  const endless = pages(...Array.from({ length: 11 }, () => NONE));
  for (const google of [endless, pages({}), pages(NONE, {})]) {
    // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
    const [one, file] = await Promise.all([
      runs(importEvent, importing, google),
      runs(importIcs, { ics: ICS() }, google),
    ]);
    assert.ok(one.failure instanceof CannotTellUid, JSON.stringify(one));
    assert.deepEqual([...one.changes, ...file.changes], []);
    assert.equal(
      file.result._tag === "Success" && file.result.success.failed.length,
      1
    );
  }
});

test("a file's event marked private, or in a way nobody knows, stays private", async () => {
  for (const [line, visibility] of [
    ["CLASS:PRIVATE", "private"],
    ["CLASS:CONFIDENTIAL", "private"],
    ["CLASS:X-OURS", "private"],
    ["CLASS:PUBLIC", undefined],
    ["SUMMARY:Plants", undefined],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other.
    const { changes } = await runs(importIcs, { ics: ICS(line) }, empty);
    assert.equal(at(changes[0]?.body, "visibility"), visibility, line);
  }
});

/** Google leaving the list out of what it answers at such a path. */
const without =
  (ending: string, google: Route = there()): Route =>
  (asked) =>
    asked.path.endsWith(ending) && asked.method === "GET" ? {} : google(asked);

test("rules, dates, declining and labels Google leaves out are never read as none", async () => {
  assert.equal(
    await reasonOf(runs(createEvent, plain, without("/acl"))),
    "public_calendar"
  );
  assert.equal(
    await reasonOf(
      runs(
        moveEvent,
        { destination: TEAM_ID, id: "e1" },
        without("/acl", there({ rules: MINE_ALONE }))
      )
    ),
    "other_calendar"
  );
  assert.equal(
    await reasonOf(
      runs(
        deleteEvent,
        { id: "e1" },
        without("/events", there({ event: SERIES }))
      )
    ),
    "guests"
  );
  assert.equal(
    await reasonOf(
      runs(
        updateEvent,
        { id: "e1", ...when },
        there({ event: { ...OWN, eventType: "focusTime" } })
      )
    ),
    "declines"
  );
  const { labelProperties: _labels, ...unlabelled } = CALENDAR;
  assert.equal(
    await reasonOf(
      runs(
        updateCalendar,
        { calendar_id: TEAM_ID, event_labels: [{ color: "#ff0000" }] },
        there({ calendar: unlabelled })
      )
    ),
    "labels"
  );
});

test("labels Google does not name are taken off only when the person read that", async () => {
  const { labelProperties: _labels, ...unlabelled } = CALENDAR;
  const input = {
    calendar_id: TEAM_ID,
    calendar_name: "Team",
    event_labels: [],
    public_calendar: false,
  };
  const google = there({ answers: CALENDAR, calendar: unlabelled });
  const none = await allowed(
    updateAnyCalendar,
    { ...input, labels_gone: [] },
    google
  );
  assert.equal(at(none.failure, "reason"), "other_labels");
  assert.deepEqual(none.changes, []);
  const unknown = { ...input, labels_gone: null };
  assert.match(
    await lineOf(describeUpdateCalendarAny, unknown),
    /TAKE labels Google does not name off every event/u
  );
  const { changes } = await allowed(updateAnyCalendar, unknown, google);
  assert.equal(changes.length, 1);
});

test("a label is taken off a calendar with many, those that stay by their number", async () => {
  const many = Array.from({ length: 60 }, (_, count) => ({
    backgroundColor: "#ff0000",
    id: `l${count}`,
    name: `A label with a long name, number ${count}`,
  }));
  const google = there({
    answers: CALENDAR,
    calendar: { ...CALENDAR, labelProperties: { eventLabels: many } },
  });
  const input = {
    calendar_id: TEAM_ID,
    calendar_name: "Team",
    event_labels: many.slice(1).map(({ id }) => ({ id })),
    labels_gone: ["A label with a long name, number 0"],
    public_calendar: false,
  };
  assert.match(
    await lineOf(describeUpdateCalendarAny, input),
    /TAKE the label "A label with a long name, number 0" off every event, labels then: 59 as they are\./u
  );
  const { changes } = await allowed(updateAnyCalendar, input, google);
  assert.equal(changes.length, 1);
  const renamed = { color: "#ff0000", id: "l1", name: "Trip" };
  const { failure } = await allowed(
    updateAnyCalendar,
    {
      ...input,
      event_labels: [
        ...input.event_labels.slice(1),
        { ...renamed, name_now: "Client" },
      ],
    },
    google
  );
  assert.equal(at(failure, "reason"), "other_labels");
});

const known = {
  calendar_id: TEAM_ID,
  calendar_name: "Team",
  guests_now: 0,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  version: AS_IT_IS,
  summary_now: "Plants",
};

test("who sees one date of a series changes only once the person read that it is all of them", async () => {
  const input = {
    ...known,
    id: MOVED_DATE.id,
    public_calendar: false,
    visibility: "private" as const,
  };
  const google = there({ event: MOVED_DATE });
  const { changes, failure } = await allowed(updateAnyEvent, input, google);
  assert.equal(at(failure, "reason"), "one_date");
  assert.deepEqual(changes, []);
  const said = await allowed(
    updateAnyEvent,
    { ...input, whole_series: true },
    google
  );
  assert.equal(said.changes.length, 1);
});

test("a field a function does not take is refused by its name, and changes nothing", async () => {
  const guests = { add_guests: ["bo@example.com"] };
  const renamed = { id: "e1", summary: "Pots" };
  const hidden = { ...when, visibility: "private" };
  const made = await runs(
    untyped(createEvent),
    { ...plain, ...guests },
    there()
  );
  const moved = await runs(
    untyped(moveEvent),
    { destination: TEAM_ID, id: "e1", ...guests },
    there({ rules: MINE_ALONE })
  );
  const copied = await runs(untyped(duplicateEvent), renamed, there());
  const focused = await runs(untyped(createFocusTime), hidden, there());
  const nested = {
    reminders: [{ method: "popup" as const, minutes: 5, sound: "loud" }],
  };
  const reminded = await runs(
    untyped(updateEvent),
    { id: "e1", ...nested },
    there()
  );
  for (const [{ changes, failure }, field] of [
    [made, "add_guests"],
    [moved, "add_guests"],
    [copied, "summary"],
    [focused, "visibility"],
    [reminded, "sound"],
  ] as const) {
    assert.ok(failure instanceof FieldNotTaken, JSON.stringify(failure));
    assert.deepEqual(failure.fields, [field]);
    assert.deepEqual(changes, []);
  }
});

test("an approved call with a field it does not take is refused, and its line says so", async () => {
  const input = {
    ...known,
    "bo@example.com": true,
    comment: "Sorry",
    status_now: null,
  };
  const line = await runs(
    untyped(describeDeleteAny),
    { arguments: input },
    there()
  );
  assert.deepEqual(line.result._tag === "Success" && line.result.success, {
    refused: "it takes no field …, comment",
    summary: 'This will be refused: it takes no field "bo@example.com"',
  });
  const { changes, failure } = await allowed(
    untyped(deleteAnyEvent),
    input,
    there()
  );
  assert.match(String(failure), /it takes no field …, comment/u);
  assert.deepEqual(changes, []);
  // A failure is kept in traces, so it repeats no name that could be a person's words.
  assert.doesNotMatch(String(failure), /example|Sorry/u);
});

test("every guest field a change does not take names the function that does", async () => {
  for (const field of [
    "add_guests",
    "add_optional_guests",
    "attendees",
    "make_optional",
    "make_required",
    "optional_attendees",
    "remove_guests",
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one field after the other.
    const reason = await reasonOf(
      runs(updateEvent, { id: "e1", [field]: ["bo@example.com"] }, there())
    );
    assert.equal(reason, "guests", field);
  }
});

test("an out of office is deleted only once the person read that it is one", async () => {
  const google = there({ event: { ...OWN, eventType: "outOfOffice" } });
  const { changes, failure } = await allowed(
    deleteAnyEvent,
    { ...known, status_now: null },
    google
  );
  assert.equal(at(failure, "reason"), "status_or_not");
  assert.deepEqual(changes, []);
  const input = { ...known, status_now: "outOfOffice" as const };
  assert.match(
    await lineOf(describeDeleteAny, input),
    /, which tells others that the person is away\. The bin/u
  );
  const said = await allowed(deleteAnyEvent, input, google);
  assert.equal(said.changes.length, 1);
});
