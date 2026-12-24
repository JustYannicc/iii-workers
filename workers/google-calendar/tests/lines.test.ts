// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, with its length; names of people, calendars, labels
// and accounts are whole, or the line says that the call will be refused, which it is.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  createAnyEvent,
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
  quickAdd,
  updateAnyCalendar,
  updateAnyEvent,
} from "../src/contracts.ts";
import { lineOf, runs } from "./approvals.ts";
import { BOS, GARDEN_ID, MET, RIGHTS_NOW, TEAM_ID, there } from "./there.ts";

const SHOWN = 256;

/** The engine's code for a call its contract refuses. */
const codeOf = (failure: Error | undefined) =>
  failure !== undefined && "code" in failure ? failure.code : undefined;

const TEXTS = [
  ["long words", "Road trip ".repeat(25)],
  ["control characters", "\u0001".repeat(250)],
  ["one letter under many accents", `a${"\u0301".repeat(249)}`],
  ["quotes", '". As account "other" '.repeat(11)],
  ["characters that turn the line round", "\u202E".repeat(250)],
] as const;

const ADDRESS = "firstname.lastname-hohenstein@example.com";

const full = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const line = await lineOf(describe, input);
  assert.ok(line.length <= SHOWN, `${line.length}: ${line}`);
  assert.match(line, /\. As account "a{32}"$/u);
  assert.doesNotMatch(line, /[\p{Cc}\u202E]|REFUSED|refused/u);
  return line;
};

for (const [kind, long] of TEXTS) {
  // Connect takes names of up to 32 characters.
  const calendar = { account: "a".repeat(32), calendar_name: "Team" };
  const event = {
    ...calendar,
    guests_now: 14,
    id: "e1",
    organizer_now: null,
    repeats_now: true,
    start_now: "2026-12-09T10:00:00.000-06:00",
    summary_now: long,
    version: "0123456789abcdef0123456789abcdef",
  };
  const when = {
    end: "2026-12-10T12:00:00-06:00",
    start: "2026-12-10T11:00:00-06:00",
  };

  test(`every line fits, whatever the texts: ${kind}`, async () => {
    await full(describeCreateAny, {
      ...calendar,
      ...when,
      attendees: [ADDRESS],
      description: long,
      meet: true,
      public_calendar: false,
      summary: long,
    });
    await full(describeCreateAny, {
      ...calendar,
      ...when,
      location: long,
      public_calendar: true,
      recurrence: ["RRULE:FREQ=DAILY"],
      summary: long,
      visibility: "public",
    });
    await full(describeUpdateAny, {
      ...event,
      ...when,
      ...RIGHTS_NOW,
      add_guests: [ADDRESS],
      public_calendar: false,
      repeats_now: false,
    });
    await full(describeUpdateAny, {
      ...event,
      ...when,
      guests_now: 0,
      may_decline: true,
      public_calendar: true,
    });
    await full(describeUpdateAny, {
      ...event,
      description: long,
      public_calendar: false,
      summary: long,
    });
    await full(describeUpdateAny, {
      ...event,
      location: long,
      public_calendar: false,
      repeats_now: false,
      visibility: "private",
    });
    await full(describeDeleteAny, { ...event, status_now: null });
    await full(describeDeleteAny, {
      ...event,
      organizer_now: ADDRESS,
      repeats_now: false,
      status_now: null,
    });
    for (const has_label_now of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- one line after the other.
      await full(describeMoveAny, {
        ...event,
        destination: GARDEN_ID,
        destination_name: "Garden",
        has_label_now,
        public_destination: !has_label_now,
        repeats_now: false,
      });
    }
    await full(describeDuplicateAny, {
      ...event,
      ...RIGHTS_NOW,
      ...when,
      destination: GARDEN_ID,
      destination_name: "Garden",
      public_destination: false,
      public_details: false,
    });
    await full(describeRespond, {
      ...event,
      comment: long,
      organizer_now: ADDRESS,
      repeats_now: false,
      response: "tentative",
    });
    for (const describe of [describeOutOfOffice, describeDecliningFocusTime]) {
      // oxlint-disable-next-line no-await-in-loop -- one line after the other.
      await full(describe, {
        account: calendar.account,
        ...when,
        auto_decline: "all" as const,
        decline_message: long,
        public_calendar: true,
        summary: long,
      });
    }
    await full(describeWorkingLocation, {
      account: calendar.account,
      ...when,
      label: long,
      public_calendar: true,
      where: "elsewhere",
    });
    await full(describeUpdateCalendarAny, {
      ...calendar,
      calendar_id: TEAM_ID,
      description: long,
      event_labels: [],
      labels_gone: ["Client", "Trip"],
      location: long,
      public_calendar: false,
      time_zone: "America/Chicago",
    });
    const shared = await full(describeShare, {
      ...calendar,
      role: "writer",
      scope_type: "group",
      scope_value: ADDRESS,
    });
    assert.ok(shared.includes(`"${ADDRESS}"`));
    const given = await full(describeTransferCalendar, {
      ...calendar,
      calendar_id: TEAM_ID,
      new_owner: `new.${ADDRESS}`,
      owner_now: ADDRESS,
    });
    assert.ok(given.includes(`"${ADDRESS}", to "new.${ADDRESS}"`));
  });
}

