// What a call sets off stands in its line however long the names in it are: a short line does not say
// that something is missing, so it leaves nothing out, and a call without the room is refused.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeDecliningFocusTime,
  describeDeleteAny,
  describeDeleteRule,
  describeDuplicateAny,
  describeMoveAny,
  describeOutOfOffice,
  describeQuickAdd,
  describeRemoveListEntry,
  describeRespond,
  describeShare,
  describeUpdateAny,
  describeUpdateRule,
  describeWorkingLocation,
  updateRule,
} from "../src/contracts.ts";
import { runs } from "./approvals.ts";
import { GARDEN_ID, TEAM_ID, there } from "./there.ts";

const LONG = "Planning the garden for the coming year ".repeat(8);
const TITLES = [10, 40, 300].map((most) => LONG.slice(0, most).trim());
const ACCOUNTS = ["work", "ada.garden@example.com", "a".repeat(32)];
const CALENDARS = [
  { calendar_id: TEAM_ID, calendar_name: "Team" },
  {
    calendar_id: "ada.garden@example.com",
    calendar_name: "ada.garden@example.com",
  },
  {
    calendar_id: "firstname.lastname@example.com",
    calendar_name: "Family and the garden club",
  },
];
const YES_NO = [false, true];

/** Every title, account and calendar there is, each with each. */
const NAMED = TITLES.flatMap((title) =>
  ACCOUNTS.flatMap((account) =>
    CALENDARS.map((on) => ({ ...on, account, title }))
  )
);
type Named = (typeof NAMED)[number];

const when = {
  end: "2026-12-10T12:00:00-06:00",
  start: "2026-12-10T11:00:00-06:00",
  time_zone: "America/Chicago",
};

/** What a line has to say, or with `false` what it must not. */
type Facts = readonly (readonly [isTrue: boolean, said: RegExp])[];

const wordsOf = (line: string) => line.replaceAll(/"[^"]*"/gu, '""');

/** Holds each call's line to its facts, and answers how many different wordings were read. */
const holds = <I extends { readonly account?: string }>(
  line: (input: I) => string,
  calls: readonly (readonly [input: I, facts: Facts])[]
) => {
  const wordings = new Set<string>();
  for (const [input, facts] of calls) {
    const said = line(input);
    if (!said.startsWith("This will be refused: ")) {
      assert.ok(said.length <= 256, said);
      assert.ok(said.endsWith(`. As account "${input.account}"`), said);
      // The words are the worker's own: what a title says proves nothing.
      const words = wordsOf(said);
      for (const [isTrue, fact] of facts) {
        assert.equal(fact.test(words), isTrue, `${fact}: ${said}`);
      }
      assert.doesNotMatch(said, /More: open the whole call/u);
      wordings.add(words.replaceAll(/ \([\d,]+(?: characters)?\)/gu, ""));
    }
  }
  return wordings.size;
};

const eventIn = ({ account, calendar_id, calendar_name, title }: Named) => ({
  account,
  calendar_id,
  calendar_name,
  guests_now: 0,
  id: "e1",
  organizer_now: null,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: title,
  version: "0123456789abcdef0123456789abcdef",
});

/** Which event: all dates or one, when, and the calendar by more than its name. */
const whichOf = (named: Named, repeats: boolean): Facts => [
  [repeats, /ALL dates of ""/u],
  [true, /2026-12-09/u],
  [named.calendar_id === TEAM_ID, /"" \(id c_team1\)/u],
  [named.calendar_id.startsWith("firstname"), /"" of ""/u],
];
const MAILS =
  /Mails non-Google guests|Google mails (?:only )?guests not on Google/u;
const PUBLIC = /PUBLIC/u;
const INVITE = /(?:who|INVITED,) may (?:change it and )?invite/u;
const CHANGE = /(?:who|INVITED,) may change it and invite/u;

