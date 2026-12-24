// What happens between the look and the change: an event somebody changed meanwhile is left alone,
// Google is told which version a change is meant for, and guests a change lost all the same are named.
// And two calendars of one name, which only their ids tell apart.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  CannotTellVersion,
  ChangedMeanwhile,
  deleteAnyEvent,
  deleteCalendar,
  deleteEvent,
  describeDeleteCalendar,
  describeMoveAny,
  describeTransferCalendar,
  duplicateAnyEvent,
  getEvent,
  listEvents,
  moveAnyEvent,
  moveEvent,
  NotWhatWasApproved,
  respond,
  transferCalendar,
  updateAnyCalendar,
  updateAnyEvent,
  updateCalendar,
  updateEvent,
} from "../src/contracts.ts";
import { fingerprintOf } from "../src/fingerprint.ts";
import { service } from "../src/service.ts";
import { allowed, denied, lineOf, runs, untyped } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at, functions, google, withConnect } from "./harness.ts";
import type { Fields } from "./there.ts";
import {
  BO,
  CALENDAR,
  CY,
  GARDEN_ID,
  INVITED,
  LISTED,
  MET,
  MINE_ALONE,
  OWN,
  RIGHTS_NOW,
  TEAM_ID,
  there,
} from "./there.ts";

const team = {
  account: "work",
  calendar_id: TEAM_ID,
  calendar_name: "Team",
};
const which = { account: "work", calendar_id: TEAM_ID, id: "e1" };
const met = {
  ...team,
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
};
/** The version `events::get` gives of an event. */
const versionOf = (event: Fields) => ({ version: fingerprintOf(event) });

const moved = {
  destination: GARDEN_ID,
  destination_name: "Team",
  has_label_now: false,
  public_destination: false,
};

/** Every change of an event, on one that `event` is, in calendars nobody else has. */
const changes = (route: (event: Fields) => Route) => [
  {
    guard: '"1"',
    name: "update",
    run: async () =>
      await runs(updateEvent, { ...which, summary: "Beds" }, route(OWN)),
  },
  {
    guard: '"1"',
    name: "delete",
    run: async () => await runs(deleteEvent, which, route(OWN)),
  },
  {
    name: "move",
    run: async () =>
      await runs(moveEvent, { ...which, destination: GARDEN_ID }, route(OWN)),
  },
  {
    guard: '"1"',
    name: "update-any",
    run: async () =>
      await allowed(
        updateAnyEvent,
        {
          ...met,
          ...versionOf(MET),
          public_calendar: false,
          summary: "Beds",
        },
        route(MET)
      ),
  },
  {
    guard: '"1"',
    name: "delete-any",
    run: async () =>
      await allowed(
        deleteAnyEvent,
        { ...met, ...versionOf(MET), status_now: null },
        route(MET)
      ),
  },
  {
    name: "move-any",
    run: async () =>
      await allowed(
        moveAnyEvent,
        { ...met, ...versionOf(MET), ...moved },
        route(MET)
      ),
  },
  {
    guard: '"1"',
    name: "respond",
    run: async () =>
      await allowed(
        respond,
        {
          ...met,
          guests_now: 1,
          organizer_now: "bo@example.com",
          response: "accepted",
          ...versionOf(INVITED),
        },
        route(INVITED)
      ),
  },
];

for (const { guard, name, run } of changes((event) =>
  there({ event, rules: MINE_ALONE })
)) {
  test(`${name} ${guard === undefined ? "sends no version, which Google does not document for it" : "says which version of the event it is meant for"}`, async () => {
    const { changes: sent, result } = await run();
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      sent.map(({ headers }) => headers?.["if-match"]),
      [guard]
    );
  });
}

/** The event with another text than the one that was read. */
const newer = (event: Fields) =>
  there({
    event: { ...event, description: "Bring a spade", etag: '"2"' },
    rules: MINE_ALONE,
  });
/** An event of which Google does not say its own version. */
const unsaid = ({ etag: _etag, ...event }: Fields) =>
  there({ event, rules: MINE_ALONE });

/** The event, which somebody changes after the first look at it. */
const changing = (event: Fields): Route => {
  const now = there({ event, rules: MINE_ALONE });
  const then = newer(event);
  let looks = 0;
  return (asked) => {
    if (!asked.path.endsWith("/events/e1")) {
      return now(asked);
    }
    looks += 1;
    return looks === 1 ? now(asked) : then(asked);
  };
};

