// What asks the person first: nothing is sent without their approval of exactly that call, nothing
// is changed when the event or calendar is not what they read about, and what goes to Google once
// both hold. The lines they read are here too.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  clearCalendar,
  createAnyEvent,
  createDecliningFocusTime,
  createOutOfOffice,
  deleteAnyEvent,
  deleteCalendar,
  deleteRule,
  describeClearCalendar,
  describeCreateAny,
  describeDecliningFocusTime,
  describeDeleteAny,
  describeDeleteCalendar,
  describeDeleteRule,
  describeDuplicateAny,
  describeMoveAny,
  describeOutOfOffice,
  describeQuickAdd,
  describeRespond,
  describeShare,
  describeTransferCalendar,
  describeUpdateAny,
  describeUpdateCalendarAny,
  describeUpdateRule,
  describeWorkingLocation,
  duplicateAnyEvent,
  moveAnyEvent,
  NeedsPersonApproval,
  NotWhatWasApproved,
  quickAdd,
  respond,
  setWorkingLocation,
  shareCalendar,
  transferCalendar,
  updateAnyCalendar,
  updateAnyEvent,
  updateRule,
} from "../src/contracts.ts";
import { AS_IT_IS, allowed, denied, lineOf } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at } from "./harness.ts";
import {
  CALENDAR,
  GARDEN_ID,
  GONE_DATE,
  INVITED,
  MET,
  MOVED_DATE,
  OWN,
  PUBLIC,
  SERIES,
  SHARED,
  TEAM_ID,
  there,
  INVITING_NOW,
} from "./there.ts";

const team = {
  account: "work",
  calendar_id: TEAM_ID,
  calendar_name: "Team",
};
const met = {
  ...team,
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  version: AS_IT_IS,
  summary_now: "Plants",
};
const invited = { ...met, guests_now: 1, organizer_now: "bo@example.com" };
const when = {
  end: "2026-12-10T12:00",
  start: "2026-12-10T11:00",
  time_zone: "America/Chicago",
};

/** Everything the event and the calendars are called, and when it is, otherwise. */
const otherwise: Route = there({
  calendar: { ...CALENDAR, summary: "Private" },
  event: { ...MET, summary: "Secret" },
  rules: PUBLIC,
});

interface Case {
  readonly id: string;
  readonly line: string;
  /** The one change sent, as `METHOD path`. */
  readonly change: string;
  readonly approved: () => ReturnType<typeof allowed>;
  readonly denied: () => ReturnType<typeof denied>;
  readonly elsewhere: () => ReturnType<typeof allowed>;
  readonly read: () => Promise<string>;
}

const asking = <I, O, E extends Error & { readonly _tag: string }>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I,
  google: Route,
  change: string,
  line: string
): Case => ({
  approved: async () => await allowed(contract, input, google),
  change,
  denied: async () => await denied(contract, input, google),
  elsewhere: async () => await allowed(contract, input, otherwise),
  id: contract.id,
  line,
  read: async () => await lineOf(describe, input),
});

const TEAM = `/calendar/v3/calendars/${encodeURIComponent(TEAM_ID)}`;
const PRIMARY = "/calendar/v3/calendars/primary";

