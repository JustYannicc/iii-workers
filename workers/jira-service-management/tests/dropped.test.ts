// Every change that puts a new list in an old one's place says whom or what the new one leaves out:
// it is held to Atlassian's own list once the person approved, and one they did not read stops it.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { ASSETS, changesIn, OPS, THERE } from "./desk-answers.ts";
import type { There } from "./desk-answers.ts";
import { examples, joined } from "./examples.ts";
import { approved, isRefused, lineOf } from "./lines-of.ts";

const TEAM = `${OPS}/teams/team-1`;
const team = { team: "Roofers" };
const ofTheTeam = { teamId: "team-1" };
const step = (id: string, type: string) => ({
  condition: "if-not-acked",
  delay: 0,
  notifyType: "default",
  recipient: { id, type },
});

interface Case {
  readonly key: string;
  readonly call: Given;
  readonly names: Schema.JsonObject;
  readonly dropped: readonly string[];
  readonly says: string;
  readonly there: There;
}
const RULE = `${OPS}/notification-rules/nr-1`;
const ONE_CONDITION = {
  conditions: [
    { expectedValue: "disk", field: "message", operation: "contains" },
  ],
  type: "match-all-conditions",
};
const LAPTOP = THERE[`${ASSETS}/object/88`];
const CASES: readonly Case[] = [
  {
    call: {
      ...ofTheTeam,
      body: { enabled: true, rules: [step("u-1", "user")] },
      id: "esc-1",
    },
    dropped: ["schedule Nights (id sch-1)", "Bentley Cook (id u-2)"],
    key: "ops::update-escalation",
    names: { ...team, escalation: "Wake them", whom: ["Ada Lovelace"] },
    says: 'ALL its steps, no longer CALLING "schedule Nights (id sch-1)", "Bentley Cook (id u-2)": ',
    there: {
      [`${TEAM}/escalations/esc-1`]: {
        enabled: true,
        name: "Wake them",
        rules: [
          step("sch-1", "schedule"),
          step("u-1", "user"),
          step("u-2", "user"),
          step("sch-1", "schedule"),
        ],
      },
    },
  },
  {
    call: {
      ...ofTheTeam,
      body: { notify: { type: "none" }, timezone: "UTC" },
      id: "rr-1",
    },
    dropped: ["schedule Nights (id sch-1)"],
    key: "ops::update-routing-rule",
    names: { ...team, rule: "At night" },
    says: ', no longer CALLING "schedule Nights (id sch-1)": CALLS NOBODY',
    there: {
      [`${TEAM}/routing-rules/rr-1`]: {
        name: "At night",
        notify: { id: "sch-1", type: "schedule" },
      },
    },
  },
  {
    call: {
      ...ofTheTeam,
      body: { criteria: { type: "match-all" }, timezone: "UTC" },
      id: "rr-1",
    },
    dropped: ["its advanced condition"],
    key: "ops::update-routing-rule",
    names: { ...team, rule: "At night" },
    says: ", REPLACES its advanced condition: for EVERY alert",
    there: {
      [`${TEAM}/routing-rules/rr-1`]: {
        criteria: { query: "priority:P1", type: "advanced-query" },
        name: "At night",
        notify: { id: "sch-1", type: "schedule" },
      },
    },
  },
  {
    call: {
      body: {
        actionType: "create-alert",
        criteria: ONE_CONDITION,
        enabled: true,
        name: "By day",
      },
      id: "nr-1",
    },
    dropped: ["its advanced condition"],
    key: "ops::update-notification-rule",
    names: { rule: "By day" },
    says: ", REPLACES its advanced condition; it may stay silent for others. ",
    there: {
      [RULE]: {
        criteria: { query: "priority:P1", type: "advanced-query" },
        name: "By day",
      },
    },
  },
  {
    call: {
      alias: "ov-1",
      body: {
        endDate: "2027-01-02T09:00:00Z",
        responder: { type: "noone" },
        rotationIds: ["rot-1"],
        startDate: "2027-01-01T09:00:00Z",
      },
      scheduleId: "sch-1",
    },
    dropped: ["Evenings (id rot-2)"],
    key: "ops::update-override",
    names: { now: "nobody", rotations: ["Weekends"], schedule: "Nights" },
    says: ', no longer in "Evenings (id rot-2)": ',
    there: {
      [`${OPS}/schedules/sch-1/overrides/ov-1`]: {
        responder: { type: "noone" },
        rotationIds: ["rot-1", "rot-2"],
      },
      [`${OPS}/schedules/sch-1/rotations/rot-2`]: { name: "Evenings" },
    },
  },
  {
    call: {
      ...ofTheTeam,
      body: { alertPriority: "P1", alertTags: ["roof"] },
      name: "backup",
    },
    dropped: ["disk"],
    key: "ops::update-heartbeat",
    names: { ...team, heartbeat: "backup" },
    says: ', no longer tagged "disk": ',
    there: {
      [`${TEAM}/heartbeats`]: {
        values: [{ alertTags: ["disk", "roof"], name: "backup" }],
      },
    },
  },
  {
    call: {
      body: {
        actionType: "create-alert",
        criteria: { type: "match-all" },
        enabled: true,
        name: "By day",
        steps: [
          {
            contact: { method: "email", to: "ada@example.com" },
            enabled: true,
          },
        ],
      },
      id: "nr-1",
    },
    dropped: ["sms +1 555 010 0000"],
    key: "ops::update-notification-rule",
    names: { rule: "By day" },
    says: ', no longer with "sms +1 555 010 0000". ',
    there: {
      [RULE]: {
        name: "By day",
        // The call says nothing of schedules, so they stay.
        schedules: ["sch-1"],
        steps: [
          { contact: { method: "sms", to: "+1 555 010 0000" } },
          { contact: { method: "email", to: "ada@example.com" } },
        ],
      },
    },
  },
  {
    call: {
      body: {
        actionType: "schedule-start",
        enabled: true,
        name: "By day",
        notificationTime: ["1-hour-ago"],
        schedules: [],
      },
      id: "nr-1",
    },
    dropped: ["schedule Nights (id sch-1)", "just-before"],
    key: "ops::update-notification-rule",
    names: { rule: "By day" },
    says: ', no longer with "schedule Nights (id sch-1)", "just-before". ',
    there: {
      [RULE]: {
        name: "By day",
        notificationTime: ["just-before", "1-hour-ago"],
        schedules: ["sch-1"],
      },
    },
  },
  {
    call: {
      body: {
        attributes: [
          {
            objectAttributeValues: [{ value: "u-2" }],
            objectTypeAttributeId: "3",
          },
        ],
        objectTypeId: "23",
      },
      id: "88",
      workspaceId: "ws-1",
    },
    dropped: ["Owner: Ada Lovelace"],
    key: "assets::object-update",
    names: {
      attributes: ["Owner"],
      object: "ITSM-88 Ada's laptop",
      type: "Laptop",
      values: ["Bentley Cook"],
    },
    says: ', no longer with "Owner: Ada Lovelace": ',
    there: {
      [`${ASSETS}/object/88`]: joined(LAPTOP, {
        attributes: [
          {
            objectAttributeValues: [
              { displayValue: "Ada Lovelace", user: { key: "u-1" } },
              { displayValue: "Bentley Cook", user: { key: "u-2" } },
            ],
            objectTypeAttributeId: "3",
          },
        ],
      }),
    },
  },
];

