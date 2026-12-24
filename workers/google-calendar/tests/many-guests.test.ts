// An event with more guests than a line has room for: the person reads how many there are and whether one
// is from elsewhere, and it is made or changed only once they were shown the whole call.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import {
  createAnyEvent,
  describeCreateAny,
  describeUpdateAny,
  updateAnyEvent,
} from "../src/contracts.ts";
import {
  allowed,
  allowedUnseen,
  AS_IT_IS,
  lineOf,
  linesOf,
} from "./approvals.ts";
import { MET, RIGHTS_NOW, there } from "./there.ts";

const SHOWN = 256;
const guests = (many: number, domain = "example.com") =>
  Array.from({ length: many }, (_, at) => `firstname.lastname${at}@${domain}`);
const party = {
  account: "work",
  attendees: guests(40),
  calendar_name: "Team",
  end: "2026-12-10T12:00",
  public_calendar: false,
  start: "2026-12-10T11:00",
  summary: "Party",
  time_zone: "America/Chicago",
};
/** Texts that leave no room beside many guests. */
const wordy = {
  description: "Bring gloves ".repeat(40),
  location: "The garden behind the house",
  summary: "Road trip ".repeat(25),
};
const change = {
  account: "work",
  calendar_name: "Team",
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  public_calendar: false,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
  version: AS_IT_IS,
};

/** How many guests a request sent to Google names. */
const Guests = Schema.Struct({ attendees: Schema.Array(Schema.Json) });
const guestsIn = ({ body }: Sent) =>
  Schema.is(Guests)(body) ? body.attendees.length : 0;
const reasonOf = (failure: Error | undefined) =>
  Schema.is(NeedsPersonApproval)(failure) ? failure.reason : String(failure);

test("an event for 40 guests says how many, and is made once the person was shown them all", async () => {
  assert.equal(
    await lineOf(describeCreateAny, party),
    '40 invited. All at example.com. Create the event "Party", 2026-12-10 11:00 to 12:00 (America/Chicago), calendar "Team", guests may invite others. Google mails guests not on Google Calendar. More: open the whole call. As account "work"'
  );
  const unseen = await allowedUnseen(createAnyEvent, party, there());
  assert.equal(reasonOf(unseen.failure), "not_shown_in_full");
  assert.deepEqual(unseen.sent, []);
  const { changes, failure } = await allowed(createAnyEvent, party, there());
  assert.equal(failure, undefined);
  assert.deepEqual(changes.map(guestsIn), [40]);
});

test("one guest who fits the line needs the whole call shown too", async () => {
  const one = { ...party, attendees: ["bo@example.com"] };
  assert.match(
    await lineOf(describeCreateAny, one),
    /^Create the event "Party", .*, inviting "bo@example\.com", /u
  );
  const { failure, sent } = await allowedUnseen(createAnyEvent, one, there());
  assert.equal(reasonOf(failure), "not_shown_in_full");
  assert.deepEqual(sent, []);
});

test("those from elsewhere are counted without saying who belongs, and named first", async () => {
  const [first = "", ...others] = guests(40);
  assert.equal(
    await lineOf(describeCreateAny, {
      ...party,
      attendees: [first, "eve@example.org", ...others],
      optional_attendees: ["opt@EXAMPLE.com"],
    }),
    '41 invited, 1 as optional. 41 at example.com, 1 elsewhere. Create "Party", 2026-12-10 11:00 to 12:00 (America/Chicago), calendar "Team", guests may invite. Mails non-Google guests. More: open the whole call. As account "work"'
  );
});

test("one from elsewhere is named before any other, for which the line says the rest in fewer words", async () => {
  const [first = "", ...others] = guests(40);
  assert.equal(
    await lineOf(describeCreateAny, {
      ...party,
      attendees: [first, "eve@example.org", ...others],
    }),
    '41 invited. 40 at example.com, 1 elsewhere. Create "Party", 2026-12-10 11:00 to 12:00 (America/Chicago), calendar "Team", guests may invite. Mails non-Google guests. More: open the whole call. Some of it: invited "eve@example.org". As account "work"'
  );
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      attendees: [],
      optional_attendees: guests(40),
    }),
    /^40 invited as optional\. All at example\.com\. /u
  );
});

test("that all are at one domain goes before the event's title does", async () => {
  const line = await lineOf(describeCreateAny, {
    ...party,
    description: wordy.description,
    location: wordy.location,
    meet: true,
    visibility: "private",
  });
  assert.match(line, /^40 invited\. Create "Party", /u);
  assert.match(line, /, place, description, Meet link, /u);
});

test("two domains with about as many each are both said, whichever is larger", async () => {
  const lines = await linesOf(
    describeCreateAny,
    [
      [21, 20, 3],
      [20, 21, 3],
      [20, 20, 0],
      [20, 9, 3],
    ].map(([com = 0, org = 0, net = 0]) => ({
      ...party,
      attendees: [
        ...guests(com),
        ...guests(org, "example.org"),
        ...guests(net, "example.net"),
      ],
    }))
  );
  assert.deepEqual(
    lines.map((line) => line.split(". ")[1]),
    [
      "21 at example.com, 20 at example.org, 3 elsewhere",
      "21 at example.org, 20 at example.com, 3 elsewhere",
      "20 at example.com, 20 at example.org",
      "20 at example.com, 12 elsewhere",
    ]
  );
});

