// What Atlassian fills in where a call is silent, and what a line must therefore say or refuse: a
// thing made switched off, a time zone nobody chose, an id that reads like a text, two of one name.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { BY_HAND } from "../src/by-hand.ts";
import { ASSETS, changesIn, DESK, OPS } from "./desk-answers.ts";
import { joined } from "./examples.ts";
import { approved, isRefused, lineOf } from "./lines-of.ts";

const team = { team: "Roofers" };
const TEAM = { teamId: "team-1" };
const DATES = {
  endDate: "2027-01-02T09:00:00Z",
  startDate: "2027-01-01T09:00:00Z",
};

test("a new heartbeat has to say whether it is on, and its line does", () => {
  const body = { interval: 5, intervalUnit: "minutes", name: "backup" };
  const line = (more: Schema.JsonObject) =>
    lineOf("ops::create-heartbeat", {
      ...TEAM,
      body: joined(body, more),
      names: team,
    });
  isRefused(line({}), /body\.enabled has to say whether it is on/u);
  assert.match(
    line({ enabled: true }),
    /: it raises an alarm of priority "P3" when a system is quiet for 5 minutes/u
  );
  assert.match(
    line({ alertPriority: "P1", enabled: false }),
    /: SWITCHED OFF, it would raise an alarm of priority "P1"/u
  );
});

test("a change Atlassian may switch off, or on, by itself has to say which it is", () => {
  const thing = { owner: "the whole site" };
  for (const [key, call] of [
    ["ops::update-2", { id: "int-1", names: { ...thing, integration: "P" } }],
    ["ops::update-sync", { id: "syn-1", names: { ...thing, sync: "T" } }],
    [
      "ops::update-escalation",
      { ...TEAM, id: "esc-1", names: { ...team, escalation: "Wake them" } },
    ],
  ] as const) {
    const named = { ...call, body: { name: "New" } };
    isRefused(lineOf(key, named), /body\.enabled has to say whether it is on/u);
    assert.match(
      lineOf(key, { ...call, body: { enabled: true, name: "New" } }),
      /switched on, called "New"/u,
      key
    );
  }
});

test("a field Atlassian puts back to its own value has to be given with every change", () => {
  const rotation = {
    id: "rot-1",
    names: { now: ["nobody"], rotation: "Weekends", schedule: "Nights" },
    scheduleId: "sch-1",
  };
  const rule = { ...TEAM, id: "rr-1", names: { ...team, rule: "At night" } };
  const beat = { ...TEAM, name: "b", names: { ...team, heartbeat: "b" } };
  for (const [key, call, field] of [
    ["ops::update-rotation", rotation, /body\.length has to be given/u],
    ["ops::update-routing-rule", rule, /body\.timezone has to be given/u],
  ] as const) {
    isRefused(lineOf(key, { ...call, body: { name: "New" } }), field);
  }
  isRefused(
    lineOf("ops::update-heartbeat", { ...beat, body: { interval: 5 } }),
    /body\.alertPriority has to be given/u
  );
  // Hours without a time zone would be those of the account.
  const hours = { endHour: 17, endMin: 0, startHour: 9, startMin: 0 };
  isRefused(
    lineOf("ops::create-routing-rule", {
      ...TEAM,
      body: {
        notify: { type: "none" },
        timeRestriction: { restriction: hours, type: "time-of-day" },
      },
      names: team,
    }),
    /body\.timezone has to be given/u
  );
});

const startingOver = (repeat: Schema.JsonObject) =>
  lineOf("ops::create-escalation", {
    ...TEAM,
    body: {
      name: "Wake them",
      repeat,
      rules: [
        {
          condition: "if-not-acked",
          delay: 0,
          notifyType: "default",
          recipient: { id: "u-1", type: "user" },
        },
      ],
    },
    names: { ...team, whom: ["Ada Lovelace"] },
  });

test("what Atlassian adds to a new alert, and to an escalation that starts over, is in the line", () => {
  assert.match(
    lineOf("ops::create-alert", { body: { message: "Disk full" } }),
    /priority "P3", from this worker's address, which CALLS whoever/u
  );
  assert.match(
    startingOver({ waitInterval: 10 }),
    /again after 10 min, 1 times, but not who acknowledged, then leaving it open/u
  );
  assert.match(startingOver({}), /not again, then leaving it open/u);
  isRefused(startingOver({ count: 3 }), /holds something no line can show/u);
});