test("whom or what a new list leaves out stands in the line, and is all of it", async () => {
  for (const { call, dropped, key, names, says, there } of CASES) {
    const input = joined(call, { names: joined(names, { dropped }) });
    const line = lineOf(key, input);
    assert.ok(line.includes(says), `${key}: ${line}`);
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result } = await approved(key, input, there);
    assert.equal(result._tag, "Success", `${key}: ${JSON.stringify(result)}`);
  }
});

test("a call that does not say what it drops is stopped once approved", async () => {
  for (const { call, dropped, key, names, there } of CASES) {
    for (const said of [[], [...dropped.slice(1), "Cy (id 9)"]]) {
      const input = joined(call, {
        names: joined(names, { dropped: said }),
      });
      // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
      const { result, sent } = await approved(key, input, there);
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof NotWhatWasApproved,
        `${key}: ${JSON.stringify(result)}`
      );
      assert.equal(result.failure.what, "names.dropped", key);
      assert.deepEqual(changesIn(sent), []);
    }
  }
});

test("conditions and hours that are replaced are said to be, and so is what an integration passes on", () => {
  const { call } = examples["ops::integration-outgoing-filters-update"];
  assert.match(
    lineOf("ops::integration-outgoing-filters-update", call),
    /pass on, instead of what it passes on now, only alerts where .* hold; others are not passed on: /u
  );
  const hours = { endHour: 17, endMin: 0, startHour: 9, startMin: 0 };
  assert.match(
    lineOf("ops::update-routing-rule", {
      ...ofTheTeam,
      body: {
        criteria: { type: "match-all" },
        timeRestriction: { restriction: hours, type: "time-of-day" },
        timezone: "UTC",
      },
      id: "rr-1",
      names: { ...team, dropped: [], rule: "At night" },
    }),
    /, in place of any conditions and hours of now; other alerts may CALL nobody: /u
  );
});