test("deleting: for whom it goes too, what the bin has, and that guests answer again", () => {
  const calls = NAMED.flatMap((named) =>
    YES_NO.flatMap((repeats_now) =>
      [0, 14, null].flatMap((guests_now) =>
        (
          [
            [null, null],
            [null, "outOfOffice"],
            [null, "workingLocation"],
            ["bo@example.com", null],
          ] as const
        ).map(([organizer_now, status_now]) => {
          const isOwn = organizer_now === null;
          const hasGuests = guests_now !== 0;
          return [
            {
              ...eventIn(named),
              guests_now,
              organizer_now,
              repeats_now,
              status_now,
            },
            [
              ...whichOf(named, repeats_now),
              [guests_now === 14, /14 guests/u],
              [
                guests_now === null,
                /guests Google does not count|uncounted guests/u,
              ],
              [
                isOwn && hasGuests,
                /guests.*: it goes for them too|guests LOSE it too/u,
              ],
              [isOwn, /30 days, maybe not all/u],
              [isOwn && hasGuests, /guests (?:then )?answer again/u],
              [!isOwn, /organizer (?:is )?told NO/u],
              [
                !isOwn,
                /The bin may not have it afterwards|Maybe not in the bin/u,
              ],
              [
                status_now === "outOfOffice",
                /the person is away|shows absence/u,
              ],
              [
                status_now === "workingLocation",
                /where the person works|shows workplace/u,
              ],
              [hasGuests || !isOwn, MAILS],
            ],
          ] as const;
        })
      )
    )
  );
  assert.ok(holds(describeDeleteAny.line, calls) > 50);
});

test("taking a calendar off the list: maybe for good, and that its owner may have to share it again", () => {
  const calls = NAMED.map(
    ({ account, calendar_id, calendar_name }) =>
      [
        { account, calendar_id, name_now: calendar_name },
        [
          [true, /maybe FOR GOOD/u],
          [true, /unless its owner shares it anew|owner may have to share it/u],
        ],
      ] as const
  );
  assert.ok(holds(describeRemoveListEntry.line, calls) > 1);
});

const into = { destination: GARDEN_ID, destination_name: "Garden" };
const THE_GARDEN = /"" \(id …_garden1\)/u;

test("moving: both calendars by their ids, who loses it, who sees it and what may be lost", () => {
  const calls = NAMED.flatMap((named) =>
    YES_NO.flatMap((repeats_now) =>
      YES_NO.flatMap((has_label_now) =>
        YES_NO.flatMap((public_destination) =>
          [0, 14].map(
            (guests_now) =>
              [
                {
                  ...eventIn(named),
                  ...into,
                  guests_now,
                  has_label_now,
                  public_destination,
                  repeats_now,
                },
                [
                  ...whichOf(named, repeats_now),
                  [true, THE_GARDEN],
                  [true, /which then organizes it|new organizer/u],
                  [
                    true,
                    /LOSE sight of it|Old viewers LOSE it|viewers; old LOSE it/u,
                  ],
                  // Whoever wants to sees an event of a public calendar.
                  [
                    true,
                    /then see it|new see it|new organizer and viewers|PUBLIC/u,
                  ],
                  [public_destination, PUBLIC],
                  [
                    repeats_now,
                    /single dates may be LOST|Changed dates.* may be LOST|LOSE changed dates/u,
                  ],
                  [has_label_now, /label may be LOST|LOSE .*label/iu],
                  [guests_now === 14, /14 guests/u],
                  [guests_now === 14, MAILS],
                ],
              ] as const
          )
        )
      )
    )
  );
  assert.ok(holds(describeMoveAny.line, calls) > 50);
});