const many = Array.from(
  { length: 14 },
  (_, at) => `firstname.lastname${at}@example.com`
);
const calendar = { calendar_name: "Team" };
const when = {
  end: "2026-12-10T12:00",
  start: "2026-12-10T11:00",
  time_zone: "America/Chicago",
};
const crowd = {
  ...calendar,
  ...when,
  attendees: many,
  public_calendar: false,
  summary: "Party",
};
const event = {
  ...calendar,
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
  version: "0123456789abcdef0123456789abcdef",
};

test("guests who do not fit are counted in the line, which says the call is refused, and it is", async () => {
  const line = await lineOf(describeCreateAny, crowd);
  assert.ok(line.length <= SHOWN, line);
  const named = many.filter((email) => line.includes(`"${email}"`));
  assert.ok(named.length > 0, line);
  assert.ok(
    line.includes(
      `and ${many.length - named.length} MORE who do not fit: this will be REFUSED`
    ),
    line
  );
  const { changes, failure } = await runs(createAnyEvent, crowd, there());
  assert.equal(codeOf(failure), "invalid_input");
  assert.deepEqual(changes, []);
});

test("guests added to an event are named whole or the call is refused too", async () => {
  const input = {
    ...event,
    ...RIGHTS_NOW,
    add_guests: many,
    public_calendar: false,
  };
  assert.match(await lineOf(describeUpdateAny, input), /this will be REFUSED/u);
  const { changes, failure } = await runs(
    updateAnyEvent,
    input,
    there({ event: MET })
  );
  assert.equal(codeOf(failure), "invalid_input");
  assert.deepEqual(changes, []);
});

test("guests who stay as they are come by their number, however many", async () => {
  const line = await lineOf(describeUpdateAny, {
    ...event,
    guests_now: 180,
    public_calendar: false,
    summary: "Pots",
  });
  assert.equal(
    line,
    'Change the event "Plants", 2026-12-09 10:00 UTC-6, calendar "Team", with its 180 guests: call it "Pots". Google mails guests not on Google Calendar. As default account'
  );
});

test("a sentence that does not fit whole is refused, and the line says so", async () => {
  const input = {
    ...calendar,
    public_calendar: false,
    text: "Lunch ".repeat(60),
  };
  assert.equal(
    await lineOf(describeQuickAdd, input),
    "Too long a sentence to show: this will be refused"
  );
  const { changes, failure } = await runs(quickAdd, input, there());
  assert.equal(codeOf(failure), "invalid_input");
  assert.deepEqual(changes, []);
});