const OVERRIDE = {
  endDate: "2027-01-02T09:00:00Z",
  responder: { type: "noone" },
  startDate: "2027-01-01T09:00:00Z",
};

test("an override that names no rotation is for every one, and says so", async () => {
  for (const body of [OVERRIDE, { ...OVERRIDE, rotationIds: null }]) {
    assert.match(
      lineOf("ops::create-override", {
        body,
        names: { schedule: "Nights" },
        scheduleId: "sch-1",
      }),
      /, in every rotation: on call NOBODY\./u
    );
  }
  const key = "ops::update-override";
  const change = {
    alias: "ov-1",
    names: { now: "nobody", schedule: "Nights" },
    scheduleId: "sch-1",
  };
  // What a change without them does to those there are, Atlassian does not say.
  isRefused(
    lineOf(key, { ...change, body: OVERRIDE }),
    /body\.rotationIds has to be given, as they are or others, or null for every one/u
  );
  const every = { ...change, body: { ...OVERRIDE, rotationIds: null } };
  assert.match(lineOf(key, every), /, in every rotation: on call NOBODY\./u);
  const { bodies, result } = await approved(key, every, {
    [`${OPS}/schedules/sch-1/overrides/ov-1`]: {
      responder: { type: "noone" },
      rotationIds: ["rot-1"],
    },
  });
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.match(JSON.stringify(bodies), /"rotationIds":null/u);
});

test("a call that replaces a list and does not say what goes is refused, and its line says so", () => {
  for (const { call, key, names } of CASES) {
    isRefused(
      lineOf(key, joined(call, { names })),
      /names\.dropped has to say what the change takes out .*: an empty list when nothing/u
    );
  }
});

const calling = (names: Schema.JsonObject, ...rules: Schema.JsonArray) => ({
  ...ofTheTeam,
  body: { enabled: true, rules },
  id: "esc-1",
  names: joined(joined({ escalation: "Wake them" }, team), names),
});
const calledNow = (...rules: Schema.JsonArray) => ({
  [`${TEAM}/escalations/esc-1`]: { enabled: true, name: "Wake them", rules },
});
const ofThem = (notifyType: string, id: string, type: string) => ({
  ...step(id, type),
  notifyType,
});

test("one of two called the same has its id, however full the line", () => {
  const call = calling(
    {
      dropped: ["Ada Lovelace (id u-9)", "Cy Young (id u-2)"],
      escalation: "Whoever is awake, around the clock and all year long",
      whom: ["Ada Lovelace"],
    },
    step("u-1", "user")
  );
  assert.match(
    lineOf("ops::update-escalation", call),
    /no longer CALLING "Ada Lovelace \(id u-9\)", "Cy Young": /u
  );
});

