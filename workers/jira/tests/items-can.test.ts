// What a page is offered: only what Jira lets this account do, each with a reason where it can't be done
// here, and every action a call its function takes. The free ones are pressed as they are; those that need
// the person's approval are pressed with it, so that none is there that can only fail.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { readItem } from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { FINISH, RESOLUTION, START, TITLE } from "./items-issue.ts";
import { byId, inputOf, named, press } from "./items-press.ts";
import { BEGAN, HOME, issue, JiraSite, world } from "./items-world.ts";

test("what may be done is Jira's word, for the account and the issue's screens", async () => {
  const everything = await press({}, () => true);
  assert.deepEqual(everything.found.map(named), [
    "comment text",
    "move",
    "edit summary",
    "edit description",
    "labels add_labels remove_labels",
    "assignees assignee_id",
    "assignees",
    "watch",
  ]);
  const less = await press(
    { editable: ["summary"], may: ["EDIT_ISSUES", "ASSIGN_ISSUES"] },
    () => true
  );
  assert.deepEqual(less.found.map(named), ["edit summary", "watch"]);
  const reader = await press({ may: [] }, () => true);
  assert.deepEqual(reader.found.map(named), ["watch"]);
  const giving = await press({ may: ["EDIT_ISSUES"] }, () => true);
  assert.ok(!giving.found.some(({ action }) => action === "assignees"));
  const done = await press(
    {
      fields: {
        assignee: null,
        status: { name: "Done", statusCategory: { key: "done" } },
      },
      may: ["ASSIGN_ISSUES", "EDIT_ISSUES"],
    },
    ({ action }) => action === "assignees" || action === "watch"
  );
  // Nobody to take it from, and nothing to wait for.
  assert.deepEqual(done.found.map(named), ["assignees assignee_id"]);
});

test("whatever others see says that it needs the person, and only watching is free", async () => {
  const { found } = await press({}, () => true);
  assert.deepEqual(
    found.filter(({ blocked }) => blocked === undefined).map(named),
    ["watch"]
  );
  for (const { blocked } of found.filter((one) => one.blocked)) {
    assert.equal(blocked?.name, "needs_approval");
    assert.match(blocked.why, /needs your approval.*Do it in Jira/u);
  }
});

test("every free action works as it is pressed", async () => {
  const { fields, id, key } = issue("SHOP-1");
  const answers = new Map<string, Schema.Json>(
    Object.entries({
      "/issue/10001": { fields, id, key },
      "/issue/10001/comment": { comments: [], total: 0 },
      "/issue/10001/remotelink": [],
      "/issue/SHOP-1": { editmeta: { fields: {} }, fields, id, key },
      "/issue/SHOP-1/comment": { comments: [], total: 0 },
      "/mypermissions": { permissions: {} },
      "/myself": { accountId: "ada" },
    })
  );
  const there = world({
    instead: (_, { rest }) =>
      answers.has(rest) ? { body: answers.get(rest), status: 200 } : undefined,
    // A chat observes the watch's event before it starts one.
    stands: { observed: () => true },
    sites: { [HOME]: new JiraSite([]) },
  });
  const { can } = await there.run(
    call(readItem, { id: `issue:${HOME}/shop#shop-1` })
  );
  const free = can.filter(({ blocked }) => blocked === undefined);
  assert.deepEqual(free.map(named), ["watch"]);
  for (const action of free) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    await there.run(
      call(byId(action.function_id), {
        ...inputOf(action),
        // The two fields whoever watches adds to it.
        expires_at: new Date(BEGAN + 3_600_000).toISOString(),
        watch_id: "w-1",
      })
    );
  }
});

