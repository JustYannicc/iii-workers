// What a call leaves out, who sees it included, is read first and goes back with the change, once the
// person approved. Nothing is sent when Jira does not say it.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Given } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";

const API = "/rest/api/3";
const AGILE = "/rest/agile/1.0";
const ISSUE = `${API}/issue/PROJ-1`;
const issue = { issue: "Fix the roof" };
const RESTRICTED = {
  identifier: "Developers",
  type: "role",
  value: "Developers",
};
const text = (words: string) => ({
  content: [{ content: [{ text: words, type: "text" }], type: "paragraph" }],
  type: "doc",
  version: 1,
});

const contractOf = (key: string) =>
  functions.contracts.find(({ id }) => id === `jira::${key}`) ??
  assert.fail(key);
const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira::${key}`, given) ?? assert.fail(key);
interface Try {
  readonly call: Given;
  readonly key: string;
  /** What Jira has at `path`, in place of what the stand-in has. */
  readonly now: Schema.Json;
  readonly path: string;
}
const tried = async (tries: readonly Try[]) =>
  await make(
    tries.map(({ call, key, now, path }) => ({
      allowed: true,
      contract: contractOf(key),
      input: call,
      there: { ...THERE, [path]: now },
    }))
  );

const COMMENT_AT = `${ISSUE}/comment/100`;
const COMMENT = {
  author: { displayName: "Bentley Cook" },
  body: text("Looks fine"),
  id: "100",
};
const comment = (seenBy: string, more: Schema.JsonObject = {}) => ({
  body: joined({ body: text("Done") }, more),
  id: "100",
  issueIdOrKey: "PROJ-1",
  names: { ...issue, author: "Bentley Cook", seenBy, text: "Looks fine" },
});
const EVERYONE = "everyone who sees the issue";
const DEVELOPERS = "the role Developers";
const ROOFERS = { type: "group", value: "roofers" };
const LINK_AT = `${ISSUE}/remotelink/10040`;
const LINK = {
  application: { name: "Wiki", type: "com.example.wiki" },
  globalId: "wiki=7",
  id: 10_040,
  object: {
    icon: { title: "Wiki", url16x16: "https://example.com/i.png" },
    status: { resolved: true },
    summary: "How we do it",
    title: "Roof",
    url: "https://example.com/roof",
  },
  relationship: "is explained by",
};
const SPRINT_AT = `${AGILE}/sprint/8`;
const SPRINT = {
  endDate: "2027-01-15T09:00:00.000Z",
  goal: "Dry",
  id: 8,
  name: "Sprint 8",
  startDate: "2027-01-01T09:00:00.000Z",
  state: "active",
};
const DASHBOARD_AT = `${API}/dashboard/10000`;
const DASHBOARD = {
  description: "All of the roof",
  editPermissions: [],
  id: "10000",
  name: "Roof",
  sharePermissions: [],
};
const dashboard = (more: Schema.JsonObject = {}) => ({
  body: joined(
    { editPermissions: [], name: "Roof 2", sharePermissions: [] },
    more
  ),
  id: "10000",
  names: { dashboard: "Roof", editedBy: [], seenBy: [] },
});

const FILTER_AT = `${API}/filter/10001`;
const SEARCH_AT = `${API}/filter/search`;
const FILTER = {
  description: "What is open",
  id: "10001",
  jql: "project = WEB",
  name: "Bugs",
  sharePermissions: [
    { id: 1, project: { id: "10000", key: "WEB" }, type: "project" },
    { group: { groupId: "g-1", name: "roofers" }, id: 2, type: "group" },
    { id: 3, type: "loggedin" },
  ],
};
const EDITORS = [
  { id: 4, type: "user", user: { accountId: "u-2", displayName: "Bentley" } },
];
const renamed = {
  body: { name: "Open bugs" },
  id: 10_001,
  names: { filter: "Bugs" },
};
const filterTried = async (
  more: Schema.JsonObject,
  values: Schema.Json = [{ editPermissions: EDITORS, id: "10001" }]
) => {
  const [made] = await make([
    {
      allowed: true,
      contract: contractOf("api::update-filter"),
      input: renamed,
      there: {
        ...THERE,
        [FILTER_AT]: joined(FILTER, more),
        [SEARCH_AT]: { isLast: true, values },
      },
    },
  ]);
  return made ?? assert.fail();
};

test("a filter that gets another name keeps its query and whoever has it", async () => {
  assert.match(
    lineOf("api::update-filter", renamed),
    /named "Open bugs", keeping the rest/u
  );
  const { bodies, result } = await filterTried({});
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(bodies, [
    {
      description: "What is open",
      editPermissions: [{ type: "user", user: { accountId: "u-2" } }],
      jql: "project = WEB",
      name: "Open bugs",
      sharePermissions: [
        { project: { id: "10000" }, type: "project" },
        { group: { groupId: "g-1" }, type: "group" },
        { type: "authenticated" },
      ],
    },
  ]);
});

test("a filter whose shares cannot be sent back is not changed", async () => {
  const project = { id: "10000", key: "WEB" };
  for (const share of [
    // Sent without its role, all of the project would see it.
    { id: 1, project, role: { id: 10_002 }, type: "project" },
    { id: 1, type: "project-unknown" },
    { id: 1, type: "team" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result, sent } = await filterTried({ sharePermissions: [share] });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.what, "sharePermissions of the filter");
    assert.ok(sent.every((each) => each.startsWith("GET ")));
  }
});

test("a filter Jira's search says nothing of is not changed, and the failure says where it can be", async () => {
  for (const values of [[], [{ id: "10001" }]]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result, sent } = await filterTried({}, values);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(
      result.failure.message,
      "Nothing was changed: editPermissions of the filter cannot be sent back as it is now, and Atlassian may empty what a change leaves out. Instead: change the filter in Jira."
    );
    assert.ok(sent.every((each) => each.startsWith("GET ")));
  }
});

test("a project whose count moves between two looks does not stop a filter's new name", async () => {
  let looks = 0;
  /** As Jira answers it: with how many issues the project has by then. */
  const shares = () => {
    looks += 1;
    const project = { id: "10000", insight: { totalIssueCount: looks } };
    return [{ id: 1, project, type: "project" }];
  };
  // A new answer for every look, so nothing here may be copied.
  const there = Object.defineProperties(
    { ...THERE },
    {
      [FILTER_AT]: {
        get: () => joined(FILTER, { sharePermissions: shares() }),
      },
      [SEARCH_AT]: {
        get: () => ({
          isLast: true,
          values: [{ editPermissions: shares(), id: "10001" }],
        }),
      },
    }
  );
  const [made] = await make([
    {
      allowed: true,
      contract: contractOf("api::update-filter"),
      input: renamed,
      there,
    },
  ]);
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
  // The name, then what is there twice, each a filter and its editors.
  assert.equal(looks, 5);
});

/** Each call, what Jira has, and the whole body that goes out. */
const GOES: readonly (Try & {
  readonly says: RegExp;
  readonly sent: Schema.JsonObject;
})[] = [
  {
    call: comment(DEVELOPERS),
    key: "api::update-comment",
    now: joined(COMMENT, { visibility: RESTRICTED }),
    path: COMMENT_AT,
    says: /which stays visible only to "the role Developers",/u,
    sent: { body: text("Done"), visibility: RESTRICTED },
  },
  {
    call: comment(DEVELOPERS, { visibility: ROOFERS }),
    key: "api::update-comment",
    now: joined(COMMENT, { visibility: RESTRICTED }),
    path: COMMENT_AT,
    says: /seen until now by "the role Developers",.* from now on only for the group "roofers"/u,
    sent: { body: text("Done"), visibility: ROOFERS },
  },
  {
    call: comment(EVERYONE),
    key: "api::update-comment",
    now: COMMENT,
    path: COMMENT_AT,
    says: /read by "everyone who sees the issue",/u,
    sent: { body: text("Done") },
  },
  {
    call: {
      body: { timeSpent: "2h" },
      id: "100",
      issueIdOrKey: "PROJ-1",
      names: { ...issue, seenBy: DEVELOPERS, work: "1h by Ada Lovelace" },
    },
    key: "api::update-worklog",
    now: {
      author: { displayName: "Ada Lovelace" },
      id: "100",
      timeSpent: "1h",
      visibility: RESTRICTED,
    },
    path: `${ISSUE}/worklog/100`,
    says: /which stays visible only to "the role Developers",/u,
    sent: { timeSpent: "2h", visibility: RESTRICTED },
  },
  {
    call: {
      body: { object: { title: "Roofs", url: "https://example.com/roof" } },
      issueIdOrKey: "PROJ-1",
      linkId: "10040",
      names: { ...issue, link: ["Roof", "https://example.com/roof"] },
    },
    key: "api::update-remote-issue-link",
    now: LINK,
    path: LINK_AT,
    says: /^Change the web link .* and keep its rest: titled "Roofs"/u,
    sent: {
      application: LINK.application,
      globalId: "wiki=7",
      object: { ...LINK.object, title: "Roofs" },
      relationship: "is explained by",
    },
  },
  {
    call: {
      body: { goal: "Dry by May" },
      names: { sprint: "Sprint 8" },
      sprintId: 8,
    },
    key: "agile::update-sprint",
    now: SPRINT,
    path: SPRINT_AT,
    says: /^Change the sprint "Sprint 8" \(id 8\) for its team and keep its rest: goal "Dry by May"/u,
    sent: {
      endDate: SPRINT.endDate,
      goal: "Dry by May",
      name: "Sprint 8",
      startDate: SPRINT.startDate,
      state: "active",
    },
  },
  {
    call: dashboard(),
    key: "api::update-dashboard",
    now: DASHBOARD,
    path: DASHBOARD_AT,
    says: /named "Roof 2", keeping its description/u,
    sent: {
      description: "All of the roof",
      editPermissions: [],
      name: "Roof 2",
      sharePermissions: [],
    },
  },
  {
    call: dashboard({ description: "Another" }),
    key: "api::update-dashboard",
    now: DASHBOARD,
    path: DASHBOARD_AT,
    says: /named "Roof 2": about "Another"/u,
    sent: {
      description: "Another",
      editPermissions: [],
      name: "Roof 2",
      sharePermissions: [],
    },
  },
];

test("what a change leaves out goes back as it is, and the line says so", async () => {
  const made = await tried(GOES);
  for (const [at, { call, key, says, sent }] of GOES.entries()) {
    const { bodies, result } = made[at] ?? assert.fail(key);
    assert.match(lineOf(key, call), says);
    assert.equal(result._tag, "Success", `${key}: ${JSON.stringify(result)}`);
    assert.deepEqual(bodies, [sent], key);
    assert.match(
      contractOf(key).description,
      /Here what the call leaves out is read first and stays as it is\./u
    );
  }
});

const of = (key: string) =>
  GOES.find((each) => each.key === key) ?? assert.fail(key);

test("nothing is sent when Jira does not say all of what is there", async () => {
  const { object: _object, ...noObject } = LINK;
  const { name: _name, ...noName } = SPRINT;
  const { state: _state, ...noState } = SPRINT;
  const tries = [
    {
      ...of("api::update-comment"),
      now: joined(COMMENT, { jsdPublic: "no", visibility: RESTRICTED }),
    },
    { ...of("api::update-remote-issue-link"), now: noObject },
    { ...of("agile::update-sprint"), now: noName },
    // Jira leaves out dates that are not set, but never this.
    { ...of("agile::update-sprint"), now: noState },
  ];
  for (const { result, sent } of await tried(tries)) {
    assert.equal(result._tag, "Failure", JSON.stringify(result));
    assert.deepEqual(
      sent.filter((each) => !each.startsWith("GET ")),
      []
    );
  }
});

test("an internal note stays one when its text changes, kept to a role or not", async () => {
  const MARK = [{ key: "sd.public.comment", value: { internal: true } }];
  const both = "the role Developers (internal note)";
  const notes = [
    {
      call: comment("everyone who sees the request but the customer"),
      now: joined(COMMENT, { jsdPublic: false }),
      sent: { body: text("Done"), properties: MARK },
    },
    {
      call: comment(both),
      now: joined(COMMENT, { jsdPublic: false, visibility: RESTRICTED }),
      sent: { body: text("Done"), properties: MARK, visibility: RESTRICTED },
    },
  ];
  assert.match(
    lineOf("api::update-comment", comment(both)),
    /which stays visible only to "the role Developers \(internal note\)",/u
  );
  const made = await make(
    notes.map(({ call, now }) => ({
      allowed: true,
      contract: contractOf("api::update-comment"),
      input: call,
      there: {
        ...THERE,
        [COMMENT_AT]: now,
        [`${API}/project/10000`]: {
          id: "10000",
          projectTypeKey: "service_desk",
        },
      },
    }))
  );
  for (const [at, { sent }] of notes.entries()) {
    const { bodies, result } = made[at] ?? assert.fail();
    assert.equal(result._tag, "Success", JSON.stringify(result));
    assert.deepEqual(bodies, [sent]);
  }
});

test("a call for the person's columns that names none is refused", async () => {
  for (const input of [
    {},
    { form: { columns: [] } },
    { form: { columns: [""] } },
    { form: { columns: ["summary", " "] } },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    await assert.rejects(
      make([
        {
          allowed: true,
          contract: contractOf("api::set-user-columns"),
          input,
          there: THERE,
        },
      ]),
      /form\.columns has to name (?:a column|each column); jira::api::reset-user-columns/u
    );
  }
});

test("a role that is replaced says who goes, by their id, and what lets one in alone", () => {
  const role = { id: 10_002, projectIdOrKey: "WEB" };
  const names = { project: "Website", role: "Developers" };
  const ada = "5b10ac8d82e05b22cc7d4ef5";
  const line = lineOf("api::set-actors", {
    ...role,
    body: {
      categorisedActors: {
        "atlassian-group-role-actor": ["editors"],
        "atlassian-user-role-actor": [ada],
      },
    },
    names: {
      ...names,
      now: [
        "Ada Lovelace (id …7d4ef5)",
        "Ada Lovelace (id …aaaaaa)",
        "the group editors",
      ],
      people: ["Ada Lovelace"],
    },
  });
  assert.match(
    line,
    /: out "Ada Lovelace \(id …aaaaaa\)", in from now on "Ada Lovelace" \(id …7d4ef5\), the group "editors"/u
  );
  // A group can be called anything, also what ends like somebody's id.
  assert.match(
    lineOf("api::set-actors", {
      ...role,
      body: { categorisedActors: { "atlassian-user-role-actor": [ada] } },
      names: {
        ...names,
        now: ["Ada Lovelace (id …7d4ef5)", "the group night (id …7d4ef5)"],
        people: ["Ada Lovelace"],
      },
    }),
    /: out "the group night \(id …7d4ef5\)", in from now on/u
  );
  const many = Array.from(
    { length: 20 },
    (_none, at) => `Ada ${at} (id x${at})`
  );
  assert.match(
    lineOf("api::set-actors", {
      ...role,
      body: { categorisedActors: { "atlassian-user-role-actor": [ada] } },
      names: { ...names, now: many, people: ["Ada Lovelace"] },
    }),
    /do less at once, or let one in alone by jira::api::add-actor-users/u
  );
});
