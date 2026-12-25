// What a line must not get wrong: who reads a comment, that nobody is called, and whatever has no
// words. A call that would hide one of these is refused before anything is sent.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { addCustomers, apiAddCustomers } from "../src/contracts.ts";
import { ASSETS, changesIn, make, OPS, THERE } from "./desk-answers.ts";
import type { There } from "./desk-answers.ts";
import { examples, joined } from "./examples.ts";

const WORKER = "jira-service-management";
const lineOf = (key: string, given: Given) =>
  functions.lineOf(`${WORKER}::${key}`, given) ?? assert.fail(key);
const isRefused = (line: string, why: RegExp) => {
  assert.match(line, /^This will be refused: /u);
  assert.match(line, why);
};
const generated = (key: string) =>
  functions.contracts.find(({ id }) => id === `${WORKER}::${key}`) ??
  assert.fail(key);
const approved = async (key: string, input: Given, there: There = {}) => {
  const [made] = await make([
    {
      allowed: true,
      contract: generated(key),
      input,
      there: { ...THERE, ...there },
    },
  ]);
  return made ?? assert.fail(key);
};
const request = { request: "Screen broken" };
const team = { team: "Roofers" };

test("whether the customer reads a comment has to be said, and stands first in the line", () => {
  const raw = { issueIdOrKey: "HELP-1", names: request };
  isRefused(
    lineOf("api::create-request-comment", { ...raw, body: { body: "Hi" } }),
    /body\.public has to say whether the customer reads it/u
  );
  assert.match(
    lineOf("api::create-request-comment", {
      ...raw,
      body: { body: "Hi", public: false },
    }),
    /^Internal note, the customer does not read it\. Comment on HELP-1/u
  );
  const hand = { key: "HELP-1", names: request };
  const file = { base64: "aGk=", content_type: "text/plain", name: "a.txt" };
  for (const [key, call] of [
    ["comments::create", { ...hand, text: "Hi" }],
    ["attachments::add", { ...hand, files: [file] }],
  ] as const) {
    const { shown } = BY_HAND[key].asked;
    isRefused(shown(call), /does not fit/u);
    assert.match(
      shown({ ...call, public: true }),
      /^PUBLIC, THE CUSTOMER READS THIS\. /u
    );
    assert.match(shown({ ...call, public: false }), /^Internal note, /u);
  }
});

test("a move with a comment says that the customer may read it", () => {
  const { shown } = BY_HAND["requests::transition"].asked;
  const call = {
    key: "HELP-1",
    names: { ...request, transition: "Resolve this issue" },
    transition_id: "761",
  };
  assert.match(shown(call), /^Move HELP-1/u);
  assert.match(
    shown({ ...call, comment: "Fixed" }),
    /^THE CUSTOMER MAY READ THE COMMENT\. Move HELP-1/u
  );
});

test("a request's field given by its id shows what it is called, and one given twice is refused", () => {
  const { shown } = BY_HAND["requests::create"].asked;
  const call = {
    names: { desk: "Help desk", type: "Report a problem" },
    request_type_id: "11",
    service_desk_id: "1",
    summary: "Screen broken",
  };
  isRefused(
    shown({ ...call, fields: { summary: "Another" } }),
    /fields\.summary is not taken: summary is the input for it/u
  );
  isRefused(
    shown({ ...call, fields: { Description: { type: "doc" } } }),
    /fields\.Description is not taken: description is the input for it/u
  );
  isRefused(
    shown({ ...call, fields: { priority: { id: "2" } } }),
    /names\.choices needs one name|names\.choices needs 1/u
  );
  isRefused(
    shown({ ...call, fields: { priority: { id: "2", more: "x" } } }),
    /fields holds something no line can show/u
  );
  isRefused(
    shown({ ...call, fields: { '"x", for nobody else': "y" } }),
    /fields holds something no line can show/u
  );
});

const DATES = {
  endDate: "2027-01-02T09:00:00Z",
  startDate: "2027-01-01T09:00:00Z",
};

test("where nobody is called, the line says NOBODY", () => {
  const call = {
    body: { ...DATES, responder: { type: "noone" } },
    names: { schedule: "Nights" },
    scheduleId: "sch-1",
  };
  assert.match(lineOf("ops::create-override", call), /: on call NOBODY\./u);
  isRefused(
    lineOf("ops::create-override", {
      ...call,
      body: { ...DATES, responder: { type: "user" } },
    }),
    /responder needs an id for a user/u
  );
  const rule = {
    body: { criteria: { type: "match-all" }, notify: { type: "none" } },
    names: team,
    teamId: "team-1",
  };
  assert.match(
    lineOf("ops::create-routing-rule", rule),
    /for EVERY alert, CALLS NOBODY/u
  );
  isRefused(
    lineOf("ops::update-escalation", {
      body: { rules: [] },
      id: "esc-1",
      names: { ...team, escalation: "Wake them" },
      teamId: "team-1",
    }),
    /without one nobody is called/u
  );
  isRefused(
    lineOf("ops::create-alert", { body: { message: "x", responders: [] } }),
    /responders has to name somebody/u
  );
});

