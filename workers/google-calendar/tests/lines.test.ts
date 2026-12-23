// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen; whoever a call adds, takes off or gives access is
// whole, or the line says how many are missing and that the call will be refused, which it is.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  createAnyEvent,
  describeCreateAny,
  describeDecliningFocusTime,
  describeDeleteAny,
  describeDuplicateAny,
  describeMoveAny,
  describeOutOfOffice,
  describeQuickAdd,
  describeRespond,
  describeShare,
  describeTransferCalendar,
  describeUpdateAny,
  describeUpdateCalendarAny,
  describeWorkingLocation,
  quickAdd,
  updateAnyEvent,
} from "../src/contracts.ts";
import { lineOf, runs } from "./approvals.ts";
import { MET, there } from "./there.ts";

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
  const calendar = { account: "a".repeat(32), calendar_name: long };
  const event = {
    ...calendar,
    guests_now: 14,
    id: "e1",
    organizer_now: null,
    repeats_now: true,
    start_now: "2026-12-09T10:00:00.000-06:00",
    summary_now: long,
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
      location: long,
      meet: true,
      public_calendar: true,
      recurrence: ["RRULE:FREQ=DAILY"],
      summary: long,
      visibility: "public",
    });
    await full(describeUpdateAny, {
      ...event,
      ...when,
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
      location: long,
      public_calendar: false,
      summary: long,
    });
    await full(describeDeleteAny, event);
    await full(describeDeleteAny, { ...event, organizer_now: ADDRESS });
    await full(describeMoveAny, {
      ...event,
      destination: "garden@example.org",
      destination_name: long,
      public_destination: true,
    });
    await full(describeDuplicateAny, {
      ...event,
      ...when,
      destination: "garden@example.org",
      destination_name: long,
      public_destination: false,
    });
    await full(describeRespond, {
      ...event,
      comment: long,
      organizer_now: ADDRESS,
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
      calendar_id: "team@example.org",
      description: long,
      event_labels: [],
      labels_gone: [long, long, long],
      location: long,
      public_calendar: false,
      summary: long,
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
      calendar_id: "team@example.org",
      new_owner: `new.${ADDRESS}`,
      owner_now: ADDRESS,
    });
    assert.ok(given.includes(`"${ADDRESS}" to "new.${ADDRESS}"`));
  });
}

const many = Array.from(
  { length: 14 },
  (_, at) => `firstname.lastname${at}@example.com`
);
const calendar = { calendar_name: "Team" };
const when = { end: "2026-12-10T12:00", start: "2026-12-10T11:00" };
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
  const input = { ...event, add_guests: many, public_calendar: false };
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
    guests_can_modify: true,
    location: "x",
    may_decline: true,
    meet: true,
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
    const line = await lineOf(describeDeleteAny, { ...event, start_now: time });
    assert.ok(line.includes(`"Plants", ${said}, calendar`), line);
  });
}

for (const [input, said] of [
  [
    { repeats_now: true, start: "2026-12-10T11:00" },
    /ALL dates of "Plants", first .*start it 2026-12-10 11:00\. What was changed on single dates may be LOST/u,
  ],
  [
    { end: "2026-12-26", start: "2026-12-24" },
    /move it to 2026-12-24 through 2026-12-25/u,
  ],
  [
    { may_decline: true, time_zone: "Asia/Tokyo" },
    /time zone Asia\/Tokyo\. Google may DECLINE invitations at its new time/u,
  ],
  [
    { public_calendar: true, visibility: "public" as const },
    /show its details to all who see the calendar.*\. Calendar is PUBLIC/u,
  ],
  [
    { attachments: [], busy: true, reminders: null },
    /change its files, then 0, busy or free, reminders/u,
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