const cases: readonly Case[] = [
  asking(
    createAnyEvent,
    describeCreateAny,
    {
      ...team,
      ...when,
      attendees: ["bo@example.com"],
      location: "Garden",
      optional_attendees: ["cy@example.com"],
      public_calendar: false,
      summary: "Plants",
    },
    there(),
    `POST ${TEAM}/events`,
    'Create "Plants", 2026-12-10 11:00 to 12:00 (America/Chicago), calendar "Team" (id c_team1), inviting "bo@example.com", inviting as optional "cy@example.com", place "Garden", guests may invite. Mails non-Google guests. As account "work"'
  ),
  asking(
    updateAnyEvent,
    describeUpdateAny,
    {
      ...met,
      ...INVITING_NOW,
      add_guests: ["di@example.com"],
      location: "Garden",
      public_calendar: false,
      remove_guests: ["Bo@example.com"],
      send_updates: "all",
    },
    there({ event: MET }),
    `PATCH ${TEAM}/events/e1`,
    'Change the event "Plants", 2026-12-09 10:00 UTC-6, calendar "Team" (id c_team1), with its 2 guests: invite "di@example.com", TAKE OFF "Bo@example.com", guests may invite others, place "Garden". Google mails the guests. As account "work"'
  ),
  asking(
    deleteAnyEvent,
    describeDeleteAny,
    { ...met, status_now: null },
    there({ event: MET }),
    `DELETE ${TEAM}/events/e1`,
    'Delete "Plants", 2026-12-09 10:00 UTC-6, calendar "Team" (id c_team1), 2 guests: it goes for them too. Bin 30 days, maybe not all, guests then answer again. Mails non-Google guests. As account "work"'
  ),
  asking(
    moveAnyEvent,
    describeMoveAny,
    {
      ...met,
      destination: GARDEN_ID,
      destination_name: "Team",
      has_label_now: false,
      public_destination: false,
      send_updates: "none",
    },
    there({ event: MET }),
    `POST ${TEAM}/events/e1/move`,
    'Move "Plants", 2026-12-09 10:00 UTC-6, calendar "Team" (id c_team1), 2 guests, to calendar "Team" (id …_garden1), new organizer. Old viewers LOSE it, new see it. No mails, some may miss it. As account "work"'
  ),
  asking(
    duplicateAnyEvent,
    describeDuplicateAny,
    {
      ...met,
      ...when,
      ...INVITING_NOW,
      public_destination: false,
      public_details: false,
    },
    there({ event: MET }),
    `POST ${TEAM}/events`,
    'Copy "Plants", 2026-12-09 10:00 UTC-6, calendar "Team" (id c_team1), 2 guests, into the same calendar, 2026-12-10 11:00 to 12:00 (America/Chicago), INVITING them, who may invite. Mails non-Google guests. As account "work"'
  ),
  asking(
    respond,
    describeRespond,
    { ...invited, comment: "Will be late", response: "accepted" },
    there({ event: INVITED }),
    `PATCH ${TEAM}/events/e1`,
    'Answer YES to "Plants" by "bo@example.com", 2026-12-09 10:00 UTC-6, calendar "Team" (id c_team1), 1 guest, guests see note: "Will be late". Organizer is told. Mails non-Google guests. As account "work"'
  ),
  asking(
    quickAdd,
    describeQuickAdd,
    { ...team, public_calendar: false, text: "Lunch with Bo tomorrow 12:30" },
    there(),
    `POST ${TEAM}/events/quickAdd`,
    'Make an event from "Lunch with Bo tomorrow 12:30", calendar "Team" (id c_team1). Google INVITES whoever it reads as a guest, who may invite others. Google mails only guests not on Google Calendar. As account "work"'
  ),
  asking(
    createOutOfOffice,
    describeOutOfOffice,
    {
      account: "work",
      ...when,
      auto_decline: "all",
      decline_message: "Away",
      public_calendar: false,
    },
    there(),
    `POST ${PRIMARY}/events`,
    'Say "Out of office", 2026-12-10 11:00 to 12:00 (America/Chicago), on their calendar, to all who see it, maybe Gmail too. DECLINES all then, accepted ones too, noting "Away"; organizers told. As account "work"'
  ),
  asking(
    createDecliningFocusTime,
    describeDecliningFocusTime,
    { account: "work", ...when, auto_decline: "new", public_calendar: false },
    there(),
    `POST ${PRIMARY}/events`,
    'Block "Focus time", 2026-12-10 11:00 to 12:00 (America/Chicago), on the person\'s primary calendar. DECLINES new invitations then; organizers are told. As account "work"'
  ),
  asking(
    setWorkingLocation,
    describeWorkingLocation,
    {
      account: "work",
      end: "2026-12-11",
      label: "Chicago",
      public_calendar: false,
      start: "2026-12-10",
      where: "office",
    },
    there(),
    `POST ${PRIMARY}/events`,
    'Show that the person works from an office, "Chicago", all day 2026-12-10, to all who see their calendar, even only its busy times. As account "work"'
  ),
  asking(
    updateAnyCalendar,
    describeUpdateCalendarAny,
    {
      ...team,
      event_labels: [
        { color: "#00ff00", id: "l2", name: "Trip", name_now: null },
      ],
      labels_gone: ["Client"],
      public_calendar: false,
      summary: "Ours",
    },
    there({ answers: CALENDAR }),
    `PATCH ${TEAM}`,
    'Change the calendar "Team" (id c_team1), for everyone who has it: call it "Ours", TAKE the label "Client" off every event, labels then: one without a name becomes "Trip" #00ff00. As account "work"'
  ),
  asking(
    deleteCalendar,
    describeDeleteCalendar,
    team,
    there(),
    `DELETE ${TEAM}`,
    'Delete the calendar "Team" (id c_team1) FOR GOOD, with every event in it, for everyone who has it. As account "work"'
  ),
  asking(
    clearCalendar,
    describeClearCalendar,
    {
      account: "work",
      address_now: "ada@example.com",
      calendar_name: "Team",
    },
    there(),
    `POST ${PRIMARY}/clear`,
    'Delete EVERY event of the account\'s primary calendar, "Team" of "ada@example.com", FOR GOOD, those with guests too. As account "work"'
  ),
  asking(
    transferCalendar,
    describeTransferCalendar,
    { ...team, new_owner: "bo@example.com", owner_now: "ada@example.com" },
    there(),
    `POST ${TEAM}/transferOwnership`,
    'Give the calendar "Team" (id c_team1), owned by "ada@example.com", to "bo@example.com", who then owns it and alone can delete it. As account "work"'
  ),
  asking(
    shareCalendar,
    describeShare,
    {
      ...team,
      role: "reader",
      scope_type: "user",
      scope_value: "bo@example.com",
    },
    there({ answers: SHARED[1] ?? null }),
    `POST ${TEAM}/acl`,
    'Share the calendar "Team" (id c_team1) with "bo@example.com": they may then read its events, private ones only as busy. Google emails them. As account "work"'
  ),
  asking(
    updateRule,
    describeUpdateRule,
    {
      ...team,
      notify: false,
      role: "owner",
      role_now: "reader",
      rule_id: "user:bo@example.com",
    },
    there({ answers: SHARED[1] ?? null }),
    `PATCH ${TEAM}/acl/user%3Abo%40example.com`,
    'Change sharing of the calendar "Team" (id c_team1) with "bo@example.com": they may then change all of it and share it (until now read its events, private ones only as busy). Google mails nobody. As account "work"'
  ),
  asking(
    deleteRule,
    describeDeleteRule,
    { ...team, rule_id: "user:bo@example.com" },
    there(),
    `DELETE ${TEAM}/acl/user%3Abo%40example.com`,
    'Stop sharing the calendar "Team" (id c_team1) with "bo@example.com": they can no longer open it, unless another rule or a public calendar lets them. As account "work"'
  ),
];