const switching = (state: string) => ({
  body: {
    ...DATES,
    rules: [{ entity: { id: "pol-1", type: "policy" }, state }],
  },
  names: { ...team, whom: ["Quiet hours"] },
  teamId: "team-1",
});

test("what is switched off is said in capitals", () => {
  const off = { body: { alertPriority: "P1", enabled: false } };
  for (const [key, call] of [
    ["ops::update-schedule", { id: "sch-1", names: { schedule: "Nights" } }],
    [
      "ops::update-2",
      { id: "int-1", names: { integration: "Pager", owner: "the team Ops" } },
    ],
    [
      "ops::update-heartbeat",
      { name: "backup", names: { ...team, heartbeat: "backup" }, teamId: "t" },
    ],
    [
      "ops::update-notification-rule-step",
      { id: "st-1", names: { rule: "By day" }, ruleId: "nr-1" },
    ],
  ] as const) {
    const { body } = off;
    const { alertPriority: _priority, ...alone } = body;
    assert.match(
      lineOf(key, {
        ...call,
        body: key === "ops::update-heartbeat" ? body : alone,
      }),
      /SWITCHED OFF/u,
      key
    );
  }
  assert.match(
    lineOf("ops::create-team-maintenance", switching("disabled")),
    /^Add a maintenance .*; a policy that is OFF holds no alarm back: OFF policy "Quiet hours" \(id pol-1\)/u
  );
  assert.match(
    lineOf("ops::create-team-maintenance", switching("enabled")),
    /^Add a maintenance .*; a policy that is ON can change, delay or SILENCE alarms: ON policy "Quiet hours" \(id pol-1\)/u
  );
});

const routed = (body: Schema.JsonObject) =>
  lineOf("ops::update-routing-rule", {
    body: joined({ timezone: "Europe/Paris" }, body),
    id: "rr-1",
    names: {
      ...team,
      ...(body.criteria !== undefined && { dropped: [] }),
      rule: "At night",
    },
    teamId: "team-1",
  });

const where = (each: Schema.JsonObject) => ({
  criteria: { conditions: [each], type: "match-all-conditions" },
});

test("hours, conditions and queries with anything unknown in them are refused", () => {
  const hours = { endHour: 17, endMin: 0, startHour: 9, startMin: 0 };
  const condition = {
    expectedValue: "disk",
    field: "message",
    operation: "contains",
  };
  for (const body of [
    { timeRestriction: { restriction: hours, type: "now and then" } },
    { timeRestriction: { more: 1, restriction: hours, type: "time-of-day" } },
    where({ ...condition, note: "unseen" }),
    where({ ...condition, order: 3 }),
    {
      criteria: {
        conditionTree: { operator: "OR" },
        query: "message: disk",
        type: "advanced-query",
      },
    },
  ]) {
    isRefused(routed(body), /holds something no line can show|does not fit/u);
  }
  assert.match(
    routed(where({ ...condition, order: 0 })),
    /for alerts where message contains "disk"/u
  );
});

const passing = (body: Schema.JsonObject) =>
  lineOf("ops::integration-outgoing-filters-update", {
    body,
    integrationId: "int-1",
    names: { integration: "Pager" },
  });

test("an integration passes on every alert only without conditions", () => {
  assert.match(
    passing({ conditionMatchType: "match-all" }),
    /pass on EVERY alert/u
  );
  const one = { expectedValue: "P1", field: "priority", operation: "equals" };
  isRefused(
    passing({ conditionMatchType: "match-all", conditions: [one] }),
    /only with them/u
  );
  isRefused(
    passing({ conditionMatchType: "match-any-condition" }),
    /only with/u
  );
  isRefused(passing({ conditions: [one] }), /has to say which alerts pass/u);
});

const LAPTOP = examples["assets::object-update"].call;

const attribute = (id: string, ...values: readonly string[]) => ({
  objectAttributeValues: values.map((value) => ({ value })),
  objectTypeAttributeId: id,
});

const changing = (
  attributes: readonly Schema.JsonObject[],
  names: Schema.JsonObject
) =>
  joined(LAPTOP, {
    body: { attributes, objectTypeId: "23" },
    names: joined({ object: LAPTOP.names.object, type: "Laptop" }, names),
  });

