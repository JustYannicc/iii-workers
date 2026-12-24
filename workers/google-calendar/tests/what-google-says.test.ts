// What Google's own help says follows from an act is in the line the person reads for it, and nothing
// the help denies. The pages are named beside each line in src/.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeChangeOwner,
  describeCreateAny,
  describeCreateAppointmentSchedule,
  describeDeleteAny,
  describeDeleteRule,
  describeMoveAny,
  describeOutOfOffice,
  describeRespond,
  describeRestoreEvent,
  describeShare,
  describeTransferCalendar,
  describeUpdateAny,
  describeUpdateRule,
} from "../src/contracts.ts";
import { hasSpare, rightsSaid } from "../src/event-parts.ts";
import { AS_IT_IS, lineOf, linesOf } from "./approvals.ts";
import { GARDEN_ID } from "./there.ts";

const team = { calendar_name: "Team" };
const when = {
  end: "2026-12-10T12:00:00-06:00",
  start: "2026-12-10T11:00:00-06:00",
};
const event = {
  ...team,
  guests_now: 0,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Pots",
  version: AS_IT_IS,
};
const party = { ...team, ...when, public_calendar: false, summary: "Party" };

test("guests may invite others unless the call says not, and who may change an event may too", async () => {
  const invited = { ...party, attendees: ["bo@example.com"] };
  assert.match(await lineOf(describeCreateAny, invited), /may invite/u);
  assert.match(
    await lineOf(describeCreateAny, {
      ...invited,
      guests_can_invite_others: false,
    }),
    /guests may NOT invite others/u
  );
  assert.match(
    await lineOf(describeCreateAny, { ...invited, guests_can_modify: true }),
    /guests may change it, invite others and see each other/u
  );
  // Nobody is on it who could.
  assert.doesNotMatch(await lineOf(describeCreateAny, party), /may invite/u);
});

test("without mails some guests may never learn of an event", async () => {
  const line = await lineOf(describeCreateAny, {
    ...party,
    attendees: ["bo@example.com"],
    send_updates: "none",
  });
  assert.match(
    line,
    /No mails, (?:so some guests may never learn of it|some may miss it)/u
  );
});

test("the bin keeps an event of the calendar's own, and may not have an invitation", async () => {
  const deleted = { ...event, status_now: null };
  assert.match(
    await lineOf(describeDeleteAny, deleted),
    /The bin keeps it 30 days/u
  );
  assert.match(
    await lineOf(describeDeleteAny, { ...deleted, guests_now: 1 }),
    /, (?:and )?guests then answer again/u
  );
  const invitation = await lineOf(describeDeleteAny, {
    ...deleted,
    guests_now: 1,
    organizer_now: "bo@example.com",
  });
  assert.doesNotMatch(invitation, /30 days/u);
  assert.match(invitation, /bin may not have it|Maybe not in the bin/u);
});

test("every guest reads the note of an answer", async () => {
  assert.match(
    await lineOf(describeRespond, {
      ...event,
      comment: "Late",
      guests_now: 1,
      organizer_now: "bo@example.com",
      response: "accepted",
    }),
    /a note every guest can read: "Late"|guests see note: "Late"/u
  );
});

test("a moved event is organized by the calendar it goes to", async () => {
  assert.match(
    await lineOf(describeMoveAny, {
      ...event,
      destination: GARDEN_ID,
      destination_name: "Garden",
      has_label_now: false,
      public_destination: false,
    }),
    /which then organizes it|new organizer/u
  );
});

test("an out of office may show in Gmail", async () => {
  assert.match(
    await lineOf(describeOutOfOffice, { ...when, public_calendar: false }),
    /Gmail/u
  );
});

test("what a role shows and what a shared calendar still gives is said", async () => {
  assert.match(
    await lineOf(describeShare, {
      ...team,
      role: "reader",
      scope_type: "default",
    }),
    /with EVERYONE on the internet: .*It is then PUBLIC and may be found in a search/u
  );
  assert.match(
    await lineOf(describeDeleteRule, {
      ...team,
      rule_id: "user:bo@example.com",
    }),
    /unless another rule or a public calendar lets them/u
  );
  assert.match(
    await lineOf(describeTransferCalendar, {
      ...team,
      calendar_id: GARDEN_ID,
      new_owner: "bo@example.com",
      owner_now: "ada@example.com",
    }),
    /who then owns it and alone can delete it/u
  );
});