test("a schedule needs a time zone, and says when it is no team's", async () => {
  const body = { name: "Nights" };
  isRefused(
    lineOf("ops::create-schedule", { body }),
    /body\.timezone has to be given: Atlassian takes America\/New_York/u
  );
  assert.match(
    lineOf("ops::create-schedule", {
      body: { ...body, timezone: "Europe/Paris" },
    }),
    /"Nights" for the WHOLE SITE, no team's, with nobody on call yet/u
  );
  const input = {
    body: { ...DATES, responder: { type: "noone" } },
    names: { schedule: "Nights, WHOLE SITE" },
    scheduleId: "sch-1",
  };
  assert.match(
    lineOf("ops::create-override", input),
    /in the WHOLE SITE's schedule "Nights" \(id sch-1\), from/u
  );
  const path = `${OPS}/schedules/sch-1`;
  const none = await approved("ops::create-override", input, {
    [path]: { id: "sch-1", name: "Nights", teamId: null },
  });
  assert.equal(none.result._tag, "Success", JSON.stringify(none.result));
  // It is a team's: the person read otherwise.
  const theirs = await approved("ops::create-override", input);
  assert.ok(
    theirs.result._tag === "Failure" &&
      theirs.result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(changesIn(theirs.sent), []);
});

test("an override of no rotation, and a rotation Atlassian would move, are refused", () => {
  const names = { schedule: "Nights" };
  const body = { ...DATES, responder: { type: "noone" }, rotationIds: [] };
  for (const [key, call] of [
    ["ops::create-override", { names }],
    [
      "ops::update-override",
      { alias: "ov-1", names: { ...names, now: "nobody" } },
    ],
  ] as const) {
    isRefused(
      lineOf(key, { ...call, body, scheduleId: "sch-1" }),
      /body\.rotationIds has to name a rotation/u
    );
  }
  isRefused(
    lineOf("ops::create-rotation", {
      body: {
        participants: [{ type: "noone" }],
        startDate: "2027-01-01T09:10:00Z",
        type: "daily",
      },
      names,
      scheduleId: "sch-1",
    }),
    /body\.startDate has to be on the hour or the half hour/u
  );
});

const asking = (fields: Schema.JsonObject, names: Schema.JsonObject = {}) => ({
  names: joined({ desk: "Help desk", type: "Report a problem" }, names),
  requests: {
    fields,
    request_type_id: "11",
    service_desk_id: "1",
    summary: "Screen broken",
  },
  raw: {
    body: {
      requestFieldValues: fields,
      requestTypeId: "11",
      serviceDeskId: "1",
    },
  },
});
const linesOf = (fields: Schema.JsonObject, names?: Schema.JsonObject) => {
  const call = asking(fields, names);
  return [
    BY_HAND["requests::create"].asked.shown({
      ...call.requests,
      names: call.names,
    }),
    lineOf("api::create-customer-request", { ...call.raw, names: call.names }),
  ];
};

test("a request takes no file by a temporary id, and no id that reads like a text", () => {
  for (const field of ["attachment", "Attachment"]) {
    for (const line of linesOf({ [field]: ["4786e3a5"] })) {
      isRefused(line, /jira-service-management::attachments::add takes/u);
    }
  }
  // A name with a blank or a character nobody sees has no line, nor has a custom field with a capital.
  for (const field of [
    "attachment ",
    "att\u200Bachment",
    "Customfield_10023",
    "customfield_10023 ",
  ]) {
    for (const line of linesOf({ [field]: { value: "Left" } })) {
      isRefused(line, /./u);
    }
  }
  for (const fields of [
    { priority: "2" },
    { reporter: "5b10ac8d82e05b22cc7d4ef5" },
    { components: ["10001"] },
    { assignee: 5 },
  ]) {
    for (const line of linesOf(fields)) {
      isRefused(line, /has to say what it means/u);
    }
  }
  for (const line of linesOf(
    { reporter: { accountId: "5b10ac8d82e05b22cc7d4ef5" } },
    { people: ["Ada Lovelace"] }
  )) {
    assert.match(line, /reporter "Ada Lovelace" \(id …7d4ef5\)/u);
  }
});

test("a custom field that lists its values, or takes a person, is not given a plain text", async () => {
  const fields = "customfield_10010";
  const type = `${DESK}/servicedesk/1/requesttype/11/field`;
  const call = (value: Schema.Json, name: string) => {
    const { names, raw } = asking({ [fields]: value }, { fields: [name] });
    return joined(raw, { names });
  };
  const listed = await approved(
    "api::create-customer-request",
    call("101", "Side")
  );
  const person = {
    fieldId: fields,
    jiraSchema: { type: "user" },
    name: "Boss",
  };
  const somebody = await approved(
    "api::create-customer-request",
    call("u-1", "Boss"),
    { [type]: { requestTypeFields: [person] } }
  );
  for (const { result, sent } of [listed, somebody]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.what, "names.fields");
    assert.match(result.failure.message, /a person as \{ accountId \}/u);
    assert.deepEqual(changesIn(sent), []);
  }
  // A kind Atlassian does not say, or one that holds something else than what stands there.
  for (const jiraSchema of [
    undefined,
    { items: "sd-customerorganization", type: "array" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result } = await approved(
      "api::create-customer-request",
      call(5, "Organizations"),
      {
        [type]: {
          requestTypeFields: [
            {
              fieldId: fields,
              name: "Organizations",
              ...(jiraSchema !== undefined && { jiraSchema }),
            },
          ],
        },
      }
    );
    assert.equal(result._tag, "Failure", JSON.stringify(jiraSchema));
  }
  const free = await approved(
    "api::create-customer-request",
    call("101", "Room"),
    {
      [type]: {
        requestTypeFields: [
          { fieldId: fields, jiraSchema: { type: "string" }, name: "Room" },
        ],
      },
    }
  );
  assert.equal(free.result._tag, "Success", JSON.stringify(free.result));
});

test("a value chosen below another shows both, by word or by id", async () => {
  const side = { fields: ["Side"] };
  const words = { value: "Left", child: { value: "Right" } };
  for (const line of linesOf({ customfield_10010: words }, side)) {
    assert.match(line, /"Side" \(id 10010\) "Left" > "Right"/u);
  }
  const ids = { customfield_10010: { child: { id: "102" }, id: "101" } };
  const names = { ...side, choices: ["Left", "Right"] };
  for (const line of linesOf(ids, names)) {
    assert.match(line, /"Left" \("101"\) > "Right" \("102"\)/u);
  }
  const { raw, names: all } = asking(ids, names);
  const { result } = await approved(
    "api::create-customer-request",
    joined(raw, { names: all })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const [more] = linesOf(
    { customfield_10010: { ...words, note: "unseen" } },
    side
  );
  isRefused(more ?? "", /holds something no line can show/u);
});

test("a comment that is no object is refused, not said to be there without its words", () => {
  isRefused(
    lineOf("api::perform-customer-transition", {
      body: { additionalComment: "Hello customer", id: "761" },
      issueIdOrKey: "HELP-1",
      names: { request: "Screen broken", transition: "Resolve" },
    }),
    /does not fit|additionalComment/u
  );
});

test("who has an alert: what still calls, who no longer does, and whose it was", async () => {
  const names = { alert: "#1234567 Disk full" };
  assert.match(
    lineOf("ops::ack-alert", { id: "al-1", names }),
    /the alert #1234567 "Disk full": .*only steps that call until it is CLOSED still call/u
  );
  const input = {
    body: { accountId: "u-2" },
    id: "al-1",
    names: { alert: "#17 Disk full", people: ["Bentley Cook"] },
  };
  assert.match(
    lineOf("ops::assign-alert", input),
    /If somebody has acknowledged it, nobody else is called any more/u
  );
  const { result } = await approved("ops::assign-alert", input);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(JSON.stringify(result.success), /"before":\{"owner":"u-1"\}/u);
});

test("an action is put beside another, on a side Atlassian does not name", () => {
  const names = { action: "Open", successor: "Shut", sync: "Tickets" };
  const call = { id: "act-1", names, syncId: "syn-1" };
  assert.match(
    lineOf("ops::sync-actions-reorder", {
      ...call,
      body: { successorId: "act-2" },
    }),
    /next to "Shut" \(id act-2\), before or after it: Atlassian does not say/u
  );
  const { successor: _none, ...alone } = names;
  isRefused(
    lineOf("ops::sync-actions-reorder", { ...call, body: {}, names: alone }),
    /./u
  );
});

test("an Assets object says what else points to it, or is not deleted", async () => {
  const input = {
    id: "88",
    names: {
      object: "ITSM-88 Ada's laptop",
      objects: "0",
      requests: "2",
      type: "Laptop",
    },
    workspaceId: "ws-1",
  };
  assert.match(
    lineOf("assets::object-delete", input),
    /the object ITSM-88 "Ada's laptop".* 2 requests and issues and 0 other objects point to it/u
  );
  const path = `${ASSETS}/object/88/referenceinfo`;
  const alone = await approved("assets::object-delete", input, { [path]: [] });
  assert.equal(alone.result._tag, "Success", JSON.stringify(alone.result));
  const linked = await approved("assets::object-delete", input);
  assert.equal(linked.result._tag, "Failure");
  assert.deepEqual(changesIn(linked.sent), []);
});

test("setting up Assets leaves out inheritance, and a status stays whose it is", () => {
  const type = {
    id: "23",
    names: { type: "Laptop" },
    workspaceId: "ws-1",
  };
  for (const field of ["abstractObjectType", "inherited"]) {
    isRefused(
      lineOf("assets::object-type-update", {
        ...type,
        body: { [field]: true, name: "Screen" },
      }),
      new RegExp(`body\\.${field}`, "u")
    );
  }
  const status = {
    body: { category: 1, name: "Used" },
    id: "9",
    workspaceId: "ws-1",
  };
  isRefused(
    lineOf("assets::status-update", {
      ...status,
      names: { now: "Assets", status: "In use" },
    }),
    /body\.objectSchemaId has to be the schema the status belongs to/u
  );
  assert.match(
    lineOf("assets::status-update", {
      ...status,
      names: { now: "every schema", status: "In use" },
    }),
    /^WHOLE SITE, for every schema: change the status "In use" \(id 9\)/u
  );
  isRefused(
    lineOf("assets::status-create", {
      body: { category: 7, name: "Used" },
      names: {},
      workspaceId: "ws-1",
    }),
    /body\.category/u
  );
});
