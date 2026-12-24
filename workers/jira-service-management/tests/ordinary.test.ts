// Ordinary set-ups on call, with ids as long as Atlassian's: each fits the 256 characters a person
// is shown, says all of it, and never lets two of one name pass for one another.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { moment } from "../src/shows/when.ts";

const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira-service-management::${key}`, given) ??
  assert.fail(key);

const ID = {
  escalation: "4f5b7ef6-95cb-4b2c-8f0f-0e2a7f1b9c21",
  schedule: "0c9e1f3a-5b7d-4e21-9f00-3d5a7c1e9b42",
  team: "c1a5a1f0-7e52-4d0f-8a6e-6d2f9c8e1b07",
};
const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday"];
const DAYS = [...WEEK, "saturday", "sunday"];
const from8To18 = { endHour: 18, endMin: 0, startHour: 8, startMin: 0 };
const weekly = (restrictions: readonly Schema.JsonObject[]) => ({
  restrictions,
  type: "weekday-and-time-of-day",
});
const WORKING_WEEK = weekly(
  WEEK.map((day) => ({ ...from8To18, endDay: day, startDay: day }))
);
const SIX = [
  "Ada Lovelace",
  "Bentley Cook",
  "Grace Hopper",
  "Alan Turing",
  "Mary Jackson",
  "Edsger Dijkstra",
];
const someone = (at: number) => ({
  id: `5b10ac8d82e05b22cc7d4e${at}${at}`,
  type: "user",
});

test("six people take weekly turns through a working week", () => {
  assert.equal(
    lineOf("ops::create-rotation", {
      body: {
        name: "Weekdays",
        participants: SIX.map((_name, at) => someone(at)),
        startDate: "2027-01-04T08:00:00Z",
        timeRestriction: WORKING_WEEK,
        type: "weekly",
      },
      names: { schedule: "Ops_schedule", whom: SIX },
      scheduleId: ID.schedule,
    }),
    'Add rotation "Weekdays" to schedule "Ops_sched…" (id …1e9b42): weekly turns, by "Ada Lovelace", "Bentley Cook", "Grace Hopper", "Alan Turing", "Mary Jackson", "Edsger Dijkstra" (no ids), from 2027-01-04 08:00Z, only Mon–Fri 08:00–18:00. As default account'
  );
});

const step = (delay: number, notifyType: string, recipient: Schema.Json) => ({
  condition: "if-not-acked",
  delay,
  notifyType,
  recipient,
});

test("an escalation of five steps says whom each calls and when", () => {
  const schedule = { id: ID.schedule, type: "schedule" };
  assert.equal(
    lineOf("ops::create-escalation", {
      body: {
        enabled: true,
        name: "Nights",
        rules: [
          step(0, "default", schedule),
          step(5, "next", schedule),
          step(10, "default", someone(0)),
          step(15, "default", someone(1)),
          {
            ...step(30, "all", { id: ID.team, type: "team" }),
            condition: "if-not-closed",
          },
        ],
      },
      names: {
        team: "Roofers",
        whom: [
          "Ops_schedule",
          "Ops_schedule",
          "Ada Lovelace",
          "Bentley Cook",
          "Roofers",
        ],
      },
      teamId: ID.team,
    }),
    'Add escalation "Nights" to team "Roofers" (id …8e1b07): CALLS unless acknowledged: 0 min schedule "Ops_sched…" (id …1e9b42), 5 min next there, 10 min "Ada Lovelace", 15 min "Bentley Cook", unless closed: 30 min ALL of this team (no ids). As default account'
  );
});

test("a routing rule for a working week names its hours and their time zone", () => {
  assert.equal(
    lineOf("ops::create-routing-rule", {
      body: {
        criteria: { type: "match-all" },
        name: "Working hours",
        notify: { id: ID.escalation, type: "escalation" },
        timeRestriction: WORKING_WEEK,
        timezone: "Europe/Paris",
      },
      names: { team: "Roofers", whom: ["Nights"] },
      teamId: ID.team,
    }),
    'Add a routing rule for the alarms of the team "Roofers" (id …8e1b07): for EVERY alert, called "Working hours", CALLS escalation "Nights" (id …1b9c21), only Mon–Fri 08:00–18:00, time zone "Europe/Paris". As default account'
  );
});

const own = (to: string) => ({
  contact: { method: "sms", to },
  enabled: true,
  sendAfter: 5,
});
const OWN_RULE = {
  actionType: "create-alert",
  criteria: { type: "match-all" },
  enabled: true,
  name: "By day",
};
const STAND_IN = {
  alias: "c73c3ffa-dcc3-4f28-ad13-d150ec108fc9",
  body: {
    endDate: "2027-01-11T08:00:00Z",
    responder: someone(0),
    startDate: "2027-01-04T08:00:00Z",
  },
  scheduleId: ID.schedule,
};
const standsIn = {
  now: "Bentley Cook",
  rotations: ["Weekdays"],
  schedule: "Nights",
  whom: ["Ada Lovelace"],
};
const ROTATION = "dec43451-becf-4d2b-99c6-2f98ff2c1eb3";
/** Changes a team makes every week, each with what the new list leaves out. */
const CHANGES: readonly (readonly [
  what: string,
  key: string,
  call: Given,
  says: RegExp,
])[] = [
  [
    "an escalation of two steps, one person dropped",
    "ops::update-escalation",
    {
      body: {
        enabled: true,
        rules: [
          step(0, "default", { id: ID.schedule, type: "schedule" }),
          step(5, "default", someone(0)),
        ],
      },
      id: ID.escalation,
      names: {
        dropped: ["Bentley Cook (id …7d4e11)"],
        escalation: "Nights",
        team: "Roofers",
        whom: ["Nights", "Ada Lovelace"],
      },
      teamId: ID.team,
    },
    /no longer CALLING "Bentley Cook/u,
  ],
  [
    "an escalation of one step, two people dropped",
    "ops::update-escalation",
    {
      body: { enabled: true, rules: [step(0, "default", someone(0))] },
      id: ID.escalation,
      names: {
        dropped: ["Bentley Cook (id …7d4e11)", "Grace Hopper (id …7d4e22)"],
        escalation: "Nights",
        team: "Roofers",
        whom: ["Ada Lovelace"],
      },
      teamId: ID.team,
    },
    /no longer CALLING "Bentley Cook[^"]*", "Grace Hopper/u,
  ],
  [
    "an override of every rotation that is for one now",
    "ops::update-override",
    {
      ...STAND_IN,
      body: { ...STAND_IN.body, rotationIds: [ROTATION] },
      names: { ...standsIn, dropped: ["every other rotation"] },
    },
    /no longer in every other rotation: /u,
  ],
  [
    "an override with one rotation dropped",
    "ops::update-override",
    {
      ...STAND_IN,
      body: { ...STAND_IN.body, rotationIds: [ROTATION] },
      names: { ...standsIn, dropped: ["Weekends (id …7606d8)"] },
    },
    /no longer in "Weekends/u,
  ],
  [
    "a routing rule with new conditions and another schedule",
    "ops::update-routing-rule",
    {
      body: {
        criteria: {
          conditions: [
            { expectedValue: "disk", field: "message", operation: "contains" },
          ],
          type: "match-all-conditions",
        },
        notify: { id: ID.schedule, type: "schedule" },
        timezone: "Europe/Paris",
      },
      id: ID.escalation,
      names: {
        dropped: ["schedule Weekends (id …7606d8)"],
        rule: "At night",
        team: "Roofers",
        whom: ["Nights"],
      },
      teamId: ID.team,
    },
    /no longer CALLING "schedule Weekends/u,
  ],
  [
    "an own alarm rule of one step, one dropped",
    "ops::update-notification-rule",
    {
      body: { ...OWN_RULE, steps: [own("+1 555 010 0000")] },
      id: ID.escalation,
      names: { dropped: ["email ada@example.com"], rule: "By day" },
    },
    /no longer with "email ada@example\.com"/u,
  ],
  [
    "an own alarm rule of two steps, none dropped",
    "ops::update-notification-rule",
    {
      body: {
        ...OWN_RULE,
        steps: [own("+1 555 010 0000"), own("+1 555 010 0001")],
      },
      id: ID.escalation,
      names: { dropped: [], rule: "By day" },
    },
    /0000" after 5 min; by sms at "\+1 555 010 0001"/u,
  ],
];

test("a list changed by one or two fits, with whoever it leaves out", () => {
  for (const [what, key, call, says] of CHANGES) {
    assert.match(lineOf(key, call), says, what);
  }
});

test("two of one name have their ids beside them, however full the line", () => {
  const line = lineOf("ops::create-rotation", {
    body: {
      participants: [
        someone(1),
        someone(2),
        ...SIX.map((_n, at) => someone(at + 3)),
      ].slice(0, 6),
      startDate: "2027-01-04T08:00:00Z",
      type: "weekly",
    },
    names: {
      schedule: "Ops_schedule",
      whom: ["Ada Lovelace", "Ada Lovelace", ...SIX.slice(1, 5)],
    },
    scheduleId: ID.schedule,
  });
  assert.match(
    line,
    /"Ada Lovelace" \(id …7d4e11\), "Ada Lovelace" \(id …7d4e22\)/u
  );
});

test("two schedules whose names are cut to the same have their ids at every step", () => {
  const ids = ["aaaaaa", "bbbbbb", "cccccc"];
  const names = ids.map((id) => `Operations around the clock ${id}`);
  const calling = (order: readonly number[]) =>
    lineOf("ops::create-escalation", {
      body: {
        name: "Nights",
        rules: order.map((at, place) =>
          step(place * 5, "default", {
            id: `${ID.schedule}${ids[at]}`,
            type: "schedule",
          })
        ),
      },
      names: { team: "Roofers", whom: order.map((at) => names[at] ?? "") },
      teamId: ID.team,
    });
  const [one, other] = [calling([0, 1, 0]), calling([0, 1, 1])];
  assert.match(
    one,
    /"(?<cut>Operations [^"]*…)" \(id …aaaaaa\).*"\k<cut>" \(id …bbbbbb\).*"\k<cut>" \(id …aaaaaa\)/u
  );
  assert.notEqual(one, other);
});

test("a role says once what it allows and once what it does not, and that it may replace another", () => {
  const role = {
    may: ["alert-action", "alert-create"],
    not: [
      "alert-delete",
      "alert-delete-note",
      "alert-close",
      "alert-close-all",
    ],
  };
  assert.equal(
    lineOf("ops::assign-custom-role", {
      body: { accountId: someone(1).id, roleId: ID.team },
      names: {
        people: ["Bentley Cook"],
        rights: [
          "like user",
          ...role.may.map((each) => `may ${each}`),
          ...role.not.map((each) => `may not ${each}`),
        ],
        role: "FinanceRole",
      },
    }),
    'WHOLE SITE: give "Bentley Cook" (id …7d4e11) the role "FinanceRole" (id …8e1b07), which may replace theirs: like user; may alert-action, alert-create; may not alert-delete, alert-delete-note, alert-close, alert-close-all. As default account'
  );
});

const hoursOf = (restrictions: readonly Schema.JsonObject[]) =>
  /only (?<hours>.*), time zone/u.exec(
    lineOf("ops::create-routing-rule", {
      body: {
        notify: { type: "none" },
        timeRestriction: weekly(restrictions),
        timezone: "Europe/Paris",
      },
      names: { team: "Roofers" },
      teamId: ID.team,
    })
  )?.groups?.hours;
const stretch = (startDay: string, endDay: string, more = {}) => ({
  ...from8To18,
  endDay,
  startDay,
  ...more,
});

test("the hours of a week are said together only where they are the same", () => {
  const nights = { endHour: 8, startHour: 18 };
  for (const [restrictions, says] of [
    [
      [stretch("monday", "friday")],
      "Mon 08:00 until Fri 18:00 without a break",
    ],
    [
      [stretch("friday", "friday"), stretch("monday", "monday")],
      "Mon, Fri 08:00–18:00",
    ],
    [DAYS.map((day) => stretch(day, day)), "Mon–Sun 08:00–18:00"],
    [
      WEEK.map((day, at) => stretch(day, DAYS[at + 1] ?? "", nights)),
      "Mon–Fri 18:00–08:00 the next day",
    ],
    [
      [stretch("sunday", "monday", nights), stretch("saturday", "saturday")],
      "Sun 18:00–08:00 the next day and Sat 08:00–18:00",
    ],
    [
      [stretch("monday", "monday", nights)],
      "Mon 18:00 until the next Mon 08:00",
    ],
  ] as const) {
    assert.equal(hoursOf(restrictions), says);
  }
});

test("a moment is written short only where that is all of it", () => {
  for (const [given, says] of [
    ["2027-01-04T08:00:00Z", "2027-01-04 08:00Z"],
    ["2027-01-04T08:00:30.000+01:00", "2027-01-04 08:00:30+01:00"],
    ["2027-02-30T08:00:00Z", '"2027-02-30T08:00:00Z"'],
    ["2027-01-04T08:00:00", '"2027-01-04T08:00:00"'],
    ["2027-01-04T08:00:00.5Z", '"2027-01-04T08:00:00.5Z"'],
    ["tomorrow", '"tomorrow"'],
    ["", '""'],
  ] as const) {
    assert.equal(moment(given), says);
  }
});