test("what is not built yet says it already", async () => {
  assert.match(
    await lineOf(describeRestoreEvent, { id: "e1" }),
    /who then answer again/u
  );
  assert.match(
    await lineOf(describeChangeOwner, {
      id: "e1",
      new_owner: "bo@example.com",
    }),
    /once they accept, within 60 days/u
  );
  assert.match(
    await lineOf(describeCreateAppointmentSchedule, {
      availability: [{ day: "monday", end_minute: 600, start_minute: 540 }],
      duration_minutes: 30,
      summary: "Talk",
    }),
    /the person's name, photo and free times/u
  );
});

const GIVEN = [undefined, false, true] as const;
/** The three rights in every combination, each given, refused or not in the call. */
const rights = GIVEN.flatMap((guests_can_invite_others) =>
  GIVEN.flatMap((guests_can_modify) =>
    GIVEN.map((guests_can_see_other_guests) =>
      Object.fromEntries(
        Object.entries({
          guests_can_invite_others,
          guests_can_modify,
          guests_can_see_other_guests,
        }).filter(([, given]) => given !== undefined)
      )
    )
  )
);

test("a right given and one refused are never taken for each other, in any combination", () => {
  const ample = { isAmple: true, most: 60, people: "" };
  for (const [input, isAmple] of rights.flatMap(
    (each) =>
      [
        [each, true],
        [each, false],
      ] as const
  )) {
    const said = rightsSaid(input, { isAmple, most: 60, people: "" }) ?? "";
    const [may = "", mayNot = ""] = [
      /guests may (?!NOT)[^,]*(?:, invite(?: others and see each other|, see each other))?/u.exec(
        said
      )?.[0],
      /guests may NOT .*/u.exec(said)?.[0],
    ];
    const isOpen = input.guests_can_modify === true;
    for (const [words, given] of [
      ["invite", input.guests_can_invite_others],
      ["change it", input.guests_can_modify],
      ["see", input.guests_can_see_other_guests],
    ] as const) {
      const text = `${JSON.stringify(input)}: ${said}`;
      // Who may change it may do the other two whatever the call says, and Google cannot take that.
      assert.equal(may.includes(words), given === true || isOpen, text);
      assert.equal(mayNot.includes(words), given === false && !isOpen, text);
    }
  }
  assert.equal(
    rightsSaid(
      { guests_can_invite_others: false, guests_can_modify: true },
      ample
    ),
    "guests may change it, invite others and see each other, although set NOT to invite others"
  );
  assert.equal(
    rightsSaid(
      {
        guests_can_invite_others: false,
        guests_can_modify: false,
        guests_can_see_other_guests: false,
      },
      ample
    ),
    "guests may NOT invite others, change it or see each other"
  );
});

const ROLES = [
  "none",
  "freeBusyReader",
  "reader",
  "writerWithoutPrivateAccess",
  "writer",
  "owner",
] as const;
const FOR = [
  "user:bo@example.com",
  "group:family@example.com",
  "domain:example.com",
  "default",
] as const;

test("only a person's own calendar shows working hours and a place of work", async () => {
  const shared = {
    ...team,
    role: "freeBusyReader",
    scope_type: "user",
    scope_value: "bo@example.com",
  } as const;
  const [own = "", made = ""] = await linesOf(describeShare, [
    shared,
    { ...shared, calendar_id: GARDEN_ID },
  ]);
  assert.match(own, /, and working hours and place of work if set\./u);
  assert.match(made, /see its name and busy times\. /u);
  assert.doesNotMatch(made, /work/u);
});