test("copying: who is invited, what they may do then, and who sees it", () => {
  const calls = NAMED.filter(({ title }) => title !== TITLES[1]).flatMap(
    (named) =>
      YES_NO.flatMap((repeats_now) =>
        YES_NO.flatMap((isPublic) =>
          YES_NO.flatMap((guests_can_modify_now) =>
            [{}, into, when, { ...into, ...when }].flatMap((change) =>
              [0, 14].map((guests_now) => {
                const isInvited = guests_now === 14;
                return [
                  {
                    ...eventIn(named),
                    ...change,
                    guests_can_invite_others_now: true,
                    guests_can_modify_now,
                    guests_now,
                    public_destination: isPublic,
                    public_details: isPublic,
                    repeats_now,
                  },
                  [
                    ...whichOf(named, repeats_now),
                    ["destination" in change, THE_GARDEN],
                    [
                      "destination" in change,
                      /whose people see it|seen there|shown in (?:PUBLIC )?"/u,
                    ],
                    [!("destination" in change), /same (?:PUBLIC )?calendar/u],
                    [
                      "start" in change,
                      /2026-12-10 11:00 to 12:00 UTC-6 \(America\/Chicago\)/u,
                    ],
                    // The hour it had gives way only to the hour the copy gets.
                    [
                      !("start" in change),
                      /^(?!.*2026-12-10).*2026-12-09 10:00 UTC-6/u,
                    ],
                    [
                      isPublic,
                      /details (?:for all who see the calendar|PUBLIC)/u,
                    ],
                    [isPublic, /Calendar is PUBLIC|PUBLIC (?:"|calendar)/u],
                    [isInvited, /14 guests.*INVITING them|14 guests INVITED/u],
                    [isInvited, INVITE],
                    [isInvited && guests_can_modify_now, CHANGE],
                    [isInvited, MAILS],
                  ],
                ] as const;
              })
            )
          )
        )
      )
  );
  assert.ok(holds(describeDuplicateAny.line, calls) > 100);
});

test("the hour an event had goes only beside a time in the same offset, or its day could be another", () => {
  const crowded = {
    ...eventIn({
      account: "ada@example.com",
      calendar_id: TEAM_ID,
      calendar_name: "Team",
      title: LONG,
    }),
    ...into,
    ...when,
    guests_can_invite_others_now: true,
    guests_can_modify_now: true,
    guests_now: 14,
    public_destination: false,
    public_details: false,
  };
  assert.match(
    describeDuplicateAny.line(crowded),
    /^Copy "[^"]*" \(\d+\), 2026-12-09, in "Team"/u
  );
  // Seven in the evening of the ninth, where the copy's time is said.
  const elsewhere = { ...crowded, start_now: "2026-12-10T01:00:00Z" };
  assert.match(
    describeDuplicateAny.line(elsewhere),
    /, 2026-12-10 01:00 UTC, in "Team"/u
  );
  const invites = {
    ...elsewhere,
    add_guests: Array.from({ length: 20 }, (_, at) => `guest${at}@example.com`),
    calendar_name: "T".repeat(22),
    public_calendar: false,
  };
  const {
    destination: _to,
    destination_name: _called,
    public_destination: _seen,
    public_details: _shown,
    ...change
  } = invites;
  assert.doesNotMatch(describeUpdateAny.line(change), /, 2026-12-10, in/u);
});

test("answering and adding from a sentence: who reads the note, who is told, whom Google invites", () => {
  const answers = NAMED.flatMap((named) =>
    YES_NO.flatMap((repeats_now) =>
      [undefined, "Late", LONG].map(
        (comment) =>
          [
            {
              ...eventIn(named),
              guests_now: 14,
              organizer_now: "bo@example.com",
              repeats_now,
              response: "declined",
              ...(comment !== undefined && { comment }),
            },
            [
              ...whichOf(named, repeats_now),
              [true, /^Answer NO to/u],
              [true, /14 guests/u],
              [true, /by ""/u],
              [
                comment !== undefined,
                /every guest can read|guests see note|all see note/u,
              ],
              [true, /organizer is told/iu],
              [true, MAILS],
            ],
          ] as const
      )
    )
  );
  assert.ok(holds(describeRespond.line, answers) > 20);
  const sentences = NAMED.flatMap(({ title, ...on }) =>
    YES_NO.map(
      (public_calendar) =>
        [
          { ...on, public_calendar, text: title },
          [
            [true, /INVITES (?:whoever it|whom Google) reads as (?:a )?guest/u],
            [true, INVITE],
            [true, MAILS],
            [public_calendar, PUBLIC],
            [on.calendar_id === TEAM_ID, /"" \(id c_team1\)/u],
          ],
        ] as const
    )
  );
  assert.ok(holds(describeQuickAdd.line, sentences) > 10);
});

test("Google's own kinds of event: who sees them, what they decline and who is told", () => {
  const marked = NAMED.flatMap(({ account, title }) =>
    YES_NO.flatMap((public_calendar) =>
      (["all", "new", "none"] as const).flatMap((auto_decline) =>
        [undefined, "Back soon", LONG].map((decline_message) => ({
          account,
          auto_decline,
          public_calendar,
          summary: title,
          ...when,
          ...(decline_message !== undefined && { decline_message }),
        }))
      )
    )
  );
  const facts = (input: (typeof marked)[number]): Facts => [
    [input.public_calendar, PUBLIC],
    [input.auto_decline !== "none", /DECLINES/u],
    [input.auto_decline === "all", /DECLINES all.*accepted (?:ones )?too/u],
    [input.auto_decline === "new", /DECLINES new invitations/u],
    [input.auto_decline !== "none", /organizers (?:are )?told/u],
    [input.decline_message !== undefined, /noting ""|keeps the note ""/u],
  ];
  const away = holds(
    describeOutOfOffice.line,
    marked.map((input) => [
      input,
      [
        ...facts(input),
        [true, /to all who see it/u],
        [true, /Gmail may tell whoever writes|maybe Gmail too/u],
      ],
    ])
  );
  assert.ok(away > 15);
  const focus = holds(
    describeDecliningFocusTime.line,
    marked.flatMap(({ auto_decline, ...input }) =>
      auto_decline === "none"
        ? []
        : [
            [
              { ...input, auto_decline, chat_status: "doNotDisturb" },
              [
                ...facts({ ...input, auto_decline }),
                [true, /Chat status do not disturb/u],
              ],
            ] as const,
          ]
    )
  );
  assert.ok(focus > 5);
  const works = holds(
    describeWorkingLocation.line,
    NAMED.flatMap(({ account, title }) =>
      YES_NO.map(
        (public_calendar) =>
          [
            {
              ...when,
              account,
              label: title,
              public_calendar,
              where: "office",
            },
            [
              [true, /works from an office/u],
              [
                true,
                /to all who see their calendar, even only its busy times/u,
              ],
              [public_calendar, PUBLIC],
            ],
          ] as const
      )
    )
  );
  assert.ok(works >= 2);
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
  { rule_id: "default", scope: { scope_type: "default" } },
  {
    rule_id: "domain:example.com",
    scope: { scope_type: "domain", scope_value: "example.com" },
  },
  {
    rule_id: "user:bo@example.com",
    scope: { scope_type: "user", scope_value: "bo@example.com" },
  },
  {
    rule_id: "group:everyone.in.the.garden.club@example.com",
    scope: {
      scope_type: "group",
      scope_value: "everyone.in.the.garden.club@example.com",
    },
  },
] as const;
const SHARED = ACCOUNTS.flatMap((account) =>
  CALENDARS.map((on) => ({ ...on, account }))
);

/** What a role lets somebody do, and who hears of it. */
const allows = (
  role: (typeof ROLES)[number],
  calendar_id: string,
  isForAll: boolean
): Facts => {
  const isWriter = role === "writer" || role === "writerWithoutPrivateAccess";
  return [
    [role === "none", /may (?:then |now only )?see nothing/u],
    [
      role === "freeBusyReader",
      /may (?:then |now only )?see (?:its )?name, description(?: and|,) busy times/u,
    ],
    [
      role === "freeBusyReader" && calendar_id !== TEAM_ID,
      /working hours and place of work if set|maybe work hours(?: and|,) place/u,
    ],
    [
      role === "reader",
      /may (?:then |now only )?read .*private (?:ones only )?as busy/u,
    ],
    [
      role === "writer",
      /may (?:then |now only )?change .*private(?: ones)? too/u,
    ],
    [
      role === "writerWithoutPrivateAccess",
      /may (?:then |now only )?change .*(?:not private ones|none private)/u,
    ],
    [isWriter, /empty its bin/u],
    [isWriter, /see who has it/u],
    [role === "owner", /may (?:then |now only )?change all.*share it/u],
    [isForAll, /EVERYONE/u],
    [isForAll && role !== "none", PUBLIC],
    [
      isForAll && role !== "none",
      /may be found in a search|maybe in searches/u,
    ],
  ];
};
/** The same of a line that says beside it what somebody could do until then, which proves nothing. */
const withoutBefore = (line: string) =>
  line.replace(/ \((?:until now|saw|was) [^)]*\)/u, "");

const OTHERS =
  /unless (?:another rule|other rules)|gives them more, that stays|Other rules may/u;

test("sharing: everything a role allows, that all may find it, and that other rules stay", () => {
  const shares = SHARED.flatMap((on) =>
    FOR.flatMap(({ scope }) =>
      ROLES.map(
        (role) =>
          [
            { ...on, ...scope, role },
            [
              ...allows(role, on.calendar_id, scope.scope_type === "default"),
              [role === "none", OTHERS],
            ],
          ] as const
      )
    )
  );
  assert.ok(holds(describeShare.line, shares) > 30);
  const changes = SHARED.flatMap((on) =>
    FOR.flatMap(({ rule_id }) =>
      ROLES.flatMap((role) =>
        ROLES.map(
          (role_now) =>
            [
              { ...on, role, role_now, rule_id },
              [
                ...allows(role, on.calendar_id, rule_id === "default"),
                [ROLES.indexOf(role) < ROLES.indexOf(role_now), OTHERS],
                // Said only of less than before; that it is less may also show by the old role.
                ...(ROLES.indexOf(role) < ROLES.indexOf(role_now)
                  ? []
                  : ([[false, /now only/u]] as const)),
              ],
            ] as const
        )
      )
    )
  );
  const changed = holds(
    (input: (typeof changes)[number][0]) =>
      withoutBefore(describeUpdateRule.line(input)),
    changes
  );
  assert.ok(changed > 30);
  const ends = SHARED.flatMap((on) =>
    FOR.map(({ rule_id }) => [{ ...on, rule_id }, [[true, OTHERS]]] as const)
  );
  assert.ok(holds(describeDeleteRule.line, ends) > 5);
});

test("taking away has its way: what somebody had goes first, then the refusal names acl::delete, which has room", async () => {
  const names = {
    account: "a".repeat(32),
    calendar_id: "firstname.lastname@example.com",
    calendar_name: "Family and the garden club",
    role_now: "owner",
  } as const;
  const toBo = {
    ...names,
    account: "a".repeat(30),
    role: "freeBusyReader",
    rule_id: "user:bo.garden@example.com",
  } as const;
  // That it is less than before still shows.
  assert.match(describeUpdateRule.line(toBo), /: may now only see name/u);
  assert.doesNotMatch(describeUpdateRule.line(toBo), /was owner/u);
  assert.match(
    describeUpdateRule.line({ ...toBo, account: "work" }),
    /\(was owner\)/u
  );
  const toAll = {
    ...names,
    role: "freeBusyReader",
    rule_id: "group:everyone.in.the.garden.club@example.com",
  } as const;
  const refused = /google-calendar::acl::delete/u;
  assert.match(describeUpdateRule.line(toAll), refused);
  assert.match(
    describeDeleteRule.line(toAll),
    /^Stop sharing .*(?:unless other rules let|Other rules may still let) them/u
  );
  const { changes, failure } = await runs(updateRule, toAll, there());
  assert.match(String(failure), refused);
  assert.doesNotMatch(String(failure), /everyone\.in|firstname/u);
  assert.deepEqual(changes, []);
  // Giving more than before is no reason to take it all away.
  const more = {
    ...toAll,
    role_now: "none",
    rule_id: `group:${"club".repeat(15)}@example.com`,
  } as const;
  assert.equal(
    describeUpdateRule.line(more),
    "This will be refused: it is too much to show you whole"
  );
});