test("every action that needs approval goes through once the person gave it", async () => {
  const { found: all } = await press(
    {},
    ({ blocked }) => blocked !== undefined
  );
  assert.equal(all.length, 7);
  for (const { action, needs } of all) {
    // oxlint-disable-next-line no-await-in-loop -- each on an issue of its own, one after another.
    const { approved, found, sent } = await press(
      {},
      (one) =>
        one.action === action &&
        JSON.stringify(one.needs) === JSON.stringify(needs)
    );
    const [one] = found;
    assert.ok(one);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const result = await approved(
      byId(one.function_id),
      inputOf(one, one.choices?.[1])
    );
    assert.equal(
      result._tag,
      "Success",
      `${action}: ${JSON.stringify(result)}`
    );
    assert.ok(
      sent.some(
        ({ method, path }) => method !== "GET" && !path.endsWith("/jql")
      ),
      `${action} changed nothing`
    );
  }
});

test("a move says what Jira demands of it now, with the values it takes", async () => {
  const estimate = {
    name: "Hours",
    required: true,
    schema: {
      custom: "com.atlassian.jira.plugin.system.customfieldtypes:float",
      type: "number",
    },
  };
  const { found } = await press(
    {
      fields: { customfield_10050: 2 },
      transitions: [
        START,
        {
          ...FINISH,
          fields: {
            // Filled already, filled by Jira, or not demanded: none of them is asked for.
            customfield_10050: estimate,
            duedate: {
              hasDefaultValue: true,
              name: "Due",
              required: true,
              schema: { type: "date" },
            },
            fixVersions: {
              name: "Fix versions",
              required: false,
              schema: { type: "array" },
            },
            resolution: RESOLUTION,
          },
        },
        { ...START, id: "12", isAvailable: false },
      ],
    },
    ({ action }) => action === "move"
  );
  assert.deepEqual(
    found[0]?.choices?.map(({ id, input, name, needs }) => ({
      id,
      input,
      name,
      needs,
    })),
    [
      {
        id: "11",
        input: {
          names: { issue: TITLE, status: "In Progress", transition: "Start" },
          to: "11",
        },
        name: "Start → In Progress",
        needs: undefined,
      },
      {
        id: "21",
        input: {
          names: { issue: TITLE, status: "Done", transition: "Finish" },
          to: "21",
        },
        name: "Finish → Done",
        needs: [
          {
            field: "fields.resolution.name",
            name: "Resolution",
            required: true,
            values: ["Done", "Won't Do"],
          },
        ],
      },
    ]
  );
});

const custom = (type: string, more: Record<string, Schema.Json> = {}) => ({
  name: "Colour",
  required: true,
  schema: {
    custom: "com.atlassian.jira.plugin.system.customfieldtypes:x",
    type,
  },
  ...more,
});