test("an attribute whose values are bare ids is refused, and one that is emptied says so", async () => {
  const empty = changing([attribute("1")], {
    attributes: ["Name"],
    dropped: [],
    values: [],
  });
  assert.match(lineOf("assets::object-update", empty), /"Name" EMPTY/u);
  // Atlassian says what a project's id is nowhere in Assets.
  const project = changing([attribute("5", "10000")], {
    attributes: ["Project"],
    dropped: [],
    values: ["10000"],
  });
  const { result, sent } = await approved("assets::object-update", project);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.what, "names.values");
  assert.deepEqual(changesIn(sent), []);
});

test("what a change replaces comes back in the shape that puts it back", async () => {
  const object = await approved("assets::object-update", LAPTOP);
  assert.ok(object.result._tag === "Success", JSON.stringify(object.result));
  assert.match(
    JSON.stringify(object.result.success),
    /"before":\{"attributes":\[.*"Ada's laptop".*"ITSM-9".*"u-1".*"8"/u
  );
  // A value Assets does not say in words a call could set back: nothing is changed.
  const mute = await approved("assets::object-update", LAPTOP, {
    [`${ASSETS}/object/88`]: joined(THERE[`${ASSETS}/object/88`], {
      attributes: [
        {
          objectAttributeValues: [{ displayValue: "Ada" }],
          objectTypeAttributeId: "3",
        },
      ],
    }),
  });
  assert.equal(mute.result._tag, "Failure");
  assert.deepEqual(changesIn(mute.sent), []);
  const note = examples["ops::update-alert-note"].call;
  const { result } = await approved("ops::update-alert-note", note);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(JSON.stringify(result.success), /"before":\{"note":"On it"\}/u);
});

test("an escalation of no team the alert goes to is looked for among the site's own", async () => {
  const { call } = examples["ops::escalate-alert"];
  const { [`${OPS}/teams/team-1/escalations/esc-1`]: _theirs, ...rest } = THERE;
  const [there, nowhere] = await make(
    [
      { ...rest, [`${OPS}/escalations/esc-1`]: { name: "Wake them" } },
      rest,
    ].map((held) => ({
      allowed: true,
      contract: generated("ops::escalate-alert"),
      input: call,
      there: held,
    }))
  );
  assert.equal(there?.result._tag, "Success", JSON.stringify(there));
  assert.equal(nowhere?.result._tag, "Failure");
  assert.deepEqual(changesIn(nowhere?.sent ?? [""]), []);
});

test("whatever puts a new value in place of an old one hands the old one back", () => {
  const replaces =
    /::(?:activate|assign-alert|change|deactivate|disable-global|enable-global|perform|policies-create|snooze|update|integration-outgoing|team-policies|object-type-change|(?:object|object-type|schema|status)-update)(?:-|$)/u;
  assert.deepEqual(
    Object.entries(functions.marks).flatMap(([key, mark]) =>
      "asks" in mark && replaces.test(key) !== (mark.before !== undefined)
        ? [key]
        : []
    ),
    []
  );
});

test("a new customer and one let into a desk may be mailed, and the line says so", () => {
  assert.equal(
    lineOf("api::create-customer", {
      body: { displayName: "Grace Hopper", email: "grace@example.com" },
    }),
    'Make "grace@example.com" a customer of the WHOLE SITE, called "Grace Hopper". They get an account, and can use every desk that is open to anyone with one. They may be mailed. As default account'
  );
  assert.equal(
    lineOf("api::add-customers", {
      body: { accountIds: ["u-2"] },
      names: { desk: "Help desk", people: ["Bentley Cook"] },
      serviceDeskId: "1",
    }),
    'Make "Bentley Cook" (id u-2) a customer of the desk "Help desk". They can see it and raise requests there. They may be mailed. As default account'
  );
  isRefused(
    lineOf("api::create-customer", { body: { email: "grace@example.com" } }),
    /body\.displayName has to be their name/u
  );
  // An address that is none, and an id that is empty, are refused by the generated ones too.
  for (const email of ["grace", "grace@", "grace hopper@example.com"]) {
    for (const [key, call] of [
      ["api::create-customer", {}],
      ["api::invite-customer", { names: { desk: "D" }, serviceDeskId: "1" }],
    ] as const) {
      isRefused(
        lineOf(key, { ...call, body: { displayName: "Grace", email } }),
        /body\.email has to be the address/u
      );
    }
  }
  for (const id of ["", " "]) {
    isRefused(
      lineOf("api::add-customers", {
        body: { accountIds: ["u-2", id] },
        names: { desk: "Help desk", people: ["Bentley Cook", "Ada"] },
        serviceDeskId: "1",
      }),
      /body\.accountIds holds an empty id/u
    );
  }
});

test("both ways to let people into a desk say that a failed call may have let some in", () => {
  for (const { description } of [addCustomers, apiAddCustomers]) {
    assert.match(description, /status 400, and Atlassian may have added/u);
  }
});