test("a calendar is called public only by a rule for everyone that leaves it so", async () => {
  for (const role of ROLES) {
    const isPublic = role !== "none";
    // oxlint-disable-next-line no-await-in-loop -- one line after the other.
    const [everyone = "", one = ""] = await linesOf(describeShare, [
      { ...team, role, scope_type: "default" },
      { ...team, role, scope_type: "user", scope_value: "bo@example.com" },
    ]);
    assert.equal(/PUBLIC and may be found/u.test(everyone), isPublic, everyone);
    assert.doesNotMatch(one, /PUBLIC|search/u);
  }
  const stopped = await lineOf(describeDeleteRule, {
    ...team,
    rule_id: "default",
  });
  assert.match(stopped, /can no longer open it, unless another rule lets/u);
  assert.doesNotMatch(stopped, /PUBLIC|public|search/u);
});

test("changing what somebody may do always fits, says what they had and that private events are read", async () => {
  const changes = ROLES.flatMap((role_now) =>
    ROLES.flatMap((role) =>
      role === role_now
        ? []
        : FOR.flatMap((rule_id) =>
            [
              { ...team, account: "work" },
              {
                account: "a".repeat(32),
                calendar_id: "firstname.lastname@example.com",
                calendar_name: "Family and the garden club",
              },
            ].map((on) => ({ ...on, role, role_now, rule_id }))
          )
    )
  );
  const lines = await linesOf(describeUpdateRule, changes);
  for (const [at, input] of changes.entries()) {
    const line = lines[at] ?? "";
    const [then = "", before = ""] = line.split(/ \((?:until now|was) /u);
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
    assert.ok(line.endsWith(`. As account "${input.account}"`), line);
    for (const [role, said] of [
      [input.role, then],
      [input.role_now, before.split(")")[0] ?? ""],
    ] as const) {
      assert.equal(
        /private(?: ones)? too/u.test(said),
        role === "writer",
        line
      );
      assert.equal(
        /private(?: ones only)? as busy/u.test(said),
        role === "reader",
        line
      );
    }
    assert.equal(
      line.includes("PUBLIC"),
      input.rule_id === "default" && input.role !== "none",
      line
    );
  }
});

test("another rule is said to give more only where a call takes something away", async () => {
  const change = { ...team, rule_id: "user:bo@example.com" } as const;
  const [less = "", more = ""] = await linesOf(describeUpdateRule, [
    { ...change, role: "freeBusyReader", role_now: "reader" },
    { ...change, role: "reader", role_now: "freeBusyReader" },
  ]);
  const other =
    /another rule or a public calendar gives|Other rules may still/u;
  assert.match(less, other);
  assert.doesNotMatch(more, other);
});

test("a private event is still read by its guests and by who may change all", async () => {
  const [made, changed] = [
    await lineOf(describeCreateAny, { ...party, visibility: "private" }),
    await lineOf(describeUpdateAny, {
      ...event,
      public_calendar: false,
      visibility: "private",
      whole_series: true,
    }),
  ];
  assert.match(
    made,
    /PRIVATE \(only guests and who may change all events\)\. As/u
  );
  assert.match(changed, /PRIVATE.* on ALL dates of its series\. As/u);
});

test("what follows from a call is left out before the call is refused or its title cut to a few letters", async () => {
  const ordinary = {
    ...party,
    account: "a".repeat(25),
    summary: "Planning the garden for the coming year",
  };
  const four = Array.from({ length: 4 }, (_, n) => `firstname${n}@example.com`);
  const invites = await linesOf(
    describeCreateAny,
    [four.slice(0, 2), four].map((attendees) => ({ ...ordinary, attendees }))
  );
  assert.match(invites[0] ?? "", /guests may invite/u);
  assert.doesNotMatch(invites[1] ?? "", /guests may invite|REFUSED/u);
  for (const email of four) {
    assert.ok((invites[1] ?? "").includes(`"${email}"`));
  }
  const away = await lineOf(describeOutOfOffice, {
    ...when,
    account: ordinary.account,
    auto_decline: "new",
    decline_message: "I am away until Monday, please write to the team",
    public_calendar: true,
    summary: ordinary.summary,
  });
  assert.match(away, /Calendar is PUBLIC\. DECLINES new invitations/u);
  assert.doesNotMatch(away, /refused/u);
  assert.ok(!hasSpare({ isAmple: false, most: 16, people: "" }));
});
