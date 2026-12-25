// What a call leaves out stays where Atlassian does not say so: it is read once the person approved
// and sent back as it is, and nothing is sent when Atlassian does not say all of it.
import assert from "node:assert/strict";

import { laidOver, NotWhatWasApproved } from "atlassian";
import type { Given } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { ASSETS, changesIn, make, OPS, THERE } from "./desk-answers.ts";

const contractOf = (key: string) =>
  functions.contracts.find(
    ({ id }) => id === `jira-service-management::${key}`
  ) ?? assert.fail(key);

const STEPS = [
  {
    condition: "if-not-acked",
    delay: 5,
    notifyType: "default",
    recipient: { id: "sch-1", type: "schedule" },
  },
];
const ESCALATION = {
  description: "By night",
  enabled: true,
  id: "esc-1",
  name: "Wake them",
  repeat: { closeAlertAfterAll: false, count: 2, waitInterval: 10 },
  rules: STEPS,
};
const HOURS = {
  restriction: { endHour: 18, endMin: 0, startHour: 8, startMin: 0 },
  type: "time-of-day",
};
const ROTATION = {
  endDate: null,
  id: "rot-1",
  length: 1,
  name: "Weekends",
  participants: [{ id: "u-2", type: "user" }, { type: "noone" }],
  startDate: "2026-12-01T09:00:00Z",
  timeRestriction: HOURS,
  type: "weekly",
};
const TYPE = {
  abstractObjectType: false,
  description: "What we carry",
  displayName: "Laptop",
  icon: { id: "7", name: "Monitor" },
  id: "23",
  inherited: true,
  name: "Laptop",
  parentObjectTypeId: 20,
};
const SCHEMA = {
  description: "All of it",
  displayName: "Our assets",
  id: "3",
  name: "Assets",
  objectSchemaKey: "ITSM",
};
const STATUS = {
  category: 1,
  description: "Somebody has it",
  displayName: "In use",
  id: "9",
  name: "In use",
  objectSchemaId: "3",
};
const held = (id: string, ...values: readonly Schema.JsonObject[]) => ({
  objectAttributeValues: values,
  objectTypeAttributeId: id,
});
const OBJECT = {
  attributes: [
    held("1", { value: "Ada's laptop" }),
    held("3", { user: { displayName: "Ada", key: "u-1" } }),
    held("4", { status: { id: "8", name: "Spare" } }),
    // Assets writes this one itself, and nobody can set it.
    held("6", { value: "ITSM-88" }),
    held("7"),
  ],
  id: "88",
  label: "Ada's laptop",
  objectKey: "ITSM-88",
  objectType: { id: "23", name: "Laptop" },
};
const KINDS = [
  { editable: true, id: "1", name: "Name", type: 0 },
  { editable: true, id: "3", name: "Owner", type: 2 },
  { editable: true, id: "4", name: "State", type: 7 },
  { editable: false, id: "6", name: "Key", type: 0 },
  { editable: true, id: "7", name: "Room", type: 0 },
];
const inAssets = { workspaceId: "ws-1" };

interface Case {
  readonly call: Given;
  readonly key: string;
  readonly now: Schema.Json;
  readonly path: string;
  readonly sent: Schema.JsonObject;
}
const CASES: readonly Case[] = [
  {
    call: {
      body: { description: "By day", enabled: true },
      id: "esc-1",
      names: { escalation: "Wake them", team: "Roofers" },
      teamId: "team-1",
    },
    key: "ops::update-escalation",
    now: ESCALATION,
    path: `${OPS}/teams/team-1/escalations/esc-1`,
    sent: {
      description: "By day",
      enabled: true,
      name: "Wake them",
      repeat: ESCALATION.repeat,
      rules: STEPS,
    },
  },
  {
    call: {
      body: { length: 2 },
      id: "rot-1",
      names: {
        now: ["Bentley Cook", "nobody"],
        rotation: "Weekends",
        schedule: "Nights",
      },
      scheduleId: "sch-1",
    },
    key: "ops::update-rotation",
    now: ROTATION,
    path: `${OPS}/schedules/sch-1/rotations/rot-1`,
    sent: {
      length: 2,
      name: "Weekends",
      participants: ROTATION.participants,
      startDate: ROTATION.startDate,
      timeRestriction: HOURS,
      type: "weekly",
    },
  },
  {
    // The new name is shown too, since the old one was.
    call: {
      ...inAssets,
      body: { name: "Notebook" },
      id: "23",
      names: { type: "Laptop" },
    },
    key: "assets::object-type-update",
    now: TYPE,
    path: `${ASSETS}/objecttype/23`,
    sent: {
      abstractObjectType: false,
      description: "What we carry",
      iconId: "7",
      displayName: "Notebook",
      inherited: true,
      name: "Notebook",
    },
  },
  {
    call: {
      ...inAssets,
      body: { description: "What we have" },
      id: "3",
      names: { schema: "Assets" },
    },
    key: "assets::schema-update",
    now: SCHEMA,
    path: `${ASSETS}/objectschema/3`,
    sent: {
      description: "What we have",
      displayName: "Our assets",
      name: "Assets",
      objectSchemaKey: "ITSM",
    },
  },
  {
    call: {
      ...inAssets,
      body: { category: 0, name: "In use", objectSchemaId: "3" },
      id: "9",
      names: { now: "Assets", schema: "Assets", status: "In use" },
    },
    key: "assets::status-update",
    now: STATUS,
    path: `${ASSETS}/config/statustype/9`,
    sent: {
      category: 0,
      description: "Somebody has it",
      displayName: "In use",
      name: "In use",
      objectSchemaId: "3",
    },
  },
  {
    call: {
      ...inAssets,
      body: {
        attributes: [held("1", { value: "Spare laptop" })],
        objectTypeId: "23",
      },
      id: "88",
      names: {
        attributes: ["Name"],
        dropped: [],
        object: "ITSM-88 Ada's laptop",
        type: "Laptop",
        values: ["Spare laptop"],
      },
    },
    key: "assets::object-update",
    now: OBJECT,
    path: `${ASSETS}/object/88`,
    sent: {
      attributes: [
        held("1", { value: "Spare laptop" }),
        held("3", { value: "u-1" }),
        held("4", { value: "8" }),
      ],
      objectTypeId: "23",
    },
  },
];
const tried = async (cases: readonly Case[]) =>
  await make(
    cases.map(({ call, key, now, path }) => ({
      allowed: true,
      contract: contractOf(key),
      input: call,
      there: {
        ...THERE,
        [`${ASSETS}/objecttype/23/attributes`]: KINDS,
        [path]: now,
      },
    }))
  );