test("a team that is still called but not all of it says so", async () => {
  const key = "ops::update-escalation";
  const dropped = ["ALL of team Roofers (id team-1)"];
  const next = ofThem("admins", "team-1", "team");
  const input = calling({ dropped, whom: ["Roofers"] }, next);
  assert.match(
    lineOf(key, input),
    /no longer CALLING "ALL of team Roofers \(id team-1\)": .* admins of this team/u
  );
  const all = ofThem("all", "team-1", "team");
  const admins = await approved(key, input, calledNow(all));
  assert.equal(admins.result._tag, "Success", JSON.stringify(admins.result));
  // From its admins to all of it, and from one kind to the same, drops nobody.
  for (const [before, after] of [
    [next, all],
    [next, next],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result } = await approved(
      key,
      calling({ dropped: [], whom: ["Roofers"] }, after),
      calledNow(before)
    );
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
});

test("a schedule that is deleted but still called stands with its id, and can be taken out", async () => {
  const key = "ops::update-escalation";
  const input = calling(
    {
      dropped: ["schedule (name unknown) (id sch-9)"],
      whom: ["Ada Lovelace"],
    },
    step("u-1", "user")
  );
  assert.match(
    lineOf(key, input),
    /no longer CALLING "schedule \(name unknown\) \(id sch-9\)"/u
  );
  const { result } = await approved(
    key,
    input,
    calledNow(step("sch-9", "schedule"), step("u-1", "user"))
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const team9 = "team (name unknown) (id team-9)";
  const { result: gone } = await approved(
    key,
    calling({ dropped: [team9], whom: ["Ada Lovelace"] }, step("u-1", "user")),
    calledNow(step("team-9", "team"))
  );
  assert.equal(gone._tag, "Success", JSON.stringify(gone));
});

test("a policy that is deleted does not keep its maintenance from being ended", async () => {
  const { result } = await approved(
    "ops::cancel-global-maintenance",
    {
      id: "m-1",
      names: {
        maintenance: "New disks",
        now: ["OFF policy (name unknown) (id pol-9)"],
      },
    },
    {
      [`${OPS}/maintenances/m-1`]: {
        description: "New disks",
        rules: [{ entity: { id: "pol-9", type: "policy" }, state: "disabled" }],
      },
    }
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
});

const QUERY = { query: "tags:prod", type: "advanced-query" };
const NOW_ADVANCED = { query: "priority:P1", type: "advanced-query" };
/** Each kind of rule, changed as the texts of names.dropped, the README and the skill say. */
const RULES = [
  {
    call: (criteria: Schema.JsonObject, dropped: readonly string[]) => ({
      ...ofTheTeam,
      body: { criteria, timezone: "UTC" },
      id: "rr-1",
      names: { ...team, dropped, rule: "At night" },
    }),
    key: "ops::update-routing-rule",
    path: `${TEAM}/routing-rules/rr-1`,
    there: { name: "At night", notify: null },
  },
  {
    call: (criteria: Schema.JsonObject, dropped: readonly string[]) => ({
      body: {
        actionType: "create-alert",
        criteria,
        enabled: true,
        name: "By day",
      },
      id: "nr-1",
      names: { dropped, rule: "By day" },
    }),
    key: "ops::update-notification-rule",
    path: RULE,
    there: { name: "By day" },
  },
];

test("basic criteria drop an advanced condition, and a query in place of a query drops nothing", async () => {
  const goes = ["its advanced condition"];
  for (const { call, key, path, there } of RULES) {
    for (const [next, now, dropped] of [
      [ONE_CONDITION, NOW_ADVANCED, goes],
      [{ type: "match-all" }, NOW_ADVANCED, goes],
      [QUERY, NOW_ADVANCED, []],
      [QUERY, ONE_CONDITION, []],
      [ONE_CONDITION, { type: "match-all" }, []],
      [ONE_CONDITION, null, []],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
      const { result } = await approved(key, call(next, dropped), {
        [path]: { ...there, criteria: now },
      });
      assert.equal(result._tag, "Success", `${key}: ${JSON.stringify(result)}`);
    }
    // Conditions of a kind Atlassian does not say: nobody can tell whether a query goes.
    // oxlint-disable-next-line no-await-in-loop -- as above
    const { result, sent } = await approved(key, call(ONE_CONDITION, []), {
      [path]: { ...there, criteria: {} },
    });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      `${key}: ${JSON.stringify(result)}`
    );
    assert.deepEqual(changesIn(sent), []);
    assert.match(
      lineOf(key, call({ conditions: [] }, [])),
      /^This will be refused/u
    );
  }
  assert.match(
    lineOf("ops::update-routing-rule", {
      ...ofTheTeam,
      body: { notify: null, timezone: "UTC" },
      id: "rr-1",
      names: { ...team, dropped: [], rule: "At night" },
    }),
    /^This will be refused/u
  );
});

test("one of two steps alike that goes is counted", async () => {
  const sms = { method: "sms", to: "+1 555 010 0000" };
  const told = { contact: sms, enabled: true };
  const input = {
    body: {
      actionType: "create-alert",
      criteria: { type: "match-all" },
      enabled: true,
      name: "By day",
      steps: [told],
    },
    id: "nr-1",
    names: { dropped: ["1 of 2 sms +1 555 010 0000"], rule: "By day" },
  };
  const { result } = await approved("ops::update-notification-rule", input, {
    [RULE]: { name: "By day", steps: [told, told] },
  });
  assert.equal(result._tag, "Success", JSON.stringify(result));
});

test("a heartbeat's tag that reads like a rule's condition is still said to go", () => {
  assert.match(
    lineOf("ops::update-heartbeat", {
      ...ofTheTeam,
      body: { alertPriority: "P1", alertTags: ["roof"] },
      name: "backup",
      names: {
        ...team,
        dropped: ["its advanced condition"],
        heartbeat: "backup",
      },
    }),
    /, no longer tagged "its advanced condition": /u
  );
});

const onAlerts = (tellsOf: string) => ({
  body: { actionType: "create-alert", enabled: true, name: "By day" },
  id: "nr-1",
  names: { rule: "By day", tellsOf },
});

test("a rule that told of schedules until now is said to be, or the change stops", async () => {
  const there = { [RULE]: { actionType: "schedule-start", name: "By day" } };
  const key = "ops::update-notification-rule";
  const said = await approved(key, onAlerts("schedule-start"), there);
  assert.equal(said.result._tag, "Success", JSON.stringify(said.result));
  const { result, sent } = await approved(key, onAlerts("create-alert"), there);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.what, "names.tellsOf");
  assert.deepEqual(changesIn(sent), []);
});

const person = (key: string, displayValue: string) => ({
  displayValue,
  user: { key },
});

test("two people of one name in an attribute have their ids", async () => {
  const input = {
    body: {
      attributes: [
        {
          objectAttributeValues: [{ value: "u-2" }],
          objectTypeAttributeId: "3",
        },
      ],
      objectTypeId: "23",
    },
    id: "88",
    names: {
      attributes: ["Owner"],
      dropped: [
        "Owner: Ada Lovelace (id u-1)",
        "Owner: Ada Lovelace (id u-3)",
        "Owner: Grace Hopper",
      ],
      object: "ITSM-88 Ada's laptop",
      type: "Laptop",
      values: ["Bentley Cook"],
    },
    workspaceId: "ws-1",
  };
  const { result } = await approved("assets::object-update", input, {
    [`${ASSETS}/object/88`]: joined(LAPTOP, {
      attributes: [
        {
          objectAttributeValues: [
            person("u-1", "Ada Lovelace"),
            person("u-3", "Ada Lovelace"),
            person("u-4", "Grace Hopper"),
            person("u-2", "Bentley Cook"),
          ],
          objectTypeAttributeId: "3",
        },
      ],
    }),
  });
  assert.equal(result._tag, "Success", JSON.stringify(result));
});