test("a domain that could pass for the line's own words is in quotes", async () => {
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      attendees: guests(40, 'a".b'),
    }),
    /^40 invited\. All at "a\\"\.b"\. Create/u
  );
});

test("guests added to an event are counted, and those taken off beside them", async () => {
  const input = {
    ...change,
    ...RIGHTS_NOW,
    add_guests: guests(20),
    remove_guests: ["bo@example.com"],
  };
  assert.equal(
    await lineOf(describeUpdateAny, input),
    '20 invited, 1 TAKEN OFF. All at example.com. Change the event "Plants", 2026-12-09 10:00 UTC-6, calendar "Team", with its 2 guests: guests may invite others. Google mails guests not on Google Calendar. More: open the whole call. As account "work"'
  );
  const unseen = await allowedUnseen(
    updateAnyEvent,
    input,
    there({ event: MET })
  );
  assert.equal(reasonOf(unseen.failure), "not_shown_in_full");
  assert.deepEqual(unseen.sent, []);
});

test("a change of nothing but guests says so, and nothing of invitations when it sends none", async () => {
  const line = await lineOf(describeUpdateAny, {
    ...change,
    guests_now: 40,
    remove_guests: guests(30),
  });
  assert.match(
    line,
    /^30 TAKEN OFF\. Change the event "Plants", .*, with its 40 guests: its guests\. Google mails/u
  );
  assert.doesNotMatch(line, /invited/u);
});

test("a long place, a description, files and how it repeats are at least mentioned beside many guests", async () => {
  const lines = [
    await lineOf(describeCreateAny, {
      ...party,
      ...wordy,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
    }),
    await lineOf(describeCreateAny, {
      ...party,
      ...wordy,
      attachments: [{ file_url: "https://drive.example.com/open?id=f1" }],
    }),
  ];
  const [repeating = "", withFiles = ""] = lines;
  assert.match(
    repeating,
    /, REPEATING, calendar "Team", place, description, guests may invite\. Mails/u
  );
  assert.match(
    withFiles,
    /, place, description, files, guests may invite\. Mails/u
  );
  for (const line of lines) {
    assert.ok(line.length <= SHOWN, line);
  }
});

test("what a change takes away is said beside many guests", async () => {
  assert.match(
    await lineOf(describeUpdateAny, {
      ...change,
      ...RIGHTS_NOW,
      add_guests: guests(40),
      description: wordy.description,
      location: "",
      recurrence: [],
    }),
    /: guests may invite, NOT repeating, NO place, description\. /u
  );
});

test("200 guests fit as well as 40 do", async () => {
  const line = await lineOf(describeCreateAny, {
    ...party,
    attendees: guests(200),
  });
  assert.match(line, /^200 invited\. All at example\.com\. /u);
  assert.ok(line.length <= SHOWN, line);
});

/** One call to change an event and invite many, in a calendar whose name is that long. */
const moving = (length: number) => ({
  ...change,
  ...RIGHTS_NOW,
  account: "me",
  add_guests: guests(20),
  calendar_name: "T".repeat(length + 1),
  end: "2026-12-10T12:00:00-06:00",
  start: "2026-12-10T11:00:00-06:00",
});
const making = (length: number) => ({
  ...party,
  calendar_name: "T".repeat(length + 1),
});
const LENGTHS = Array.from({ length: 60 }, (_, at) => at * 4);
const MAILS = /ails (?:guests not|non-Google)/u;
const ALWAYS = [MAILS, /guests may invite/u];
const ANSWERS = /answer again|Answers may go/u;
test.each([
  [
    "a public calendar",
    async () =>
      await linesOf(
        describeCreateAny,
        LENGTHS.map((length) => ({ ...making(length), public_calendar: true }))
      ),
    [...ALWAYS, /Calendar is PUBLIC/u],
  ],
  [
    "a private event",
    async () =>
      await linesOf(
        describeCreateAny,
        LENGTHS.map((length) => ({
          ...making(length),
          visibility: "private" as const,
        }))
      ),
    [...ALWAYS, /PRIVATE \((?:only|but) guests/u],
  ],
  [
    "a series moved",
    async () =>
      await linesOf(
        describeUpdateAny,
        LENGTHS.map((length) => {
          const { add_guests: _none, ...alone } = moving(length);
          return { ...alone, repeats_now: true };
        })
      ),
    [MAILS, ANSWERS, /may be LOST|May LOSE changed dates/u],
  ],
  [
    "an event moved that declines others",
    async () =>
      await linesOf(
        describeUpdateAny,
        LENGTHS.map((length) => ({ ...moving(length), may_decline: true }))
      ),
    [...ALWAYS, ANSWERS, /DECLINE invitations/u],
  ],
])(
  "whom a call reaches and what it sets off stand in every length of the line: %s",
  async (_, read, facts) => {
    const lines = await read();
    const running = lines.filter((line) => !line.startsWith("This will be"));
    assert.ok(running.length > 0 && running.length < lines.length);
    for (const line of running) {
      for (const fact of facts) {
        assert.match(line, fact);
      }
    }
  }
);
