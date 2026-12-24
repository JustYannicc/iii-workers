// What happens between the look and the change: an event somebody changed meanwhile is left alone,
// Google is told which version a change is meant for, and guests a change lost all the same are named.
// And two calendars of one name, which only their ids tell apart.
import assert from "node:assert/strict";

import type { Schema } from "effect";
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
import { service } from "../src/service.ts";
import { allowed, lineOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { functions, google, withConnect } from "./harness.ts";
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
  version: '"1"',
  summary_now: "Plants",
};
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
        { ...met, public_calendar: false, summary: "Beds" },
        route(MET)
      ),
  },
  {
    guard: '"1"',
    name: "delete-any",
    run: async () =>
      await allowed(deleteAnyEvent, { ...met, status_now: null }, route(MET)),
  },
  {
    name: "move-any",
    run: async () =>
      await allowed(moveAnyEvent, { ...met, ...moved }, route(MET)),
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

/** The event, which somebody changes after the first look at it. */
const changing = (event: Fields): Route => {
  const now = there({ event, rules: MINE_ALONE });
  const then = there({ event: { ...event, etag: '"2"' }, rules: MINE_ALONE });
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

/** An event Google says is another version than the one the person read. */
const newer = (event: Fields) =>
  there({ event: { ...event, etag: '"2"' }, rules: MINE_ALONE });
/** An event of which Google does not say the version. */
const unsaid = ({ etag: _etag, ...event }: Fields) =>
  there({ event, rules: MINE_ALONE });

const copied = {
  ...met,
  destination: GARDEN_ID,
  destination_name: "Team",
  public_destination: false,
  public_details: false,
};
const HELD = '"1"';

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
        { ...which, summary: "Beds", version: HELD },
        newer(OWN)
      ),
    async () =>
      await runs(deleteEvent, { ...which, version: HELD }, newer(OWN)),
    async () =>
      await runs(
        moveEvent,
        { ...which, destination: GARDEN_ID, version: HELD },
        newer(OWN)
      ),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one approval at a time.
    const { changes: sent, failure } = await run();
    assert.ok(failure instanceof ChangedMeanwhile, JSON.stringify(failure));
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
  assert.equal(result.success.version, '"2"');
  assert.equal(sent[0]?.headers?.["if-match"], '"2"');
});

for (const { name, run } of changes(unsaid)) {
  test(`${name} does nothing while Google does not say which version it is`, async () => {
    const { changes: sent, failure } = await run();
    assert.ok(failure instanceof CannotTellVersion, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  });
}

test("a version Google says at the first look only is no version either", async () => {
  let looks = 0;
  const { changes: sent, failure } = await runs(deleteEvent, which, (asked) => {
    if (asked.path.endsWith("/events/e1")) {
      looks += 1;
    }
    return (looks > 1 ? unsaid(OWN) : there())(asked);
  });
  assert.ok(failure instanceof CannotTellVersion, JSON.stringify(failure));
  assert.deepEqual(sent, []);
});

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
  const plants = { ...met, public_calendar: false };
  const inviting = { ...plants, add_guests: ["di@example.com"] };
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
    'Give the calendar "Team" (id c_team1), one of 3 called that, owned by "ada@example.com", to "bo@example.com", who then owns it. As account "work"'
  );
});

test("a series with guests moves between calendars of two names, whose ids go where room is short", async () => {
  const input = {
    ...met,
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
      ...moved,
      destination_name: "Garden",
      guests_now: 0,
      summary_now: "Pots",
    }),
    /"Team" \(id c_team1\).*"Garden" \(id …_garden1\)/u
  );
  assert.match(
    await lineOf(describeMoveAny, { ...met, ...moved }),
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