for (const one of cases) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    const { failure, sent } = await one.denied();
    assert.ok(failure instanceof NeedsPersonApproval, JSON.stringify(failure));
    assert.equal(failure.reason, "not_allowed");
    assert.deepEqual(sent, []);
  });

  test(`${one.id} changes nothing when it is not what the person read, and says no name`, async () => {
    const { changes, failure } = await one.elsewhere();
    assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(failure));
    assert.deepEqual(changes, []);
    assert.doesNotMatch(
      `${failure.message} ${JSON.stringify(failure)}`,
      /example|Plants|Secret|Private|Team/u
    );
  });

  test(`${one.id} sends its one change once approved`, async () => {
    const { changes, result } = await one.approved();
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      changes.map(({ method, path }) => `${method} ${path}`),
      [one.change]
    );
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.read(), one.line);
  });
}

/** Why an approved call was held back, after nothing was changed. */
const held = async (ran: ReturnType<typeof allowed>) => {
  const { changes, failure } = await ran;
  assert.deepEqual(changes, []);
  assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(failure));
  return failure.reason;
};

const change = { ...met, public_calendar: false, summary: "Pots" };

const facts: readonly (readonly [
  string,
  Partial<typeof updateAnyEvent.input.Type>,
  Route,
])[] = [
  ["other_name", { summary_now: "Pots" }, there({ event: MET })],
  [
    "other_time",
    { start_now: "2026-12-09T11:00:00-06:00" },
    there({ event: MET }),
  ],
  [
    "other_organizer",
    { organizer_now: "bo@example.com" },
    there({ event: MET }),
  ],
  ["repeats_or_not", { repeats_now: true }, there({ event: MET })],
  ["other_guests", { guests_now: 1 }, there({ event: MET })],
  ["public_or_not", { public_calendar: true }, there({ event: MET })],
  ["public_or_not", {}, there({ event: MET, rules: PUBLIC })],
  ["declines", { may_decline: true }, there({ event: MET })],
  [
    "other_guests",
    { ...INVITING_NOW, add_guests: ["BO@example.com"] },
    there({ event: MET }),
  ],
  [
    "other_guests",
    { remove_guests: ["zz@example.com"] },
    there({ event: MET }),
  ],
  [
    "other_guests",
    { guests_now: null, remove_guests: ["bo@example.com"] },
    there({ event: { ...MET, attendeesOmitted: true } }),
  ],
  [
    "other_guests",
    { guests_now: 0, repeats_now: true },
    there({
      dates: [GONE_DATE, { ...MOVED_DATE, attendees: MET.attendees }],
      event: SERIES,
    }),
  ],
];

