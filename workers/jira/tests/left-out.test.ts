// What a line must not leave out: who loses something, who gains it, and what goes along. Each was
// once missing from a line, and a call that would hide it is refused before anything is sent.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { updateComment } from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira::${key}`, given) ?? assert.fail(key);
const isRefused = (key: string, given: Given, why: RegExp) => {
  const line = lineOf(key, given);
  assert.match(line, /^This will be refused: /u, key);
  assert.match(line, why, key);
};
const approved = async (
  key: string,
  input: Given,
  there: Readonly<Record<string, Schema.Json>> = {}
) => {
  const contract = functions.contracts.find(({ id }) => id === `jira::${key}`);
  assert.ok(contract, key);
  const [made] = await make([
    { allowed: true, contract, input, there: { ...THERE, ...there } },
  ]);
  return made ?? assert.fail(key);
};
const changes = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET "));

const text = (words: string) => ({
  content: [{ content: [{ text: words, type: "text" }], type: "paragraph" }],
  type: "doc",
  version: 1,
});

/** What PROJ-2 can do with the transition 21. */
const leadsTo = (name: string) => ({
  [`${API}/issue/PROJ-2/transitions`]: {
    transitions: [{ id: "21", name: "Finish", to: { name } }],
  },
});

test("a bulk transition that leads its issues to different statuses is stopped", async () => {
  const input = {
    body: {
      bulkTransitionInputs: [
        { selectedIssueIdsOrKeys: ["PROJ-1", "PROJ-2"], transitionId: "21" },
      ],
    },
    names: {
      issues: ["Fix the roof", "Paint the door"],
      statuses: ["Done"],
      transitions: ["Finish"],
    },
  };
  const differs = await approved(
    "api::submit-bulk-transition",
    input,
    leadsTo("Rejected")
  );
  assert.ok(
    differs.result._tag === "Failure" &&
      differs.result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(changes(differs.sent), []);
  const same = await approved(
    "api::submit-bulk-transition",
    input,
    leadsTo("Done")
  );
  assert.equal(same.result._tag, "Success", JSON.stringify(same.result));
  assert.equal(changes(same.sent).length, 1);
});

const COMMENT = {
  body: { body: text("Done") },
  id: "100",
  issueIdOrKey: "PROJ-1",
  names: {
    author: "Bentley Cook",
    issue: "Fix the roof",
    seenBy: "the role Developers",
    text: "Looks fine",
  },
};
const WORK = {
  body: { timeSpent: "1h" },
  id: "100",
  issueIdOrKey: "PROJ-1",
  names: {
    issue: "Fix the roof",
    seenBy: "the role Developers",
    work: "1h by Ada Lovelace",
  },
};

test("a change of a restricted comment or time says who sees it, and half a restriction is refused", async () => {
  for (const [key, call] of [
    ["api::update-comment", COMMENT],
    ["api::update-worklog", WORK],
  ] as const) {
    assert.match(
      lineOf(key, call),
      /, which stays visible only to "the role Developers", on PROJ-1/u
    );
    const group = { type: "group", value: "roofers" };
    assert.match(
      lineOf(key, { ...call, body: { ...call.body, visibility: group } }),
      /, seen until now by "the role Developers", on PROJ-1 .*from now on only for the group "roofers"/u
    );
    for (const visibility of [{}, { type: "role" }, { value: "Developers" }]) {
      isRefused(
        key,
        { ...call, body: { ...call.body, visibility } },
        /both its type, role or group, and its value/u
      );
    }
    const open = "everyone who sees the issue";
    assert.match(
      lineOf(key, { ...call, names: { ...call.names, seenBy: open } }),
      /, read by "everyone who sees the issue", on PROJ-1/u
    );
    // Whoever says that everyone reads it is held to what Jira says.
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const lied = await approved(key, {
      ...call,
      names: { ...call.names, seenBy: open },
    });
    assert.equal(lied.result._tag, "Failure");
    assert.deepEqual(changes(lied.sent), []);
  }
});

test("a comment changed by its plain text keeps who may read it", async () => {
  const input = {
    id: "100",
    key: "PROJ-1",
    names: COMMENT.names,
    text: "Done",
  };
  const contract = taking(updateComment);
  const [made] = await make([{ allowed: true, contract, input, there: THERE }]);
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
  assert.deepEqual(made?.bodies, [
    {
      body: text("Done"),
      visibility: {
        identifier: "Developers",
        type: "role",
        value: "Developers",
      },
    },
  ]);
});

test("a bulk delete names every subtask that goes along", async () => {
  const input = {
    body: { selectedIssueIdsOrKeys: ["PROJ-1", "PROJ-4"] },
    names: { issues: ["Fix the roof", "Big one"] },
  };
  const unnamed = await approved("api::submit-bulk-delete", input);
  assert.ok(
    unnamed.result._tag === "Failure" &&
      unnamed.result.failure instanceof NotWhatWasApproved
  );
  assert.equal(unnamed.result.failure.what, "names.subtasks");
  assert.deepEqual(changes(unnamed.sent), []);
  const named = {
    ...input,
    names: { ...input.names, subtasks: ["PROJ-3"] },
  };
  assert.match(
    lineOf("api::submit-bulk-delete", named),
    /and their subtasks PROJ-3\./u
  );
  const { result } = await approved("api::submit-bulk-delete", named);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  for (const key of ["api::archive-issues", "api::unarchive-issues"]) {
    assert.match(
      lineOf(key, {
        body: { issueIdsOrKeys: ["PROJ-4"] },
        names: { issues: ["Big one"] },
      }),
      /each with its subtasks/u
    );
  }
});

test("a share takes the fields of its type, all of them and no other", () => {
  const filter = "All of it";
  const project = "Website";
  const role = "Developers";
  for (const [body, names] of [
    [
      { projectId: "10000", projectRoleId: "10002", type: "project" },
      { project, role },
    ],
    [{ groupname: "roofers", type: "global" }, { seenBy: [] }],
    [
      { accountId: "5b10ac8d82e05b22cc7d4ef5", type: "authenticated" },
      { people: ["Ada Lovelace"], seenBy: [] },
    ],
    [{ projectId: "10000", type: "projectRole" }, { project }],
    [{ type: "group" }, {}],
    [{ type: "user" }, {}],
  ] as const) {
    isRefused(
      "api::add-share-permission",
      { body, id: 10_001, names: { ...names, filter } },
      /is not taken for a share of the type|a share of the type \w+ needs/u
    );
  }
});

test("a dashboard's shares are changed one dashboard at a time, saying who has it and who loses it", () => {
  const lists = {
    editPermissions: [],
    sharePermissions: [{ group: { name: "editors" }, type: "group" }],
  };
  const names = {
    dashboard: "Roof",
    editedBy: [],
    seenBy: ["the group editors"],
  };
  const call = (action: string, more: Schema.JsonObject = {}) => ({
    body: joined(
      { action, entityIds: [10_000], permissionDetails: lists },
      more
    ),
    names,
  });
  const said = (action: string) =>
    lineOf("api::bulk-edit-dashboards", call(action));
  assert.match(
    said("removePermission"),
    /now seen by "the group editors", changed by nobody: NO LONGER seen by the group "editors"/u
  );
  assert.match(said("addPermission"), /ALSO seen by the group "editors"/u);
  assert.match(
    said("changePermission"),
    /then ONLY seen by the group "editors", then ONLY changed by nobody/u
  );
  isRefused(
    "api::bulk-edit-dashboards",
    call("addPermission", { entityIds: [10_000, 10_001] }),
    /one dashboard at a time/u
  );
  isRefused(
    "api::bulk-edit-dashboards",
    call("changeOwner"),
    /needs body\.changeOwnerDetails/u
  );
});

test("what a change replaces comes back, also when it is said by `update`", async () => {
  const input = {
    body: { update: { summary: [{ set: "Tiles" }] } },
    issueIdOrKey: "PROJ-1",
    names: { issue: "Fix the roof" },
  };
  const { result } = await approved("api::edit-issue", input);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(JSON.stringify(result.success), /"summary":"Fix the roof"/u);
});

test("whatever puts a new value in place of an old one hands the old one back", () => {
  const replaces =
    /::(?:partially-|submit-bulk-|bulk-)?(?:assign|change|do-transition|edit|estimate|move(?!-(?:version|worklogs))|remove-issues|reset|set|toggle|transition|update)(?:-|$)/u;
  assert.deepEqual(
    Object.entries(functions.marks).flatMap(([key, mark]) =>
      "asks" in mark && replaces.test(key) !== (mark.before !== undefined)
        ? [key]
        : []
    ),
    [
      // The order Jira shows the choices of a field in is one list, and can be put back.
      "api::reorder-custom-field-options",
      // A share with everyone takes the place of the others.
      "api::add-share-permission",
      // It updates a link of the same globalId, else it makes one, and then there was none.
      "api::create-or-update-remote-issue-link",
    ]
  );
});

test("a file's type is the caller's word, and stands in quotes", () => {
  const line = lineOf("api::add-attachment", {
    files: [
      {
        base64: "aGk=",
        content_type: "text/plain, 2 bytes) and nothing else",
        name: "a.txt",
      },
    ],
    issueIdOrKey: "PROJ-1",
    names: { issue: "Fix the roof" },
  });
  assert.match(line, /\("text\/plain, 2 bytes\) and nothing else", 2 bytes,/u);
});

test("a group does not read like a person", () => {
  const names = { project: "Website", role: "Developers" };
  const role = { id: 10_002, projectIdOrKey: "WEB" };
  assert.match(
    lineOf("api::add-actor-users", {
      ...role,
      body: { group: ["Ada Lovelace"] },
      names,
    }),
    /Let the group "Ada Lovelace" into/u
  );
  assert.match(
    lineOf("api::set-actors", {
      ...role,
      body: {
        categorisedActors: { "atlassian-group-role-actor": ["roofers"] },
      },
      names: { ...names, now: ["the group editors"] },
    }),
    /out "the group editors", in from now on the group "roofers"/u
  );
});

test("a call that says nothing is refused, not put before the person", () => {
  const issue = { issueIdOrKey: "PROJ-1", names: { issue: "Fix the roof" } };
  const none = { names: { issues: [] } };
  for (const [key, call] of [
    ["api::notify", { ...issue, body: { textBody: "Rain", to: {} } }],
    ["api::notify", { ...issue, body: { to: { watchers: false } } }],
    ["api::archive-issues", { body: { issueIdsOrKeys: [] }, ...none }],
    ["api::unarchive-issues", { body: { issueIdsOrKeys: [] }, ...none }],
    [
      "api::submit-bulk-delete",
      { body: { selectedIssueIdsOrKeys: [] }, ...none },
    ],
    [
      "api::submit-bulk-transition",
      { body: { bulkTransitionInputs: [] }, ...none },
    ],
    ["api::edit-issue", { ...issue, body: { fields: {}, update: {} } }],
    ["agile::rank-issues", { body: { issues: [] }, ...none }],
    ["api::create-issues", { body: { issueUpdates: [] }, names: {} }],
    ["api::add-attachment", { ...issue, files: [] }],
  ] as const) {
    isRefused(key, call, /./u);
  }
});
