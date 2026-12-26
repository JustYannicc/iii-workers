// What Google's own help says follows from an act is in the line the person reads for it, and nothing
// the help denies. The pages are named beside each line in src/.
import assert from "node:assert/strict";

import { nothing, inRoom } from "person-approval/line";
import { test } from "vitest";

import {
  describeChangeOwner,
  describeCreateAny,
  describeCreateAppointmentSchedule,
  describeDeleteAny,
  describeDeleteRule,
  describeDuplicateAny,
  describeMoveAny,
  describeOutOfOffice,
  describeQuickAdd,
  describeRespond,
  describeRestoreEvent,
  describeShare,
  describeTransferCalendar,
  describeUpdateAny,
  describeUpdateRule,
  duplicateAnyEvent,
  NotWhatWasApproved,
  updateAnyEvent,
} from "../src/contracts.ts";
import { rightsSaid } from "../src/event-parts.ts";
import type { Rights, RightsNow } from "../src/event-parts.ts";
import { allowed, AS_IT_IS, lineOf, linesOf, runs } from "./approvals.ts";
import {
  GARDEN_ID,
  MET,
  RIGHTS_NOW,
  TEAM_ID,
  there,
  INVITING_NOW,
} from "./there.ts";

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
  const ample = { most: 60, words: 0 } as const;
  for (const [input, isAmple] of [
    ...rights,
    ...rights.flatMap((each) =>
      [false, true].map((guests_can_modify_now) => ({
        ...each,
        guests_can_modify_now,
      }))
    ),
  ].flatMap(
    (each: Rights & RightsNow) =>
      [
        [each, true],
        [each, false],
      ] as const
  )) {
    const piece = rightsSaid(input);
    const said =
      piece === undefined
        ? ""
        : inRoom(piece, { most: 60, words: isAmple ? 0 : 1 });
    const [may = "", mayNot = ""] = [
      /guests may (?!NOT)[^,]*(?:, invite(?: others and see each other|, see each other))?/u.exec(
        said
      )?.[0],
      /guests may NOT .*/u.exec(said)?.[0],
    ];
    // Guests of an event they may change already keep the other two, unless the call ends that.
    const refusesOne = [
      input.guests_can_invite_others,
      input.guests_can_see_other_guests,
    ].includes(false);
    const isOpen =
      input.guests_can_modify === true ||
      (input.guests_can_modify === undefined &&
        input.guests_can_modify_now === true &&
        refusesOne);
    for (const [words, given] of [
      ["invite", input.guests_can_invite_others],
      ["change it", input.guests_can_modify],
      ["see", input.guests_can_see_other_guests],
    ] as const) {
      const text = `${JSON.stringify(input)}: ${said}`;
      // Who may change it may do the other two whatever the call says, and Google cannot take that.
      assert.equal(may.includes(words), given === true || isOpen, text);
      assert.equal(mayNot.includes(words), given === false && !isOpen, text);
      assert.equal(
        new RegExp(`though set NOT to .*${words}`, "u").test(said),
        given === false && isOpen,
        text
      );
    }
  }
  assert.equal(
    inRoom(
      rightsSaid({
        guests_can_invite_others: false,
        guests_can_modify: true,
      }) ?? nothing,
      ample
    ),
    "guests may change it, invite others and see each other, although set NOT to invite others"
  );
  assert.equal(
    inRoom(
      rightsSaid({
        guests_can_invite_others: false,
        guests_can_modify: false,
        guests_can_see_other_guests: false,
      }) ?? nothing,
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
  assert.match(made, /see its name, description and busy times\. /u);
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
    const [then = "", before = ""] = line.split(/ \((?=until now|saw|was)/u);
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
    assert.ok(line.endsWith(`. As account "${input.account}"`), line);
    // What they had goes first, and only where it has no room.
    const had = before.split(")")[0] ?? "";
    assert.ok(
      had !== "" || line.length > 256 - " (was reader, not private)".length,
      line
    );
    for (const [role, said] of [
      [input.role, then.split(". As account ")[0] ?? ""],
      ...(had === "" ? [] : [[input.role_now, had] as const]),
    ] as const) {
      assert.equal(
        /private(?: ones)? too|was writer$/u.test(said),
        role === "writer",
        line
      );
      assert.equal(
        /private(?: ones only)? as busy|was reader$/u.test(said),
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
    /another rule or a public calendar gives|Other rules may give more/u;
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

test("that guests may invite others stands, by their number where not all fit, and that Gmail may tell of an absence", async () => {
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
  assert.match(invites[1] ?? "", /^4 invited\. .*guests may invite.*More: /u);
  const away = await lineOf(describeOutOfOffice, {
    ...when,
    account: ordinary.account,
    auto_decline: "new",
    decline_message: "I am away until Monday, please write to the team",
    public_calendar: true,
    summary: ordinary.summary,
  });
  assert.match(
    away,
    /on their PUBLIC calendar, to all who see it, maybe Gmail too\. DECLINES new/u
  );
  assert.doesNotMatch(away, /refused/u);
});

const plants = {
  account: "work",
  calendar_id: TEAM_ID,
  calendar_name: "Team",
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
  version: AS_IT_IS,
} as const;
const change = { ...plants, public_calendar: false } as const;
const copy = {
  ...plants,
  public_destination: false,
  public_details: false,
} as const;
const MAY_CHANGE = { ...RIGHTS_NOW, guests_can_modify_now: true } as const;
const MAY_NOTHING = {
  guests_can_invite_others_now: false,
  guests_can_modify_now: false,
} as const;

test("guests who may change the event already are not said to lose what Google leaves them", async () => {
  const refusing = { ...change, guests_can_see_other_guests: false };
  const [kept = "", lost = "", ended = ""] = await linesOf(describeUpdateAny, [
    { ...refusing, ...MAY_CHANGE },
    { ...refusing, ...RIGHTS_NOW },
    { ...refusing, ...MAY_CHANGE, guests_can_modify: false },
  ]);
  assert.match(
    kept,
    /guests may already change it, invite others and see each other, although set NOT to see each other|guests may already change it, invite, see each other, though set NOT to see/u
  );
  assert.doesNotMatch(kept, /guests may NOT/u);
  assert.match(lost, /guests may NOT see each other/u);
  assert.match(ended, /guests may NOT change it or see each other/u);
});

test("whoever a change, a copy or a sentence invites may do what the event lets its guests", async () => {
  const inviting = { ...change, add_guests: ["di@example.com"] };
  const invites = await linesOf(
    describeUpdateAny,
    [RIGHTS_NOW, MAY_CHANGE, MAY_NOTHING].map((now) => ({
      ...inviting,
      ...now,
    }))
  );
  const copies = await linesOf(
    describeDuplicateAny,
    [RIGHTS_NOW, MAY_CHANGE, MAY_NOTHING].map((now) => ({ ...copy, ...now }))
  );
  for (const [may = "", mayChange = "", mayNothing = ""] of [invites, copies]) {
    assert.match(may, /(?:guests|who) may invite others/u);
    assert.match(mayChange, /(?:guests|who) may change it and invite others/u);
    assert.doesNotMatch(mayNothing, /(?:guests|who) may/u);
  }
  assert.doesNotMatch(
    await lineOf(describeDuplicateAny, { ...copy, guests_now: 0 }),
    /INVITING|may invite/u
  );
  assert.match(
    await lineOf(describeQuickAdd, {
      ...team,
      public_calendar: false,
      text: "Lunch with Bo",
    }),
    /INVITES whoever it reads as a guest, who may invite others/u
  );
});

test("guests' rights are held against the event once approved, and are asked for where the line needs them", async () => {
  const { links_now } = INVITING_NOW;
  const inviting = { ...change, add_guests: ["di@example.com"], links_now };
  const open = there({ event: { ...MET, guestsCanModify: true } });
  const closed = there({ event: { ...MET, guestsCanInviteOthers: false } });
  for (const [now, google, isHeld] of [
    [RIGHTS_NOW, there({ event: MET }), true],
    [MAY_CHANGE, open, true],
    [RIGHTS_NOW, open, false],
    [MAY_CHANGE, there({ event: MET }), false],
    [RIGHTS_NOW, closed, false],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other: they share the stand-in gate.
    const changed = await allowed(
      updateAnyEvent,
      { ...inviting, ...now },
      google
    );
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const copied = await allowed(
      duplicateAnyEvent,
      { ...copy, ...now, links_now },
      google
    );
    for (const { changes, failure } of [changed, copied]) {
      assert.equal(changes.length, isHeld ? 1 : 0, JSON.stringify(failure));
      assert.ok(
        isHeld ||
          (failure instanceof NotWhatWasApproved &&
            failure.reason === "guest_rights")
      );
    }
  }
  for (const [contract, input] of [
    [updateAnyEvent, inviting],
    [updateAnyEvent, { ...change, guests_can_modify: false }],
    [updateAnyEvent, { ...change, ...RIGHTS_NOW, summary: "Pots" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { changes, failure } = await runs(
      contract,
      input,
      there({ event: MET })
    );
    assert.match(String(failure), /guests_can_modify_now exactly when/u);
    assert.deepEqual(changes, []);
  }
});

test("a rule that gives nothing, or is taken away, never says that nothing else lets them, and fits", async () => {
  const long = {
    account: "a".repeat(32),
    calendar_id: "firstname.lastname@example.com",
    calendar_name: "Family and the garden club",
  };
  const other =
    /another rule(?: or a public calendar)? (?:gives|lets)|ther rules (?:may still )?let/u;
  for (const on of [{ ...team, account: "work" }, long]) {
    for (const [rule_id, scope] of [
      ["default", { scope_type: "default" }],
      [
        "user:bo@example.com",
        { scope_type: "user", scope_value: "bo@example.com" },
      ],
      [
        "group:everyone.in.the.garden.club@example.com",
        {
          scope_type: "group",
          scope_value: "everyone.in.the.garden.club@example.com",
        },
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one line after the other.
      const shared = await lineOf(describeShare, {
        ...on,
        ...scope,
        role: "none",
      });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const stopped = await lineOf(describeDeleteRule, { ...on, rule_id });
      for (const line of [shared, stopped]) {
        assert.match(line, other);
        assert.ok(line.endsWith(`. As account "${on.account}"`), line);
      }
    }
  }
});