test("a move goes through with each kind of field a page can fill in", async () => {
  for (const [field, of] of [
    [
      custom("option", { allowedValues: [{ id: "100", value: "Red" }] }),
      undefined,
    ],
    [custom("date"), "date"],
    [custom("number"), "number"],
    [custom("string"), undefined],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each on an issue of its own, one after another.
    const { approved, found, sent } = await press(
      {
        fields: { customfield_10020: null },
        transitions: [{ ...FINISH, fields: { customfield_10020: field } }],
      },
      ({ action }) => action === "move"
    );
    const [move] = found;
    assert.ok(move);
    const [choice] = move.choices ?? [];
    assert.ok(choice);
    assert.equal(choice.needs?.[0]?.of, of);
    const input = inputOf(move, choice);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const result = await approved(byId(move.function_id), input);
    assert.equal(result._tag, "Success", JSON.stringify(result));
    assert.deepEqual(sent.at(-1)?.body, {
      fields: input.fields,
      transition: { id: "21" },
    });
  }
});

test("a move that demands a comment says who reads it, and goes through", async () => {
  const comment = {
    name: "Comment",
    required: true,
    schema: { system: "comment", type: "comments-page" },
  };
  const {
    approved,
    found,
    issue: there,
  } = await press(
    { transitions: [{ ...FINISH, fields: { comment } }] },
    ({ action }) => action === "move"
  );
  const [move] = found;
  const [finish] = move?.choices ?? [];
  assert.ok(move !== undefined && finish !== undefined);
  assert.deepEqual(
    finish.needs?.map(({ field }) => field),
    ["comment"]
  );
  const result = await approved(byId(move.function_id), inputOf(move, finish));
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(there.comments.at(-1)?.body, textToAdf("And more."));
});

test("a move that demands an assignee asks for one, and goes through", async () => {
  const assignee = {
    name: "Assignee",
    required: true,
    schema: { system: "assignee", type: "user" },
  };
  const { approved, found, sent } = await press(
    {
      fields: { assignee: null },
      transitions: [{ ...FINISH, fields: { assignee } }],
    },
    ({ action }) => action === "move"
  );
  const [move] = found;
  const [finish] = move?.choices ?? [];
  assert.ok(move !== undefined && finish !== undefined);
  assert.deepEqual(finish.needs, [
    {
      field: "fields.assignee.accountId",
      name: "Assignee",
      of: "person",
      required: true,
    },
  ]);
  const result = await approved(byId(move.function_id), inputOf(move, finish));
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(sent.at(-1)?.body, {
    fields: { assignee: { accountId: "u-2" } },
    transition: { id: "21" },
  });
});

const COMMENT = {
  name: "Comment",
  required: true,
  schema: { system: "comment", type: "comments-page" },
};
const commented = async (projectTypeKey: string) => {
  const { found } = await press(
    {
      project: { id: "10000", key: "PROJ", projectTypeKey },
      transitions: [START, { ...FINISH, fields: { comment: COMMENT } }],
    },
    ({ action }) => action === "move"
  );
  return found[0]?.choices?.[1];
};

test("a move that demands a comment can't be made here on a request, or where nobody can say who reads it", async () => {
  const desk = await commented("service_desk");
  assert.match(
    desk?.blocked?.why ?? "",
    /^Jira asks for a comment with it\. On a service desk's request the customer would read it/u
  );
  assert.equal(desk?.needs, undefined);
  assert.ok(!JSON.stringify(desk?.input).includes("seenBy"));
  const strange = await commented("customer_service");
  assert.equal(
    strange?.blocked?.why,
    "Jira asks for a comment with it. Jira does not say who reads it. Move it in Jira."
  );
  assert.equal(strange?.needs, undefined);
});

test("when no move can be made here, moving itself is blocked and says why", async () => {
  const { found } = await press(
    {
      transitions: [
        demands("reviewers", custom("array", { name: "Reviewers" })),
      ],
    },
    ({ action }) => action === "move"
  );
  assert.match(
    found[0]?.blocked?.why ?? "",
    /^Jira asks for something with every move/u
  );
  assert.equal(found[0]?.blocked?.name, undefined);
});

const demands = (id: string, field: Schema.Json) => ({
  ...FINISH,
  fields: { [id]: field },
  id: `9${id.length}`,
});

test("a move that demands what can't be filled in here is blocked, and the others are not", async () => {
  const { found } = await press(
    {
      fields: { environment: null },
      transitions: [
        START,
        demands("assigneeX", custom("user", { name: "Reviewer" })),
        demands(
          "environment",
          custom("string", { name: "Environment", schema: { type: "string" } })
        ),
        demands("components", custom("array", { name: "Components" })),
        demands("customfield_10077", {
          name: "Notes",
          required: true,
          schema: {
            custom:
              "com.atlassian.jira.plugin.system.customfieldtypes:textarea",
            type: "string",
          },
        }),
        demands("priority1", {
          ...RESOLUTION,
          // Two of one name: by the name nobody could tell them apart.
          allowedValues: [{ name: "Same" }, { name: "Same" }],
          name: "Level",
        }),
      ],
    },
    ({ action }) => action === "move"
  );
  const [start, ...others] = found[0]?.choices ?? [];
  assert.equal(start?.blocked, undefined);
  assert.deepEqual(
    others.map(({ blocked }) => blocked?.why.split(" with it")[0]),
    [
      "Jira asks for Reviewer",
      "Jira asks for Environment",
      "Jira asks for Components",
      "Jira asks for Notes",
      "Jira asks for Level",
    ]
  );
});
