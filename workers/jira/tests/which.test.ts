// Which one, and before whom: the line of a move names the transition taken, not only where it
// leads; that of a comment on a service desk's request says that the customer reads it; and a value
// that is not sent never shows.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import {
  ChoiceNotFound,
  createComment,
  transitionIssue,
  updateComment,
} from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const EVERYONE = "everyone who sees the issue";
const CUSTOMER = "the customer and everyone who sees the request";
const INTERNAL = "everyone who sees the request but the customer";
const issue = { issue: "Fix the roof" };

type Contract = FunctionSpec<Given, unknown, unknown>;
type There = Readonly<Record<string, Schema.Json>>;

const generated = (key: string): Contract =>
  functions.contracts.find(({ id }) => id === `jira::${key}`) ??
  assert.fail(key);
const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira::${key}`, given) ?? assert.fail(key);
const byHand = (key: keyof typeof BY_HAND, given: Given) =>
  BY_HAND[key].asked.shown(given);
const text = (words: string) => ({
  content: [{ content: [{ text: words, type: "text" }], type: "paragraph" }],
  type: "doc",
  version: 1,
});

interface Try {
  readonly contract: Contract;
  readonly input: Given;
  /** What Jira holds besides, or otherwise. */
  readonly there: There;
}

/** Each call once the person approved it, in turn on one worker. */
const approved = async (tries: readonly Try[]) => {
  const made = await make(
    tries.map(({ there, ...each }) => ({
      ...each,
      allowed: true,
      there: { ...THERE, ...there },
    }))
  );
  return tries.map(({ contract }, at) => made[at] ?? assert.fail(contract.id));
};
/** Why each is stopped, nothing but reads having gone out. */
const stopped = async (tries: readonly Try[]) => {
  const made = await approved(tries);
  return made.map(({ result, sent }, at) => {
    const which = `${tries[at]?.contract.id} ${at}`;
    assert.ok(result._tag === "Failure", which);
    assert.ok(
      sent.every((one) => one.startsWith("GET ")),
      which
    );
    return result.failure;
  });
};
/** The bodies each sends. */
const gone = async (tries: readonly Try[]) => {
  const made = await approved(tries);
  return made.map(({ bodies, result }) => {
    assert.equal(result._tag, "Success", JSON.stringify(result));
    return bodies;
  });
};

/** Both close the issue. */
const CLOSING = {
  [`${API}/issue/PROJ-1/transitions`]: {
    transitions: [
      { id: "31", name: "Approve", to: { name: "Closed" } },
      { id: "41", name: "Reject", to: { name: "Closed" } },
    ],
  },
} satisfies There;

const moves = (id: string, transition: string) => ({
  "api::do-transition": {
    body: { transition: { id } },
    issueIdOrKey: "PROJ-1",
    names: { ...issue, status: "Closed", transition },
  },
  "api::submit-bulk-transition": {
    body: {
      bulkTransitionInputs: [
        { selectedIssueIdsOrKeys: ["PROJ-1"], transitionId: id },
      ],
    },
    names: {
      issues: ["Fix the roof"],
      statuses: ["Closed"],
      transitions: [transition],
    },
  },
});

const MOVES = ["api::do-transition", "api::submit-bulk-transition"] as const;

const eachMove = (id: string, transition: string) =>
  MOVES.map((key) => ({
    contract: generated(key),
    input: moves(id, transition)[key],
    there: CLOSING,
  }));

test("a move names the transition, and one that leads to the same status is another", async () => {
  for (const [id, transition] of [
    ["31", "Approve"],
    ["41", "Reject"],
  ] as const) {
    for (const key of MOVES) {
      assert.ok(
        lineOf(key, moves(id, transition)[key]).includes(
          `to "Closed" by the transition "${transition}" (${id})`
        ),
        key
      );
    }
  }
  await gone(eachMove("31", "Approve"));
  for (const failure of await stopped(eachMove("41", "Approve"))) {
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.match(failure.what, /^names\.transitions?$/u);
  }
});

const moveTo = (to: string, transition: string) => ({
  key: "PROJ-1",
  names: { ...issue, status: "Closed", transition },
  to,
});

test("a status two transitions lead to is refused, naming both; the id says which", async () => {
  const contract = taking(transitionIssue);
  const one = (to: string, transition: string) => ({
    contract,
    input: moveTo(to, transition),
    there: CLOSING,
  });
  const [either, another] = await stopped([
    one("closed", "Approve"),
    one("41", "Approve"),
  ]);
  assert.ok(either instanceof ChoiceNotFound);
  assert.match(
    either.message,
    /Approve \(31, to Closed\), Reject \(41, to Closed\)/u
  );
  assert.ok(another instanceof NotWhatWasApproved);
  assert.match(
    byHand("issues::transition", moveTo("41", "Reject")),
    /to "Closed" by the transition "Reject" \(41\)/u
  );
  assert.deepEqual(await gone([one("41", "Reject"), one("reject", "Reject")]), [
    [{ transition: { id: "41" } }],
    [{ transition: { id: "41" } }],
  ]);
  assert.match(
    byHand("issues::transition", moveTo("Reject", "Approve")),
    /^This will be refused: to has to be the transition's id, or what/u
  );
});

/** PROJ-1 as a request of a service desk, with its comment as `comment` has it. */
const requested = (comment: Schema.JsonObject = {}) => ({
  [`${API}/issue/PROJ-1/comment/100`]: joined(
    {
      author: { displayName: "Bentley Cook" },
      body: text("Looks fine"),
      created: "2026-12-08",
      id: "100",
      updated: "2026-12-08",
    },
    comment
  ),
  [`${API}/project/10000`]: { id: "10000", projectTypeKey: "service_desk" },
});

/** Every call that puts a new comment on an issue, with `seenBy` as who reads it. */
const comments = (seenBy: string) => [
  {
    contract: taking(createComment),
    input: { key: "PROJ-1", names: { ...issue, seenBy }, text: "Done" },
    line: (given: Given) => byHand("comments::create", given),
    says: /^THE CUSTOMER READS THIS\. Comment on PROJ-1/u,
  },
  {
    contract: taking(transitionIssue),
    input: {
      comment: "Dry now",
      key: "PROJ-1",
      names: { ...issue, seenBy, status: "Done", transition: "Finish" },
      to: "Done",
    },
    line: (given: Given) => byHand("issues::transition", given),
    says: /^THE CUSTOMER READS THE COMMENT\. Move PROJ-1/u,
  },
  {
    contract: generated("api::add-comment"),
    input: {
      body: { body: text("Done") },
      issueIdOrKey: "PROJ-1",
      names: { ...issue, seenBy },
    },
    line: (given: Given) => lineOf("api::add-comment", given),
    says: /^THE CUSTOMER READS THIS\. Comment on PROJ-1/u,
  },
  {
    contract: generated("api::link-issues"),
    input: {
      body: {
        comment: { body: text("See there") },
        inwardIssue: { key: "PROJ-1" },
        outwardIssue: { key: "PROJ-2" },
        type: { name: "Blocks" },
      },
      names: { inward: "Fix the roof", outward: "Paint the door", seenBy },
    },
    line: (given: Given) => lineOf("api::link-issues", given),
    says: /^THE CUSTOMER READS THE COMMENT\. Link two/u,
  },
];

test("a new comment on a request says that the customer reads it, or does not go out", async () => {
  const silent = {
    ...requested(),
    [`${API}/project/10000`]: { id: "10000" },
  };
  const open = comments(CUSTOMER);
  const hidden = comments(EVERYONE);
  for (const { input, line, says } of open) {
    assert.match(line(input), says);
  }
  for (const { input, line } of hidden) {
    assert.doesNotMatch(line(input), /CUSTOMER|refused/u);
  }
  await gone(open.map((each) => ({ ...each, there: requested() })));
  for (const failure of await stopped(
    hidden.map((each) => ({ ...each, there: requested() }))
  )) {
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.seenBy");
  }
  for (const failure of await stopped(
    open.map((each) => ({ ...each, there: silent }))
  )) {
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.reason, "unreadable");
    assert.match(
      failure.message,
      /Instead: jira-service-management::comments::create/u
    );
  }
  assert.match(
    lineOf("api::add-comment", {
      body: {
        body: text("Done"),
        visibility: { type: "role", value: "Developers" },
      },
      issueIdOrKey: "PROJ-1",
      names: { ...issue, seenBy: CUSTOMER },
    }),
    /refused: body\.visibility is not taken on a service desk's request/u
  );
});

const commentNames = (seenBy: string) => ({
  ...issue,
  author: "Bentley Cook",
  seenBy,
  text: "Looks fine",
});

const hand = (seenBy: string) => ({
  id: "100",
  key: "PROJ-1",
  names: commentNames(seenBy),
  text: "Done",
});

const raw = (seenBy: string) => ({
  body: { body: text("Done") },
  id: "100",
  issueIdOrKey: "PROJ-1",
  names: commentNames(seenBy),
});

test("a changed comment says who reads it now, an internal note included", async () => {
  const contract = taking(updateComment);
  const kept = {
    jsdPublic: true,
    visibility: { type: "role", value: "Developers" },
  };
  const goes: Try[] = [];
  const stops: Try[] = [];
  for (const [seenBy, says, jsdPublic] of [
    [CUSTOMER, /^THE CUSTOMER READS THIS\. Change the comment by/u, true],
    [
      INTERNAL,
      /^Change the internal note by "Bentley Cook", which the customer does not read, on PROJ-1/u,
      false,
    ],
  ] as const) {
    assert.match(byHand("comments::update", hand(seenBy)), says);
    assert.match(lineOf("api::update-comment", raw(seenBy)), says);
    for (const [spec, input, other] of [
      [contract, hand(seenBy), hand(EVERYONE)],
      [generated("api::update-comment"), raw(seenBy), raw(EVERYONE)],
    ] as const) {
      const there = requested({ jsdPublic });
      goes.push({ contract: spec, input, there });
      stops.push(
        { contract: spec, input: other, there },
        // It is the other kind by now, Jira does not say which, or it is public and kept to a role.
        ...[{ jsdPublic: !jsdPublic }, {}, kept].map((comment) => ({
          contract: spec,
          input,
          there: requested(comment),
        }))
      );
    }
  }
  await gone(goes);
  for (const failure of await stopped(stops)) {
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.seenBy");
  }
});

test("a comment among the changes of an issue is sent where its line says who reads it", () => {
  const update = { comment: [{ add: { body: text("Hello") } }] };
  assert.match(
    lineOf("api::do-transition", {
      ...moves("31", "Approve")["api::do-transition"],
      body: { transition: { id: "31" }, update },
    }),
    /refused: a comment goes through jira::comments::create/u
  );
  assert.match(
    lineOf("api::edit-issue", {
      body: { update },
      issueIdOrKey: "PROJ-1",
      names: issue,
    }),
    /refused: a comment goes through jira::comments::create/u
  );
});

test("a field that has an input of its own is not taken in `fields`", () => {
  const people = ["Ada Lovelace"];
  const update = { key: "PROJ-1", names: issue };
  const create = {
    issue_type: "Task",
    names: { project: "Website" },
    project: "WEB",
    summary: "Tiles",
  };
  assert.match(
    byHand("issues::update", {
      ...update,
      assignee_id: null,
      fields: { assignee: { accountId: "u-1" } },
      names: { ...issue, people },
    }),
    /refused: fields\.assignee is not taken: assignee_id is the input for it/u
  );
  for (const [field, own] of [
    ["description", "description"],
    ["duedate", "due_date"],
    ["labels", "labels"],
    ["priority", "priority"],
    ["summary", "summary"],
  ] as const) {
    const refused = `This will be refused: fields.${field} is not taken: ${own} is the input for it`;
    const fields = { [field]: "x" };
    assert.equal(byHand("issues::update", { ...update, fields }), refused);
    assert.equal(byHand("issues::create", { ...create, fields }), refused);
  }
  for (const [field, own] of [
    ["issuetype", "issue_type"],
    ["parent", "parent"],
    ["project", "project"],
  ] as const) {
    assert.equal(
      byHand("issues::create", { ...create, fields: { [field]: "x" } }),
      `This will be refused: fields.${field} is not taken: ${own} is the input for it`
    );
  }
  assert.match(
    byHand("issues::transition", {
      ...update,
      fields: { comment: "x" },
      names: { ...issue, status: "Done", transition: "Finish" },
      to: "Done",
    }),
    /refused: fields\.comment is not taken/u
  );
});

test("free words are no field's name, also behind a custom field", () => {
  const words = '"Red", nothing else, as a draft only set';
  assert.match(
    lineOf("api::edit-issue", {
      body: { fields: { customfield_10023: "Red", [words]: "x" } },
      issueIdOrKey: "PROJ-1",
      names: { ...issue, fields: ["Colour"] },
    }),
    /^This will be refused: body\.fields holds something/u
  );
});

const moveUnder = (parent: string) => ({
  body: {
    targetToSourcesMapping: {
      "WEB,10001,PROJ-5": {
        inferClassificationDefaults: true,
        inferFieldDefaults: true,
        inferStatusDefaults: true,
        inferSubtaskTypeDefault: true,
        issueIdsOrKeys: ["PROJ-1"],
      },
    },
  },
  names: {
    issues: ["Fix the roof"],
    parent,
    project: "Website",
    type: "Task",
  },
});

test("issues moved under another name it, as Jira does now", async () => {
  const key = "api::submit-bulk-move";
  assert.match(lineOf(key, moveUnder("The roof")), /under PROJ-5 "The roof"/u);
  const [failure] = await stopped([
    { contract: generated(key), input: moveUnder("Another"), there: {} },
  ]);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.parent");
});

const share = (action: string, sharePermissions: Schema.JsonArray) =>
  lineOf("api::bulk-edit-dashboards", {
    body: {
      action,
      entityIds: [10_000],
      permissionDetails: { editPermissions: [], sharePermissions },
    },
    names: { dashboard: "Roof", editedBy: [], seenBy: [] },
  });

test("nobody is no one to watch an issue, nor to share with", () => {
  for (const [key, call] of [
    ["api::add-watcher", { body: "" }],
    ["api::remove-watcher", { accountId: "" }],
  ] as const) {
    assert.match(
      lineOf(key, {
        ...call,
        issueIdOrKey: "PROJ-1",
        names: { ...issue, people: [""] },
      }),
      /^This will be refused: \w+ has to say who/u
    );
  }
  const editors = [{ group: { name: "editors" }, type: "group" }];
  for (const [action, said] of [
    ["addPermission", "ALSO"],
    ["removePermission", "NO LONGER"],
  ] as const) {
    const line = share(action, editors);
    assert.ok(line.includes(`${said} seen by the group "editors"`), line);
    assert.ok(line.includes("changed by the same as now"), line);
    assert.match(share(action, []), /^This will be refused: body\.permission/u);
  }
  assert.match(share("changePermission", []), /then ONLY seen by nobody/u);
});

test("a new project's key stands in quotes", () => {
  assert.match(
    lineOf("api::create-project", {
      body: {
        key: "WEB), for you alone (",
        leadAccountId: "u-1",
        name: "Website",
      },
      names: { people: ["Ada Lovelace"] },
    }),
    /\("WEB\), for you alone \("\)/u
  );
});