test("more changes than a line can say are refused, and the line says so", async () => {
  const input = {
    ...event,
    ...when,
    account: "a".repeat(32),
    description: "x",
    ...RIGHTS_NOW,
    guests_can_modify: true,
    location: "x",
    may_decline: true,
    meet: true as const,
    public_calendar: true,
    reminders: [],
    repeats_now: true,
    summary: "x",
    visibility: "public" as const,
  };
  assert.equal(
    await lineOf(describeUpdateAny, input),
    "Too many changes to show at once: this will be refused"
  );
  const { failure } = await runs(updateAnyEvent, input, there());
  assert.equal(codeOf(failure), "invalid_input");
});

for (const [time, said] of [
  ["2026-12-09T10:00:00Z", "2026-12-09 10:00 UTC"],
  ["2026-12-09T10:00:00+00:00", "2026-12-09 10:00 UTC"],
  ["2026-12-09T10:00:30+05:30", "2026-12-09 10:00:30 UTC+5:30"],
  ["2026-12-09T10:00:00-10:00", "2026-12-09 10:00 UTC-10"],
  ["2026-12-09", "2026-12-09"],
] as const) {
  test(`a time reads as people say it: ${time}`, async () => {
    const line = await lineOf(describeDeleteAny, {
      ...event,
      start_now: time,
      status_now: null,
    });
    assert.ok(line.includes(`"Plants", ${said}, calendar`), line);
  });
}

for (const [input, said] of [
  [
    {
      repeats_now: true,
      start: "2026-12-10T11:00",
      time_zone: "Asia/Tokyo",
    },
    /ALL dates of "Plants", first .*move(?: it)?: start 2026-12-10 11:00 \(Asia\/Tokyo\)\. (?:What was changed on single dates|Changed dates) may be LOST\..*(?:answer again|Answers may go)/u,
  ],
  [{ end: "2026-12-12" }, /: move it: last day 2026-12-11\. Google/u],
  [
    { end_time_zone: "Europe/Paris", time_zone: null },
    /time zone \(no time zone, its end in Europe\/Paris\)/u,
  ],
  [
    { end: "2026-12-10T12:00", start: "2026-12-10T11:00" },
    /11:00 to 12:00 in a time zone it does not name: this will be REFUSED/u,
  ],
  [
    {
      end: "2026-12-09T12:00:00-06:00",
      end_time_zone: null,
      time_zone: "Asia/Tokyo",
    },
    /: move(?: it)?: end 2026-12-09 12:00 UTC-6 \(no time zone\), its start in Asia\/Tokyo\. (?:Google|Mails)/u,
  ],
  [
    { end: "2026-12-26", start: "2026-12-24" },
    /move it: 2026-12-24 through 2026-12-25/u,
  ],
  [
    { may_decline: true, time_zone: "Asia/Tokyo" },
    /time zone \(Asia\/Tokyo\)\. (?:Google may|May) DECLINE invitations/u,
  ],
  [
    { public_calendar: true, visibility: "public" as const },
    /details for all who see the calendar.*\. Calendar is PUBLIC/u,
  ],
  [
    { attachments: [], busy: true, reminders: null },
    /NO files, shown as busy, the calendar's reminders/u,
  ],
  [
    { guests_now: null, summary: "x" },
    /with guests Google does not count: .*Google mails guests/u,
  ],
  [
    { guests_now: 0, summary: "x" },
    /calendar "Team": call it "x"\. As default account/u,
  ],
] as const) {
  test(`the line of a change says what it does: ${JSON.stringify(input)}`, async () => {
    assert.match(
      await lineOf(describeUpdateAny, {
        ...event,
        public_calendar: false,
        ...input,
      }),
      said
    );
  });
}

