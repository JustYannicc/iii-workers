// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesOf } from "./approvals.ts";
import { BOS, GARDEN_ID, RIGHTS_NOW, TEAM_ID, INVITING_NOW } from "./there.ts";

interface Case {
  readonly id: string;
  /** Names of the input's fields that no sample gives. */
  readonly missing: () => readonly string[];
  /** The line of the call as it is, and of each sample, by what the sample gives. */
  readonly lines: (crowded: boolean) => Promise<{
    readonly plain: string;
    readonly samples: readonly (readonly [string, string])[];
  }>;
}

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** Every property a JSON schema names, at any depth. */
const propertiesOf = (schema: Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(propertiesOf);
  }
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" && isObject(value) ? Object.keys(value) : []),
    ...propertiesOf(value),
  ]);
};

const keysOf = (value: Json): readonly string[] => {
  if (isList(value)) {
    return value.flatMap(keysOf);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [key, ...keysOf(each)])
    : [];
};

/**
 * Samples for every field of a contract: each a change of `plain` whose line has to differ from
 * `plain`'s and from every other sample's. `crowd` makes the line a long one.
 */
const fields = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  plain: I,
  crowd: Partial<I>,
  samples: { readonly [K in keyof I]-?: readonly Partial<I>[] }
): Case => {
  const all = Object.values<readonly Partial<I>[]>(samples).flat();
  return {
    id: contract.id,
    lines: async (crowded) => {
      const start = crowded ? { ...plain, ...crowd } : plain;
      const [first = "", ...rest] = await linesOf(describe, [
        start,
        ...all.map((sample) => ({ ...start, ...sample })),
      ]);
      return {
        plain: first,
        samples: all.map(
          (sample, at) => [JSON.stringify(sample), rest[at] ?? ""] as const
        ),
      };
    },
    missing: () => {
      const given = new Set([...Object.keys(samples), ...keysOf(jsonOf(all))]);
      const { definitions, schema } = Schema.toJsonSchemaDocument(
        contract.input
      );
      return propertiesOf(jsonOf([schema, definitions])).filter(
        (name) => !given.has(name)
      );
    },
  };
};

// What the person knows an event or a calendar by is in the line, and is held against Google before
// anything changes. An event's own id says nothing to them.
const KNOWN_BY_ITS_NAME: readonly never[] = [];

const LONG = "Road trip ".repeat(25);
const account = [{ account: "work" }];
const onCalendar = {
  account,
  calendar_id: [{ calendar_id: BOS }, { calendar_id: GARDEN_ID }],
  calendar_name: [{ calendar_name: "Garden" }],
};
const called_so_now = [{ called_so_now: 2 }, { called_so_now: 3 }];
const onEvent = {
  ...onCalendar,
  guests_now: [{ guests_now: 3 }, { guests_now: 0 }],
  id: KNOWN_BY_ITS_NAME,
  organizer_now: [{ organizer_now: "di@example.com" }],
  repeats_now: [{ repeats_now: true }],
  start_now: [{ start_now: "2026-12-09T11:00:00-06:00" }],
  summary_now: [{ summary_now: "Pots" }, { summary_now: null }],
  // Which version it is says nothing to a person; it holds the event to all they read of it.
  version: KNOWN_BY_ITS_NAME,
};
const send_updates = [
  { send_updates: "all" as const },
  { send_updates: "none" as const },
];
const public_calendar = [{ public_calendar: true }];
const public_destination = [{ public_destination: true }];
const calendar = { calendar_id: TEAM_ID, calendar_name: "Team" };
const event = {
  ...calendar,
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  version: "0123456789abcdef0123456789abcdef",
  summary_now: "Plants",
};
const when = {
  end: "2026-12-10T12:00",
  start: "2026-12-10T11:00",
  time_zone: "America/Chicago",
};
const times = {
  end: [{ end: "2026-12-10T13:00:00-06:00" }],
  start: [{ start: "2026-12-10T10:00:00-06:00" }],
  time_zone: [{ time_zone: "Asia/Tokyo" }],
};
const url = "https://drive.google.com/open?id=f1";
const extras = {
  attachments: [
    { attachments: [{ file_url: url }] },
    { attachments: [{ file_url: `${url}2` }] },
    { attachments: [{ file_url: url, title: "Agenda" }] },
  ],
  color_id: [{ color_id: "5" }, { color_id: "" }],
  description: [{ description: "Bring gloves" }],
  guests_can_invite_others: [
    { guests_can_invite_others: true },
    { guests_can_invite_others: false },
  ],
  guests_can_modify: [
    { guests_can_modify: true },
    { guests_can_modify: false },
  ],
  guests_can_see_other_guests: [
    { guests_can_see_other_guests: true },
    { guests_can_see_other_guests: false },
  ],
  label_id: [{ label_id: "l1" }, { label_id: "" }],
  location: [{ location: "Garden" }],
  meet: [{ meet: true as const }],
  recurrence: [{ recurrence: ["RRULE:FREQ=DAILY"] }, { recurrence: [] }],
  reminders: [
    { reminders: [{ method: "popup" as const, minutes: 5 }] },
    { reminders: [{ method: "email" as const, minutes: 5 }] },
    { reminders: [{ method: "popup" as const, minutes: 10 }] },
    { reminders: [] },
  ],
  visibility: [
    { visibility: "public" as const },
    { visibility: "private" as const },
    { visibility: "default" as const },
  ],
};
/** An event with a link in its description. */
const LINKED = {
  description: [
    {
      place: "example.com",
      shown_as: "example.org",
      unseen: true as const,
    },
  ],
  files: [],
  location: [],
};
const withLinks = [
  { ...INVITING_NOW, add_guests: ["cy@example.com"], links_now: LINKED },
];
/** The rights as they are now go with a call that gives one, or invites somebody. */
const withNow = <A extends object>(samples: readonly A[]) =>
  samples.map((sample) => ({ ...RIGHTS_NOW, ...sample }));