for (const [reason, said, google] of facts) {
  test(`an event is changed only as the person read it: ${reason}, ${JSON.stringify(said)}`, async () => {
    assert.equal(
      await held(allowed(updateAnyEvent, { ...change, ...said }, google)),
      reason
    );
  });
}

test("guests who stay keep their answers, and only those named change", async () => {
  const { changes } = await allowed(
    updateAnyEvent,
    {
      ...met,
      ...INVITING_NOW,
      add_optional_guests: ["di@example.com"],
      make_optional: ["bo@example.com"],
      make_required: ["CY@example.com"],
      public_calendar: false,
    },
    there({ event: MET })
  );
  assert.deepEqual(at(changes[0]?.body, "attendees"), [
    { email: "ada@example.com", responseStatus: "accepted", self: true },
    {
      email: "bo@example.com",
      optional: true,
      responseStatus: "needsAction",
    },
    { email: "cy@example.com", optional: false, responseStatus: "accepted" },
    { email: "di@example.com", optional: true },
  ]);
  assert.equal(changes[0]?.query?.sendUpdates, "externalOnly");
});

test("a change that names no guest sends none, so none can be lost", async () => {
  const { changes, result } = await allowed(
    updateAnyEvent,
    change,
    there({ event: MET })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(at(changes[0]?.body, "attendees"), undefined);
});

test("the guests of single dates count, each once", async () => {
  const { changes, result } = await allowed(
    deleteAnyEvent,
    { ...met, repeats_now: true, status_now: null },
    there({
      dates: [
        GONE_DATE,
        { ...MOVED_DATE, attendees: MET.attendees },
        { ...MOVED_DATE, attendees: MET.attendees, id: "e1_x" },
      ],
      event: SERIES,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(changes.length, 1);
});

test("a label is taken off only when the person read its name", async () => {
  const labels = { ...team, event_labels: [], public_calendar: false };
  assert.equal(
    await held(
      allowed(
        updateAnyCalendar,
        { ...labels, labels_gone: ["Client"] },
        there()
      )
    ),
    "other_labels"
  );
  const { changes } = await allowed(
    updateAnyCalendar,
    { ...labels, labels_gone: ["#00ff00", "Client"] },
    there({ answers: CALENDAR })
  );
  assert.equal(changes.length, 1);
});

test("a calendar is given away only from who the person read, a role changed only from what they read", async () => {
  assert.equal(
    await held(
      allowed(
        transferCalendar,
        { ...team, new_owner: "bo@example.com", owner_now: "cy@example.com" },
        there()
      )
    ),
    "other_owner"
  );
  assert.equal(
    await held(
      allowed(
        updateRule,
        {
          ...team,
          role: "owner",
          role_now: "writer",
          rule_id: "user:bo@example.com",
        },
        there()
      )
    ),
    "other_role"
  );
});

test("an event without a title, for whole days, is the one the person read", async () => {
  const { summary: _none, ...untitled } = OWN;
  const { changes } = await allowed(
    deleteAnyEvent,
    {
      ...met,
      guests_now: 0,
      start_now: "2026-12-24",
      status_now: null,
      summary_now: null,
    },
    there({
      event: {
        ...untitled,
        end: { date: "2026-12-26" },
        start: { date: "2026-12-24" },
      },
    })
  );
  assert.equal(changes.length, 1);
});