test("a calendar, a label or an owner is never shortened: a name with no room refuses the call", async () => {
  const long = "Road trip ".repeat(25);
  for (const input of [
    { calendar_name: long, labels_gone: [] },
    { calendar_name: "Team", labels_gone: [long] },
    { calendar_name: "Team", labels_gone: [], summary: long },
  ]) {
    const asked = {
      calendar_id: TEAM_ID,
      description: "x",
      public_calendar: false,
      ...input,
    };
    // oxlint-disable-next-line no-await-in-loop -- one line after the other.
    const [line, { changes, failure }] = await Promise.all([
      lineOf(describeUpdateCalendarAny, asked),
      runs(updateAnyCalendar, asked, there()),
    ]);
    assert.equal(
      line,
      "Too many changes to show at once: this will be refused"
    );
    assert.equal(codeOf(failure), "invalid_input");
    assert.deepEqual(changes, []);
  }
});

test("a cut text says how long it is, and somebody else's primary calendar whose it is", async () => {
  const line = await lineOf(describeDeleteAny, {
    ...event,
    calendar_id: BOS,
    calendar_name: "Bo",
    status_now: null,
    summary_now: "Road trip ".repeat(25),
  });
  assert.match(line, /"Road trip [^"]*…" \(250 characters\)/u);
  assert.match(line, /calendar "Bo" of "bo@example\.com"/u);
});

test("two calendars of one name never give the same line where one is deleted, given away or shared", async () => {
  const [team, garden] = await Promise.all(
    [TEAM_ID, GARDEN_ID].map(
      async (calendar_id) =>
        await Promise.all([
          lineOf(describeDeleteCalendar, { ...calendar, calendar_id }),
          lineOf(describeTransferCalendar, {
            ...calendar,
            calendar_id,
            new_owner: "bo@example.com",
            owner_now: "ada@example.com",
          }),
          lineOf(describeShare, {
            ...calendar,
            calendar_id,
            role: "reader",
            scope_type: "user",
            scope_value: "bo@example.com",
          }),
          lineOf(describeDeleteRule, {
            ...calendar,
            calendar_id,
            rule_id: "user:bo@example.com",
          }),
        ])
    )
  );
  for (const [at, line] of (team ?? []).entries()) {
    assert.notEqual(line, garden?.[at]);
  }
});

test("a long id comes by its end, since those of one organization begin alike", async () => {
  const line = await lineOf(describeDeleteCalendar, {
    ...calendar,
    // check-public: allow-next-line a made-up calendar, at the address Google gives such calendars
    calendar_id: "example.com_0123456789abcdef@group.calendar.google.com",
  });
  assert.match(line, /"Team" \(id …89abcdef\) FOR GOOD/u);
});

for (const [role, scope_type, mails] of [
  ["reader", "user", /\. Google emails them\./u],
  ["reader", "domain", /\. Google may mail them\./u],
  ["none", "user", /\. Google mails nobody\./u],
] as const) {
  test(`whom Google mails about sharing: ${role} for a ${scope_type}`, async () => {
    const line = await lineOf(describeShare, {
      ...calendar,
      role,
      scope_type,
      scope_value: "example.com",
    });
    assert.match(line, mails);
  });
}

test("taking access away by a role of none says that nobody is mailed", async () => {
  const line = await lineOf(describeUpdateRule, {
    ...calendar,
    role: "none",
    role_now: "reader",
    rule_id: "user:bo@example.com",
  });
  assert.match(line, /Google mails nobody/u);
});

test("a local time without its zone is refused, and nothing changes", async () => {
  for (const input of [
    { end: "2026-12-10T12:00", start: "2026-12-10T11:00" },
    {
      end: "2026-12-10T12:00:00Z",
      recurrence: ["RRULE:FREQ=DAILY"],
      start: "2026-12-10T11:00:00Z",
    },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(
      createAnyEvent,
      { ...calendar, ...input, public_calendar: false, summary: "Party" },
      there()
    );
    assert.equal(codeOf(failure), "invalid_input");
    assert.deepEqual(changes, []);
  }
});