test("what a change leaves out goes back as it is", async () => {
  const made = await tried(CASES);
  for (const [at, { key, sent }] of CASES.entries()) {
    const { bodies, result } = made[at] ?? assert.fail(key);
    assert.equal(result._tag, "Success", `${key}: ${JSON.stringify(result)}`);
    assert.deepEqual(bodies, [sent], key);
    assert.match(
      contractOf(key).description,
      /Here what the call leaves out is read first and stays as it is\./u
    );
  }
});

const lacking = (of: Schema.JsonObject, field: string) =>
  Object.fromEntries(Object.entries(of).filter(([key]) => key !== field));
const REST =
  "Nothing was changed: the rest of what is there cannot be sent back as it is now, and Atlassian may empty what a change leaves out.";
const ofRotation = (field: string) =>
  `Nothing was changed: the ${field} of the rotation cannot be sent back as it is now, and Atlassian may empty what a change leaves out. Instead: give body.${field}, on the hour or the half hour.`;

test("nothing is sent when Atlassian does not say what is there, or it cannot go back", async () => {
  const wrong: readonly (readonly [string, Schema.JsonObject, string])[] = [
    ["ops::update-escalation", lacking(ESCALATION, "rules"), REST],
    ...["startDate", "type"].map(
      (field) =>
        ["ops::update-rotation", lacking(ROTATION, field), REST] as const
    ),
    // Atlassian would move these, and with them whose turn it is.
    [
      "ops::update-rotation",
      { ...ROTATION, startDate: "2026-12-01T09:10:00Z" },
      ofRotation("startDate"),
    ],
    [
      "ops::update-rotation",
      { ...ROTATION, endDate: "2027-12-01T09:00:30Z" },
      ofRotation("endDate"),
    ],
    ...["abstractObjectType", "icon", "inherited"].map(
      (field) =>
        ["assets::object-type-update", lacking(TYPE, field), REST] as const
    ),
    ["assets::schema-update", lacking(SCHEMA, "objectSchemaKey"), REST],
    ["assets::status-update", lacking(STATUS, "category"), REST],
    [
      "assets::object-update",
      // Shown, but not in a form a call could set again.
      {
        ...OBJECT,
        attributes: [...OBJECT.attributes, held("8", { displayValue: "Web" })],
      },
      "Nothing was changed: attribute 8 of the object cannot be sent back as it is now, and Atlassian may empty what a change leaves out. Instead: change the object in Assets itself.",
    ],
  ];
  const made = await tried(
    wrong.map(([key, now]) => {
      const { call, path, sent } =
        CASES.find((each) => each.key === key) ?? assert.fail(key);
      return { call, key, now, path, sent };
    })
  );
  for (const [at, { result, sent }] of made.entries()) {
    const [key, , message] = wrong[at] ?? assert.fail();
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      `${key}: ${JSON.stringify(result)}`
    );
    assert.equal(result.failure.reason, "rest_unreadable", key);
    assert.equal(result.failure.message, message, key);
    assert.deepEqual(changesIn(sent), [], key);
  }
});

test("a date off the half hour is the call's to give", async () => {
  const { call, sent, ...each } =
    CASES.find(({ key }) => key === "ops::update-rotation") ?? assert.fail();
  const [made] = await tried([
    {
      ...each,
      call: laidOver(call, {
        body: { length: 2, startDate: "2026-12-01T09:00:00Z" },
      }),
      sent,
      now: { ...ROTATION, startDate: "2026-12-01T09:10:00Z" },
    },
  ]);
  assert.deepEqual(made?.bodies, [sent]);
});