const changedRights = {
  guests_can_invite_others: withNow(extras.guests_can_invite_others),
  guests_can_invite_others_now: [
    {
      ...INVITING_NOW,
      add_guests: ["cy@example.com"],
      guests_can_invite_others_now: false,
    },
  ],
  guests_can_modify: withNow(extras.guests_can_modify),
  guests_can_modify_now: [
    {
      ...RIGHTS_NOW,
      guests_can_modify_now: true,
      guests_can_see_other_guests: false,
    },
  ],
  guests_can_see_other_guests: withNow(extras.guests_can_see_other_guests),
};
const roles = (["none", "freeBusyReader", "writer", "owner"] as const).map(
  (role) => ({ role })
);

const cases: readonly Case[] = [
  fields(
    contracts.createAnyEvent,
    contracts.describeCreateAny,
    {
      ...calendar,
      ...when,
      attendees: ["bo@example.com"],
      public_calendar: false,
      summary: "Plants",
    },
    { summary: LONG },
    {
      ...onCalendar,
      ...times,
      ...extras,
      attendees: [{ attendees: ["di@example.com"] }],
      // Left out it is the same: guests may, and the line says so.
      guests_can_invite_others: [{ guests_can_invite_others: false }],
      id: [{ id: "abcde1" }],
      optional_attendees: [{ optional_attendees: ["cy@example.com"] }],
      public_calendar,
      send_updates,
      summary: [{ summary: "Pots" }],
    }
  ),
  fields(
    contracts.updateAnyEvent,
    contracts.describeUpdateAny,
    { ...event, public_calendar: false, summary: "Pots" },
    { summary: LONG, summary_now: LONG },
    {
      ...onEvent,
      ...times,
      ...extras,
      ...changedRights,
      add_guests: [{ ...INVITING_NOW, add_guests: ["di@example.com"] }],
      add_optional_guests: [
        { ...INVITING_NOW, add_optional_guests: ["di@example.com"] },
      ],
      links_now: withLinks,
      end_time_zone: [
        { end_time_zone: "Europe/Paris" },
        { end_time_zone: null },
      ],
      time_zone: [{ time_zone: "Asia/Tokyo" }, { time_zone: null }],
      busy: [{ busy: true }, { busy: false }],
      make_optional: [{ make_optional: ["di@example.com"] }],
      make_required: [{ make_required: ["di@example.com"] }],
      may_decline: [{ may_decline: true }],
      public_calendar,
      remove_guests: [{ remove_guests: ["di@example.com"] }],
      reminders: [...extras.reminders, { reminders: null }],
      send_updates,
      summary: [{ summary: "Beds" }],
      whole_series: [{ visibility: "private", whole_series: true }],
    }
  ),
  // The same with only the end given, whose zone is its own before it is time_zone.
  fields(
    contracts.updateAnyEvent,
    contracts.describeUpdateAny,
    { ...event, end: "2026-12-09T12:00:00-06:00", public_calendar: false },
    { summary_now: LONG },
    {
      ...onEvent,
      ...extras,
      ...changedRights,
      add_guests: [],
      add_optional_guests: [],
      // Without a guest too many for the line beside a new end.
      links_now: [{ links_now: LINKED }],
      busy: [],
      end: [{ end: "2026-12-12" }],
      end_time_zone: [
        { end_time_zone: "Europe/Paris" },
        { end_time_zone: null },
        { end_time_zone: null, time_zone: "Asia/Tokyo" },
        { end_time_zone: "Europe/Paris", time_zone: "Asia/Tokyo" },
      ],
      make_optional: [],
      make_required: [],
      may_decline: [],
      public_calendar,
      remove_guests: [],
      send_updates,
      start: [{ start: "2026-12-09T11:00:00-06:00" }],
      summary: [{ summary: "Beds" }],
      time_zone: [{ time_zone: "Asia/Tokyo" }],
      whole_series: [{ visibility: "private", whole_series: true }],
    }
  ),
  fields(
    contracts.deleteAnyEvent,
    contracts.describeDeleteAny,
    { ...event, status_now: null },
    { summary_now: LONG },
    {
      ...onEvent,
      send_updates,
      status_now: [
        { status_now: "outOfOffice" },
        { status_now: "workingLocation" },
      ],
    }
  ),
  fields(
    contracts.moveAnyEvent,
    contracts.describeMoveAny,
    {
      ...event,
      destination: TEAM_ID,
      destination_name: "Beds",
      has_label_now: false,
      public_destination: false,
    },
    { summary_now: LONG },
    {
      ...onEvent,
      // Two names tell the calendars apart; the ids are there when both have one.
      calendar_id: [
        { calendar_id: BOS },
        { calendar_id: GARDEN_ID, destination_name: "Team" },
      ],
      destination: [
        { destination: BOS },
        { destination: GARDEN_ID, destination_name: "Team" },
      ],
      destination_name: [{ destination_name: "Paths" }],
      has_label_now: [{ has_label_now: true }],
      public_destination,
      send_updates,
    }
  ),
  fields(
    contracts.duplicateAnyEvent,
    contracts.describeDuplicateAny,
    {
      ...event,
      ...INVITING_NOW,
      public_destination: false,
      public_details: false,
    },
    { summary_now: LONG },
    {
      ...onEvent,
      ...times,
      destination: [
        { destination: BOS, destination_name: "Paths" },
        { destination: GARDEN_ID, destination_name: "Paths" },
      ],
      destination_name: [{ destination_name: "Paths" }],
      guests_can_invite_others_now: [{ guests_can_invite_others_now: false }],
      guests_can_modify_now: [{ guests_can_modify_now: true }],
      guests_now: [{ guests_now: 3 }],
      links_now: [{ links_now: LINKED }],
      public_destination,
      public_details: [{ public_details: true }],
      send_updates,
    }
  ),
  fields(
    contracts.respond,
    contracts.describeRespond,
    { ...event, response: "accepted" },
    { summary_now: LONG },
    {
      ...onEvent,
      comment: [{ comment: "Will be late" }],
      response: [{ response: "declined" }, { response: "tentative" }],
      send_updates,
    }
  ),
  fields(
    contracts.quickAdd,
    contracts.describeQuickAdd,
    { ...calendar, public_calendar: false, text: "Lunch at noon" },
    {},
    {
      ...onCalendar,
      public_calendar,
      send_updates,
      text: [{ text: "Lunch at one" }],
    }
  ),
  fields(
    contracts.createOutOfOffice,
    contracts.describeOutOfOffice,
    { ...when, public_calendar: false },
    { summary: LONG },
    {
      ...times,
      account,
      auto_decline: [{ auto_decline: "all" }, { auto_decline: "new" }],
      decline_message: [{ decline_message: "Away" }],
      public_calendar,
      summary: [{ summary: "At sea" }],
    }
  ),
  fields(
    contracts.createDecliningFocusTime,
    contracts.describeDecliningFocusTime,
    { ...when, auto_decline: "none", public_calendar: false },
    { summary: LONG },
    {
      ...times,
      account,
      auto_decline: [{ auto_decline: "all" }, { auto_decline: "new" }],
      chat_status: [
        { chat_status: "available" },
        { chat_status: "doNotDisturb" },
      ],
      decline_message: [{ decline_message: "Busy" }],
      public_calendar,
      summary: [{ summary: "Writing" }],
    }
  ),
  fields(
    contracts.setWorkingLocation,
    contracts.describeWorkingLocation,
    { ...when, public_calendar: false, where: "office" },
    { label: LONG },
    {
      ...times,
      account,
      building_id: [{ building_id: "b1" }],
      label: [{ label: "Chicago" }],
      public_calendar,
      where: [{ where: "home" }, { where: "elsewhere" }],
    }
  ),
  fields(
    contracts.updateAnyCalendar,
    contracts.describeUpdateCalendarAny,
    { ...calendar, labels_gone: [], public_calendar: false, summary: "Ours" },
    { description: LONG },
    {
      ...onCalendar,
      description: [{ description: "Beds and paths" }, { description: "" }],
      event_labels: [
        { event_labels: [] },
        { event_labels: [{ id: "l1" }] },
        { event_labels: [{ color: "#ff0000" }] },
        { event_labels: [{ color: "#00ff00" }] },
        { event_labels: [{ color: "#ff0000", name: "Client" }] },
        { event_labels: [{ color: "#ff0000", id: "l1", name_now: null }] },
        { event_labels: [{ color: "#ff0000", id: "l1", name_now: "Trip" }] },
      ],
      labels_gone: [
        { labels_gone: ["Client"] },
        { labels_gone: ["Client", "Trip"] },
        { labels_gone: null },
      ],
      location: [{ location: "Chicago" }],
      public_calendar,
      summary: [{ summary: "Beds" }],
      time_zone: times.time_zone,
      working_hours: [
        { working_hours: { enabled: false, times: [] } },
        { working_hours: { enabled: true, times: [] } },
        {
          working_hours: {
            enabled: true,
            times: [{ day: "monday", end_minute: 1020, start_minute: 540 }],
          },
        },
        {
          working_hours: {
            enabled: true,
            times: [{ day: "friday", end_minute: 1020, start_minute: 540 }],
          },
        },
        {
          working_hours: {
            enabled: true,
            times: [{ day: "monday", end_minute: 1000, start_minute: 540 }],
          },
        },
        {
          working_hours: {
            enabled: true,
            times: [{ day: "monday", end_minute: 1020, start_minute: 545 }],
          },
        },
      ],
    }
  ),
  fields(
    contracts.deleteCalendar,
    contracts.describeDeleteCalendar,
    { ...calendar },
    {},
    { ...onCalendar, called_so_now }
  ),
  fields(
    contracts.clearCalendar,
    contracts.describeClearCalendar,
    { address_now: "ada@example.com", calendar_name: "Team" },
    {},
    {
      account,
      address_now: [{ address_now: "bo@example.com" }],
      calendar_name: onCalendar.calendar_name,
    }
  ),
  fields(
    contracts.transferCalendar,
    contracts.describeTransferCalendar,
    {
      ...calendar,
      new_owner: "bo@example.com",
      owner_now: "ada@example.com",
    },
    {},
    {
      ...onCalendar,
      called_so_now,
      new_owner: [{ new_owner: "di@example.com" }],
      owner_now: [{ owner_now: "cy@example.com" }],
    }
  ),
  fields(
    contracts.removeListEntry,
    contracts.describeRemoveListEntry,
    { calendar_id: TEAM_ID, name_now: "Team" },
    {},
    {
      account,
      calendar_id: onCalendar.calendar_id,
      name_now: [{ name_now: "Garden" }],
    }
  ),
  fields(
    contracts.shareCalendar,
    contracts.describeShare,
    {
      ...calendar,
      role: "reader",
      scope_type: "user",
      scope_value: "bo@example.com",
    },
    {},
    {
      ...onCalendar,
      notify: [{ notify: false }],
      role: [...roles, { role: "writerWithoutPrivateAccess" }],
      scope_type: [
        { scope_type: "group" },
        { scope_type: "domain" },
        { scope_type: "default" },
      ],
      scope_value: [{ scope_value: "di@example.com" }],
    }
  ),
  fields(
    contracts.updateRule,
    contracts.describeUpdateRule,
    {
      ...calendar,
      role: "reader",
      role_now: "writerWithoutPrivateAccess",
      rule_id: "user:bo@example.com",
    },
    {},
    {
      ...onCalendar,
      notify: [{ notify: false }],
      role: roles,
      role_now: [{ role_now: "writer" }, { role_now: "owner" }],
      rule_id: [
        { rule_id: "user:di@example.com" },
        { rule_id: "domain:example.com" },
        { rule_id: "default" },
      ],
    }
  ),
  fields(
    contracts.deleteRule,
    contracts.describeDeleteRule,
    { ...calendar, rule_id: "user:bo@example.com" },
    {},
    { ...onCalendar, rule_id: [{ rule_id: "user:di@example.com" }] }
  ),
  fields(
    contracts.restoreEvent,
    contracts.describeRestoreEvent,
    { id: "e1" },
    {},
    { account, calendar_id: onCalendar.calendar_id, id: [{ id: "e2" }] }
  ),
  fields(
    contracts.proposeTime,
    contracts.describeProposeTime,
    { ...when, id: "e1" },
    { comment: LONG },
    {
      ...times,
      account,
      calendar_id: onCalendar.calendar_id,
      comment: [{ comment: "Later?" }],
      id: [{ id: "e2" }],
    }
  ),
  fields(
    contracts.changeOwner,
    contracts.describeChangeOwner,
    { id: "e1", new_owner: "bo@example.com" },
    {},
    {
      account,
      calendar_id: onCalendar.calendar_id,
      id: [{ id: "e2" }],
      new_owner: [{ new_owner: "di@example.com" }],
    }
  ),
  fields(
    contracts.emailGuests,
    contracts.describeEmailGuests,
    { body: "Bring gloves", id: "e1" },
    { body: LONG },
    {
      account,
      body: [{ body: "Bring boots" }],
      calendar_id: onCalendar.calendar_id,
      id: [{ id: "e2" }],
      include_declined: [{ include_declined: true }],
      subject: [{ subject: "Plants" }],
    }
  ),
  fields(
    contracts.createAppointmentSchedule,
    contracts.describeCreateAppointmentSchedule,
    {
      availability: [{ day: "monday", end_minute: 1020, start_minute: 540 }],
      duration_minutes: 30,
      summary: "Advice",
    },
    { summary: LONG },
    {
      account,
      availability: [
        {
          availability: [
            { day: "friday", end_minute: 1020, start_minute: 540 },
          ],
        },
      ],
      buffer_minutes: [{ buffer_minutes: 5 }],
      description: [{ description: "Beds" }],
      duration_minutes: [{ duration_minutes: 45 }],
      from: [{ from: "2026-12-10" }],
      location: [{ location: "Garden" }],
      max_per_day: [{ max_per_day: 4 }],
      meet: [{ meet: true }],
      summary: [{ summary: "Help" }],
      time_zone: times.time_zone,
      to: [{ to: "2026-12-20" }],
    }
  ),
  fields(
    contracts.subscribeUrl,
    contracts.describeSubscribeUrl,
    { url: "https://example.com/a.ics" },
    { summary_override: LONG },
    {
      account,
      color: [{ color: "#ff0000" }],
      summary_override: [{ summary_override: "Moon" }],
      url: [{ url: "https://example.com/b.ics" }],
    }
  ),
];

test("every function that asks the person is gone through here", () => {
  const asking = Object.values(contracts).flatMap((each) =>
    "approvalDescribe" in each && each.approvalDescribe !== undefined
      ? [each.id]
      : []
  );
  assert.deepEqual(
    [...new Set(cases.map(({ id }) => id))].toSorted(),
    asking.toSorted()
  );
});

for (const [at, { id: ofId, lines, missing }] of cases.entries()) {
  const id = `${ofId} (${at + 1})`;
  test(`${id}: every field it takes changes the line`, async () => {
    assert.deepEqual(missing(), []);
    const { plain, samples } = await lines(false);
    const seen = new Map([[plain, "the plain call"]]);
    for (const [sample, line] of samples) {
      assert.doesNotMatch(line, /refused/iu, sample);
      assert.equal(seen.get(line), undefined, `${sample} is not in: ${line}`);
      seen.set(line, sample);
    }
  });

  test(`${id}: beside a long text every field is still there, or the call is refused`, async () => {
    const { plain, samples } = await lines(true);
    for (const [sample, line] of samples) {
      assert.ok(line.length <= 256, line);
      assert.notEqual(line, plain, sample);
    }
  });
}