for (const { name, run } of changes(changing)) {
  test(`${name} does nothing to an event that was changed after the look at it`, async () => {
    const { changes: sent, failure } = await run();
    assert.ok(failure instanceof ChangedMeanwhile, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  });
}

const copied = {
  ...met,
  ...RIGHTS_NOW,
  ...versionOf(MET),
  destination: GARDEN_ID,
  destination_name: "Team",
  public_destination: false,
  public_details: false,
};
const held = versionOf(OWN);

test("an event changed while the person decided is left alone, whatever they approved", async () => {
  const asking = changes(newer).filter(
    ({ name }) => name.endsWith("-any") || name === "respond"
  );
  assert.equal(asking.length, 4);
  for (const run of [
    ...asking.map((each) => each.run),
    async () => await allowed(duplicateAnyEvent, copied, newer(MET)),
    // A change that asks nobody is held to the version too, when the caller names it.
    async () =>
      await runs(
        updateEvent,
        { ...which, ...held, summary: "Beds" },
        newer(OWN)
      ),
    async () => await runs(deleteEvent, { ...which, ...held }, newer(OWN)),
    async () =>
      await runs(
        moveEvent,
        { ...which, ...held, destination: GARDEN_ID },
        newer(OWN)
      ),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one approval at a time.
    const { changes: sent, failure } = await run();
    assert.ok(failure instanceof ChangedMeanwhile, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  }
});

test("a version that cannot be one is refused before anybody is asked", async () => {
  const plain = { ...met, status_now: null };
  // Without one, an empty one, and Google's own with its quotes.
  for (const input of [
    plain,
    { ...plain, version: "" },
    { ...plain, version: '"1"' },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await denied(
      untyped(deleteAnyEvent),
      input,
      there({ event: MET })
    );
    assert.ok(failure !== undefined && "code" in failure);
    assert.equal(failure.code, "invalid_input");
    assert.deepEqual(sent, []);
  }
});

test("without a version named, a change that asks nobody is meant for the event as it is", async () => {
  const { changes: sent, result } = await runs(
    updateEvent,
    { ...which, summary: "Beds" },
    newer(OWN)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent[0]?.headers?.["if-match"], '"2"');
});

/** The event once every guest answered, and Google counted that. */
const answered = (event: Fields) => ({
  ...event,
  attendees: (isGuests(event.attendees) ? event.attendees : [])
    .map((guest) => ({
      ...guest,
      additionalGuests: 1,
      comment: "Will be late",
      responseStatus: "tentative",
    }))
    // In whatever order Google then gives them.
    .toReversed(),
  etag: '"7"',
  htmlLink: "https://www.google.com/calendar/event?eid=e1&ctz=UTC",
  reminders: { overrides: [{ method: "popup", minutes: 5 }] },
  sequence: 4,
  updated: "2026-12-08T09:00:00Z",
});
const isGuests = Schema.is(
  Schema.Array(Schema.Record(Schema.String, Schema.Json))
);

test("a guest's answer while the person decides costs no second approval", async () => {
  const later = changes((event) =>
    there({ event: answered(event), rules: MINE_ALONE })
  ).filter(({ name }) => name.endsWith("-any") || name === "respond");
  for (const { guard, run } of later) {
    // oxlint-disable-next-line no-await-in-loop -- one approval at a time.
    const { changes: sent, result } = await run();
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      sent.map(({ headers }) => headers?.["if-match"]),
      [guard === undefined ? undefined : '"7"']
    );
  }
  assert.equal(later.length, 4);
});

test("an answer given after the first look goes back to Google as it is by then", async () => {
  const now = there({ event: MET });
  const then = there({ event: answered(MET) });
  let looks = 0;
  const { changes: sent, result } = await allowed(
    updateAnyEvent,
    {
      ...met,
      ...versionOf(MET),
      ...RIGHTS_NOW,
      add_guests: ["di@example.com"],
      public_calendar: false,
    },
    (asked) => {
      looks += asked.path.endsWith("/events/e1") ? 1 : 0;
      return looks > 1 ? then(asked) : now(asked);
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [change] = sent;
  assert.equal(change?.headers?.["if-match"], '"7"');
  const { attendees } = answered(MET);
  assert.deepEqual(at(change?.body, "attendees"), [
    ...attendees,
    { email: "di@example.com" },
  ]);
});

// Whatever a person would want to know of, and a field nobody here knows yet.
const ADA = MET.attendees.slice(0, 1);
const OTHERS: readonly Fields[] = [
  { summary: "Pots" },
  { description: "Bring a spade" },
  { location: "Garden" },
  { start: { dateTime: "2026-12-09T09:00:00-06:00" } },
  { end: { dateTime: "2026-12-09T12:00:00-06:00" } },
  { attendees: [...ADA, BO] },
  { attendees: [...MET.attendees, { email: "di@example.com" }] },
  { attendees: [...ADA, { ...BO, optional: true }, CY] },
  { attendeesOmitted: true },
  { organizer: { email: "bo@example.com" } },
  { guestsCanModify: true },
  { guestsCanInviteOthers: false },
  { guestsCanSeeOtherGuests: false },
  { visibility: "private" },
  { transparency: "transparent" },
  { recurrence: ["RRULE:FREQ=DAILY"] },
  { status: "tentative" },
  { hangoutLink: "https://meet.google.com/abc-defg-hij" },
  { conferenceData: { conferenceId: "abc-defg-hij" } },
  { attachments: [{ fileUrl: "https://drive.google.com/open?id=f1" }] },
  { eventType: "outOfOffice" },
  { extendedProperties: { shared: { room: "4" } } },
  { somethingGoogleAddsLater: { deep: [1] } },
];
for (const other of OTHERS) {
  const [field = ""] = Object.keys(other);
  test(`another ${field} is another version, and the approved change stops: ${JSON.stringify(other).slice(0, 60)}`, async () => {
    const { changes: sent, failure } = await allowed(
      deleteAnyEvent,
      { ...met, ...versionOf(MET), status_now: null },
      there({ event: { ...MET, ...other } })
    );
    assert.ok(failure instanceof ChangedMeanwhile, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  });
}

test("a version is the same whatever order Google's fields come in, and without its signature", () => {
  const event = { ...MET, conferenceData: { conferenceId: "a", notes: "n" } };
  const reordered = Object.fromEntries(Object.entries(event).toReversed());
  assert.equal(fingerprintOf(reordered), fingerprintOf(event));
  assert.equal(
    fingerprintOf({
      ...event,
      conferenceData: { ...event.conferenceData, signature: "x1" },
    }),
    fingerprintOf(event)
  );
});

/** The event as Google writes it in a list asked for in this zone. */
const inTokyo = (event: Fields): Fields => ({
  ...event,
  end: { dateTime: "2026-12-10T02:00:00+09:00", timeZone: "America/Chicago" },
  start: { dateTime: "2026-12-10T01:00:00+09:00", timeZone: "America/Chicago" },
});

test("an event read in another time zone is the same version, and the approved change goes through", async () => {
  const world = there({ event: MET });
  const { run } = withConnect(
    functions(),
    google((asked) =>
      asked.path.endsWith("/events") && asked.query?.timeZone === "Asia/Tokyo"
        ? { items: [inTokyo(MET)] }
        : world(asked)
    )
  );
  const result = await run(
    Effect.all([
      call(getEvent, which),
      call(listEvents, {
        account: "work",
        calendar_id: TEAM_ID,
        time_zone: "Asia/Tokyo",
      }),
    ])
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [alone, { events }] = result.success;
  const [listed] = events;
  assert.notDeepEqual(listed?.when, alone.when);
  assert.equal(listed?.version, alone.version);
  const { changes: sent } = await allowed(
    deleteAnyEvent,
    { ...met, status_now: null, version: alone.version },
    world
  );
  assert.equal(sent.length, 1);
});

test("the zone an event was written in, and a day instead of a time, are other versions", () => {
  const { dateTime } = OWN.start;
  const versions = [
    OWN,
    { ...OWN, start: { dateTime, timeZone: "America/Denver" } },
    { ...OWN, start: { dateTime } },
    { ...OWN, start: { date: "2026-12-09" } },
    // Without its offset a time is no moment, and stays as it is written.
    { ...OWN, start: { dateTime: "2026-12-09T10:00:00" } },
    { ...OWN, originalStartTime: OWN.start },
  ].map(fingerprintOf);
  assert.equal(new Set(versions).size, versions.length);
});

/** The event with a conference Google was asked for. */
const making = (createRequest: Fields, more: Fields = {}) =>
  fingerprintOf({ ...OWN, conferenceData: { createRequest, ...more } });

test("how far Google is with a conference is no version, the conference is", () => {
  const asked = { requestId: "r1" };
  const pending = making({ ...asked, status: { statusCode: "pending" } });
  assert.equal(
    making({ ...asked, status: { statusCode: "success" } }),
    pending
  );
  assert.notEqual(making({ requestId: "r2" }), pending);
  assert.notEqual(making(asked, { conferenceId: "abc-defg-hij" }), pending);
});

// A move sends no version of Google's, so it needs none: the last look says what the event is.
for (const { name, run } of changes(unsaid).filter(
  ({ guard }) => guard !== undefined
)) {
  test(`${name} does nothing while Google does not say its own version`, async () => {
    const { changes: sent, failure } = await run();
    assert.ok(failure instanceof CannotTellVersion, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  });
}

test("Google's refusal of another version says that nothing was done, and any other refusal stays", async () => {
  for (const [status, tag] of [
    [412, "ChangedMeanwhile"],
    [403, "ServiceRefused"],
  ] as const) {
    const { run } = withConnect(
      functions(),
      (asked) =>
        asked.method === "GET"
          ? google(there())(asked)
          : { body: { error: { code: status } }, status },
      { service: service.service }
    );
    // oxlint-disable-next-line no-await-in-loop -- one answer of Google's after the other.
    const [changed, deleted] = await Promise.all([
      run(call(updateEvent, { ...which, summary: "Beds" })),
      run(call(deleteEvent, which)),
    ]);
    assert.ok(changed._tag === "Failure" && deleted._tag === "Failure");
    assert.deepEqual([changed.failure._tag, deleted.failure._tag], [tag, tag]);
  }
});

test("guests a change lost, or whose answer it reset, are named", async () => {
  const plants = { ...met, ...versionOf(MET), public_calendar: false };
  const inviting = { ...plants, ...RIGHTS_NOW, add_guests: ["di@example.com"] };
  const di = { email: "di@example.com", responseStatus: "needsAction" };
  const lostBy = async (
    answers: typeof Schema.Json.Type,
    input: typeof updateAnyEvent.input.Type = inviting
  ) => {
    const { result } = await allowed(
      updateAnyEvent,
      input,
      there({ answers, event: MET })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success.lost;
  };
  const kept = MET.attendees;
  assert.deepEqual(await lostBy({ ...MET, attendees: [...kept, di] }), []);
  // Bo is gone, and Cy, who had accepted, is asked again.
  assert.deepEqual(
    await lostBy({
      ...MET,
      attendees: [
        ...kept.slice(0, 1),
        { ...CY, responseStatus: "needsAction" },
        di,
      ],
    }),
    [
      {
        email: "bo@example.com",
        response_now: null,
        response_was: "needsAction",
      },
      {
        email: "cy@example.com",
        response_now: "needsAction",
        response_was: "accepted",
      },
    ]
  );
  // An answer given meanwhile is not lost, nor is a guest the call takes off.
  assert.deepEqual(
    await lostBy(
      {
        ...MET,
        attendees: [...kept.slice(0, 1), { ...BO, responseStatus: "declined" }],
      },
      { ...plants, remove_guests: ["cy@example.com"] }
    ),
    []
  );
  // What Google leaves out is never read as nobody lost.
  assert.equal(await lostBy(OWN), null);
  assert.equal(await lostBy({ ...MET, attendeesOmitted: true }), null);
  // A call that changes no guest sends none, so it can lose none.
  assert.equal(await lostBy(MET, { ...plants, summary: "Beds" }), undefined);
});

const garden = { ...LISTED, id: GARDEN_ID, summary: "Garden" };
const giving = {
  ...team,
  new_owner: "bo@example.com",
  owner_now: "ada@example.com",
};

test("one of several calendars of a name is deleted or given away only when the person read how many", async () => {
  const lists = [
    // By its own name, by the one the person gave it, and in other letters; hidden ones count.
    [[LISTED, { ...garden, summary: "Team" }], 2],
    [[LISTED, { ...garden, hidden: true, summaryOverride: "team " }], 2],
    [[LISTED, garden], undefined],
    // One that is not in the list, such as another person's, counts too.
    [[{ ...garden, summary: "Team" }], 2],
  ] as const;
  for (const [list, called_so_now] of lists) {
    const google_has = there({ calendar: CALENDAR, list });
    const wrong = called_so_now === undefined ? 2 : undefined;
    for (const [contract, input] of [
      [deleteCalendar, team],
      [transferCalendar, giving],
    ] as const) {
      const counted = (count: number | undefined) =>
        count === undefined ? input : { ...input, called_so_now: count };
      const run = async (count: number | undefined) =>
        contract === deleteCalendar
          ? await allowed(deleteCalendar, counted(count), google_has)
          : await allowed(
              transferCalendar,
              { ...giving, ...counted(count) },
              google_has
            );
      // oxlint-disable-next-line no-await-in-loop -- one approval at a time.
      const right = await run(called_so_now);
      assert.equal(right.changes.length, 1, contract.id);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const refused = await run(wrong);
      assert.ok(refused.failure instanceof NotWhatWasApproved);
      assert.equal(refused.failure.reason, "same_name");
      assert.deepEqual(refused.changes, []);
    }
  }
});

test("a calendar is not deleted while Google does not say which others there are", async () => {
  const { changes: sent, failure } = await allowed(
    deleteCalendar,
    team,
    (asked) => (asked.path.endsWith("/calendarList") ? {} : there()(asked))
  );
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.reason, "same_name");
  assert.deepEqual(sent, []);
});

test("the line says that others are called the same, with the id", async () => {
  assert.equal(
    await lineOf(describeDeleteCalendar, { ...team, called_so_now: 2 }),
    'Delete the calendar "Team" (id c_team1), one of 2 called that, FOR GOOD, with every event in it, for everyone who has it. As account "work"'
  );
  assert.equal(
    await lineOf(describeTransferCalendar, { ...giving, called_so_now: 3 }),
    'Give the calendar "Team" (id c_team1), one of 3 called that, owned by "ada@example.com", to "bo@example.com", who then owns it and alone can delete it. As account "work"'
  );
});

test("a series with guests moves between calendars of two names, whose ids go where room is short", async () => {
  const input = {
    ...met,
    ...versionOf(MET),
    ...moved,
    destination_name: "Garden and greenhouse",
    has_label_now: true,
    repeats_now: true,
    summary_now: "Weekly meeting about the plants",
  };
  const line = await lineOf(describeMoveAny, input);
  assert.doesNotMatch(line, /\(id|REFUSED|refused/u);
  assert.match(line, /"Team".*"Garden and greenhouse"/u);
  // With room, the ids are there: another calendar in the list may have the same name.
  assert.match(
    await lineOf(describeMoveAny, {
      ...met,
      ...versionOf(MET),
      ...moved,
      destination_name: "Garden",
      guests_now: 0,
      summary_now: "Pots",
    }),
    /"Team" \(id c_team1\).*"Garden" \(id …_garden1\)/u
  );
  assert.match(
    await lineOf(describeMoveAny, {
      ...met,
      ...versionOf(MET),
      ...moved,
    }),
    /"Team" \(id c_team1\).*"Team" \(id …_garden1\)/u
  );
});

test("a label id given twice is refused, and nothing is changed", async () => {
  const event_labels = [{ id: "l1" }, { id: "l2" }, { id: "l1" }];
  const twice = [
    await runs(
      updateCalendar,
      { account: "work", calendar_id: TEAM_ID, event_labels },
      there()
    ),
    await runs(
      updateAnyCalendar,
      { ...team, event_labels, labels_gone: [], public_calendar: false },
      there()
    ),
  ];
  for (const { changes: sent, failure } of twice) {
    assert.ok(failure !== undefined && "code" in failure);
    assert.equal(failure.code, "invalid_input");
    assert.deepEqual(sent, []);
  }
});

test("before's label ids, given back, take off the label a change added", async () => {
  const labels = CALENDAR.labelProperties.eventLabels;
  const added = { backgroundColor: "#0000ff", id: "l3", name: "New" };
  const changed = await runs(
    updateCalendar,
    {
      account: "work",
      calendar_id: TEAM_ID,
      event_labels: [
        { id: "l1" },
        { id: "l2" },
        { color: added.backgroundColor, name: added.name },
      ],
    },
    there()
  );
  assert.ok(changed.result._tag === "Success");
  const { before } = changed.result.success;
  const undone = await allowed(
    updateAnyCalendar,
    {
      ...team,
      event_labels: (before?.event_labels ?? []).map(({ id }) => ({ id })),
      labels_gone: ["New"],
      public_calendar: false,
    },
    there({
      calendar: {
        ...CALENDAR,
        labelProperties: { eventLabels: [...labels, added] },
      },
    })
  );
  assert.deepEqual(
    undone.changes.map(({ body }) => body),
    [{ labelProperties: { eventLabels: labels } }]
  );
});
