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
import { approved, lineOf } from "./lines-of.ts";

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
    /pass on, instead of what it passes on now, only alerts where/u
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
      names: { ...team, rule: "At night" },
    }),
    /, in place of its conditions and hours of now: /u
  );
});

test("an override that names no rotation is for every one, and says so", () => {
  const body = {
    endDate: "2027-01-02T09:00:00Z",
    responder: { type: "noone" },
    startDate: "2027-01-01T09:00:00Z",
  };
  assert.match(
    lineOf("ops::create-override", {
      body,
      names: { schedule: "Nights" },
      scheduleId: "sch-1",
    }),
    /, in every rotation: on call NOBODY/u
  );
});
