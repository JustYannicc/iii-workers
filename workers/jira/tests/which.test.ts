// Which one, and before whom: the line of a move names the transition taken, not only where it
// leads; that of a comment on a service desk's request says that the customer reads it; and a value
// that is not sent never shows.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import {
  ChoiceNotFound,
  CommentNotAdded,
  createComment,
  transitionIssue,
  updateComment,
  updateIssue,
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
  /** What Jira answers the change with, where that matters. */
  readonly made?: Schema.Json;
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
/** A project of a type Atlassian names without saying who reads a comment there, and of none it does. */
const ofType = (projectTypeKey: string) => ({
  ...requested({ jsdPublic: false }),
  [`${API}/project/10000`]: { id: "10000", projectTypeKey },
});

/** Every call that puts a new comment on an issue, with `seenBy` as who reads it. */
const comments = (seenBy: string) => [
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

/** A comment by the function written by hand, which says on a request with `internal` who reads it. */
const added = (more: Given) => ({
  contract: taking(createComment),
  input: joined({ key: "PROJ-1", names: issue, text: "Done" }, more),
});
const OPEN = { names: { ...issue, seenBy: EVERYONE } };
const addedLine = (more: Given) =>
  byHand("comments::create", added(more).input);

test("the line of a comment on a request says first who reads it", () => {
  assert.match(
    addedLine({ internal: true }),
    /^INTERNAL NOTE, the customer does not read it\. Comment on PROJ-1/u
  );
  assert.match(
    addedLine({ internal: false }),
    /^THE CUSTOMER READS THIS\. Comment on PROJ-1/u
  );
  assert.match(addedLine(OPEN), /^Comment on PROJ-1/u);
  // Refused before anybody is asked: said the way it was before, and said twice.
  assert.match(
    addedLine({ names: { ...issue, seenBy: CUSTOMER } }),
    /refused: on a service desk's request internal has to say who reads the comment/u
  );
  assert.match(
    addedLine({ ...OPEN, internal: false }),
    /refused: names\.seenBy is not taken beside internal/u
  );
});

test("a comment on a request goes out only with internal, and one elsewhere only without", async () => {
  await gone(
    [true, false].map((internal) => ({
      ...added({ internal }),
      made: {
        created: "2026-12-08",
        id: "101",
        jsdPublic: !internal,
        updated: "2026-12-08",
      },
      there: requested(),
    }))
  );
  const [silent, elsewhere, unknown] = await stopped([
    { ...added(OPEN), there: requested() },
    { ...added({ internal: true }), there: ofType("software") },
    { ...added({ internal: true }), there: ofType("customer_service") },
  ]);
  for (const [failure, says] of [
    [silent, /internal has to say who reads the comment/u],
    [elsewhere, /only for a service desk's request.*Leave it out/u],
    [unknown, /does not say whether this is a service desk's request/u],
  ] as const) {
    assert.ok(failure instanceof CommentNotAdded);
    assert.match(failure.message, says);
  }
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

test("in a project of another type nothing says who reads a comment, and none goes out", async () => {
  for (const type of ["customer_service", "brand_new"]) {
    const there = ofType(type);
    const tries: Try[] = [EVERYONE, CUSTOMER].flatMap((seenBy) => [
      ...comments(seenBy).map((each) => ({ ...each, there })),
      {
        contract: taking(updateComment),
        input: hand(seenBy),
        there,
      },
      {
        contract: generated("api::update-comment"),
        input: raw(seenBy),
        there,
      },
    ]);
    tries.push({ ...added(OPEN), there });
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    for (const failure of await stopped(tries)) {
      assert.ok(failure instanceof NotWhatWasApproved, type);
      assert.equal(failure.reason, "unreadable", type);
      assert.equal(failure.what, "names.seenBy", type);
    }
  }
  const everyone = [...comments(EVERYONE), added(OPEN)];
  for (const type of ["software", "business", "product_discovery"]) {
    // oxlint-disable-next-line no-await-in-loop -- as above
    await gone(everyone.map((each) => ({ ...each, there: ofType(type) })));
  }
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

test("a comment among an issue's fields or changes is refused in every form, naming where it goes", () => {
  const refused = /refused: a comment goes through jira::comments::create/u;
  const project = { key: "WEB" };
  const forms: readonly Schema.Json[] = [
    [{ add: { body: text("Hello") } }],
    "Hello",
    { comments: [{ body: "Hello" }] },
    [],
  ];
  for (const comment of forms) {
    // What is no list does not fit `update` at all.
    const update = Array.isArray(comment) ? [{ update: { comment } }] : [];
    for (const body of [...update, { fields: { Comment: comment } }]) {
      for (const [key, call] of [
        ["api::do-transition", moves("31", "Approve")["api::do-transition"]],
        ["api::edit-issue", { issueIdOrKey: "PROJ-1", names: issue }],
        ["api::create-issue", { body: { fields: { project } }, names: {} }],
      ] as const) {
        const { body: rest = {} } = "body" in call ? call : {};
        const fields = {
          ...("fields" in rest && rest.fields),
          ...("fields" in body && body.fields),
        };
        assert.match(
          lineOf(key, { ...call, body: { ...rest, ...body, fields } }),
          refused,
          key
        );
      }
      const issueUpdates = [
        { fields: { project } },
        { ...body, fields: { project, ...("fields" in body && body.fields) } },
      ];
      assert.match(
        lineOf("api::create-issues", { body: { issueUpdates }, names: {} }),
        refused
      );
    }
    const fields = { comment };
    assert.match(
      byHand("issues::update", { fields, key: "PROJ-1", names: issue }),
      refused
    );
    assert.match(
      byHand("issues::create", {
        fields,
        issue_type: "Task",
        names: { project: "Website" },
        project: "WEB",
        summary: "Tiles",
      }),
      refused
    );
  }
});

test("a number is a transition's id, never another one's name", async () => {
  const [failure] = await stopped([
    {
      contract: taking(transitionIssue),
      input: moveTo("31", "31"),
      there: {
        [`${API}/issue/PROJ-1/transitions`]: {
          transitions: [{ id: "5", name: "31", to: { name: "Closed" } }],
        },
      },
    },
  ]);
  assert.ok(failure instanceof ChoiceNotFound);
  assert.match(failure.message, /31 \(5, to Closed\)/u);
});

test("transitions that cannot be read stop the move, which says that nothing was changed", async () => {
  const [failure] = await stopped([
    {
      contract: taking(transitionIssue),
      input: moveTo("31", "Approve"),
      there: { [`${API}/issue/PROJ-1/transitions`]: { transitions: "none" } },
    },
  ]);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.transition");
  assert.match(failure.message, /^Nothing was changed: /u);
});

const putUnder = (parent: string) => ({
  fields: { parent: { key: "PROJ-5" } },
  key: "PROJ-1",
  names: { ...issue, parent },
});

test("an issue put under another names it, as Jira does now", async () => {
  assert.match(
    byHand("issues::update", putUnder("The roof")),
    /putting it under "The roof": parent "PROJ-5"/u
  );
  const [failure] = await stopped([
    { contract: taking(updateIssue), input: putUnder("Another"), there: {} },
  ]);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.parent");
});

const LONG =
  "A name that is so long that no line has the room for all of it ".repeat(4);

test("a thing two can share the name of has its id in the line, also where the name is cut", () => {
  const of = (key: string, call: Given, id: string) => {
    const line = lineOf(key, call);
    assert.ok(line.includes(`…" (id ${id})`), line);
  };
  of("agile::delete-board", { boardId: 7, names: { board: LONG } }, "7");
  of("agile::delete-sprint", { names: { sprint: LONG }, sprintId: 8 }, "8");
  of("api::trash-plan", { names: { plan: LONG }, planId: 3 }, "3");
  of(
    "api::delete-filter",
    { id: 10_001, names: { filter: LONG, owner: "Ada Lovelace", seenBy: [] } },
    "10001"
  );
  of(
    "api::delete-dashboard",
    { id: "10000", names: { dashboard: LONG, seenBy: [] } },
    "10000"
  );
  of(
    "api::remove-gadget",
    {
      dashboardId: 10_000,
      gadgetId: 6,
      names: { dashboard: "D", gadget: LONG },
    },
    "6"
  );
  // Two custom fields can be called the same.
  assert.match(
    lineOf("api::edit-issue", {
      body: { fields: { customfield_10023: 1, customfield_10024: 2 } },
      issueIdOrKey: "PROJ-1",
      names: { dropped: [], ...issue, fields: ["Points", "Points"] },
    }),
    /"Points" \(id 10023\) 1, "Points" \(id 10024\) 2/u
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
      fields: { assignee: { accountId: "5b10ac8d82e05b22cc7d4ef5" } },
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

test("a move takes no comment among its fields, however the word is written", () => {
  for (const name of ["Comment", "COMMENT"]) {
    assert.match(
      byHand("issues::transition", {
        fields: { [name]: "Hello" },
        key: "PROJ-1",
        names: { ...issue, status: "Done", transition: "Finish" },
        to: "Done",
      }),
      new RegExp(
        `refused: fields\\.${name} is not taken: comment is the input`,
        "u"
      )
    );
  }
});

/** `name` with a capital, with a blank at its end, and with a character nobody sees. */
const otherwise = (name: string) => [
  `${name.charAt(0).toUpperCase()}${name.slice(1)}`,
  `${name} `,
  `${name.slice(0, 3)}\u200B${name.slice(3)}`,
];

test("a field with an input of its own, a comment or a custom field is refused in any other spelling", () => {
  const byHands = [
    ["issues::update", { key: "PROJ-1", names: issue }],
    [
      "issues::create",
      {
        issue_type: "Task",
        names: { project: "Website" },
        project: "WEB",
        summary: "Tiles",
      },
    ],
    [
      "issues::transition",
      {
        key: "PROJ-1",
        names: { ...issue, status: "Done", transition: "Finish" },
        to: "Done",
      },
    ],
  ] as const;
  for (const name of ["comment", "description"].flatMap(otherwise)) {
    for (const [key, call] of byHands) {
      const line = byHand(key, { ...call, fields: { [name]: "x" } });
      assert.match(line, /^This will be refused: /u, `${key} ${name}: ${line}`);
    }
  }
  // The same calls with an ordinary field are asked.
  for (const [key, call] of byHands) {
    const line = byHand(key, { ...call, fields: { environment: "x" } });
    assert.doesNotMatch(line, /^This will be refused: /u, line);
  }
  const summary = byHand("issues::update", {
    ...byHands[0][1],
    fields: { Summary: "x" },
  });
  assert.match(summary, /fields\.Summary is not taken: summary is the input/u);
  const changed = lineOf("api::edit-issue", {
    body: { fields: { environment: "x" } },
    issueIdOrKey: "PROJ-1",
    names: issue,
  });
  assert.doesNotMatch(changed, /^This will be refused: /u, changed);
  for (const name of [
    ...otherwise("comment"),
    ...otherwise("customfield_10020"),
  ]) {
    for (const body of [
      { fields: { [name]: 5 } },
      { update: { [name]: [{ add: "x" }] } },
    ]) {
      const line = lineOf("api::edit-issue", {
        body,
        issueIdOrKey: "PROJ-1",
        names: issue,
      });
      assert.match(line, /^This will be refused: /u, `${name}: ${line}`);
    }
  }
});

test("a custom field's long name is cut where it can be seen, its id never", () => {
  const change = {
    body: { fields: { customfield_10023: "Red" } },
    issueIdOrKey: "PROJ-1",
    names: { ...issue, fields: ["Colour of the tiles ".repeat(12)] },
  };
  assert.match(
    lineOf("api::edit-issue", change),
    /"Colour of the tiles [^"]*…" \(id 10023\) "Red"/u
  );
  assert.match(
    lineOf("api::set-columns", {
      body: { columns: ["customfield_10023"] },
      id: 10_001,
      names: { dropped: [], fields: change.names.fields, filter: "Ours" },
    }),
    /"Colour of the tiles [^"]*…" \(customfield_10023\)/u
  );
});

test("whoever is given something has the end of their account id beside the name", () => {
  const id = "712020:0c9e1f3a-5b7d-4e21-9f00-3d5a7c1e9b42";
  const who = '"Ada Lovelace" (id …1e9b42)';
  const people = ["Ada Lovelace"];
  const role = { id: 10_002, projectIdOrKey: "WEB" };
  const inRole = { people, project: "Website", role: "Developers" };
  const given: readonly (readonly [string, Given, string])[] = [
    [
      "api::assign-issue",
      {
        body: { accountId: id },
        issueIdOrKey: "PROJ-1",
        names: { ...issue, people },
      },
      ` to ${who}`,
    ],
    [
      "api::edit-issue",
      {
        body: { fields: { reporter: { accountId: id } } },
        issueIdOrKey: "PROJ-1",
        names: { ...issue, people },
      },
      `reporter ${who}`,
    ],
    [
      "api::change-filter-owner",
      {
        body: { accountId: id },
        id: 10_001,
        names: { filter: "Ours", owner: "Ada Lovelace", people },
      },
      ` of "Ada Lovelace" to ${who}`,
    ],
    [
      "api::add-actor-users",
      { ...role, body: { user: [id] }, names: inRole },
      `Let ${who} into`,
    ],
    [
      "api::delete-actor",
      { ...role, names: inRole, user: id },
      `Take ${who} out of`,
    ],
    [
      "api::set-actors",
      {
        ...role,
        body: { categorisedActors: { "atlassian-user-role-actor": [id] } },
        names: { ...inRole, now: ["Ada Lovelace (id …aaaaaa)"] },
      },
      `out "Ada Lovelace (id …aaaaaa)", in from now on ${who}`,
    ],
    [
      "api::update-project",
      {
        body: { leadAccountId: id },
        names: { people, project: "Website" },
        projectIdOrKey: "WEB",
      },
      `led by ${who}`,
    ],
    [
      "api::update-dashboard",
      {
        body: {
          editPermissions: [],
          name: "Roof",
          sharePermissions: [{ type: "user", user: { accountId: id } }],
        },
        id: "10000",
        names: { dashboard: "Roof", editedBy: [], people, seenBy: [] },
      },
      `seen by ${who}`,
    ],
  ];
  for (const [key, call, says] of given) {
    const line = lineOf(key, call);
    assert.ok(line.includes(says), line);
  }
  const watching = { issueIdOrKey: "PROJ-1", names: { ...issue, people } };
  assert.ok(
    lineOf("api::add-watcher", { ...watching, body: id }).startsWith(
      `Make ${who} watch PROJ-1`
    )
  );
  assert.ok(
    lineOf("api::remove-watcher", { ...watching, accountId: id }).startsWith(
      `Stop ${who} watching PROJ-1`
    )
  );
  const line = byHand("issues::update", {
    assignee_id: id,
    key: "PROJ-1",
    names: { ...issue, people },
  });
  assert.ok(line.includes(`giving it to ${who}`), line);
});

test("what Jira does with the time left, and what a link is, are in the line when the call does not say", () => {
  const adjusts = /, moving its time left/u;
  const one = { id: "100", issueIdOrKey: "PROJ-1" };
  const work = { ...issue, work: "1h by Ada Lovelace" };
  const several = { body: { ids: [100] }, issueIdOrKey: "PROJ-1" };
  const calls: readonly (readonly [string, Given])[] = [
    [
      "api::add-worklog",
      { body: { timeSpent: "1h" }, issueIdOrKey: "PROJ-1", names: issue },
    ],
    [
      "api::update-worklog",
      {
        ...one,
        body: { timeSpent: "1h" },
        names: { ...work, seenBy: EVERYONE },
      },
    ],
    ["api::delete-worklog", { ...one, names: work }],
    [
      "api::bulk-delete-worklogs",
      { ...several, names: { ...issue, works: ["1h by Ada Lovelace"] } },
    ],
    [
      "api::bulk-move-worklogs",
      {
        body: { ids: [100], issueIdOrKey: "PROJ-2" },
        issueIdOrKey: "PROJ-1",
        names: { ...issue, target: "Door", works: ["1h by Ada Lovelace"] },
      },
    ],
  ];
  for (const [key, call] of calls) {
    assert.match(lineOf(key, call), adjusts, key);
    assert.doesNotMatch(
      lineOf(key, joined(call, { adjustEstimate: "leave" })),
      adjusts,
      key
    );
  }
  const log = { key: "PROJ-1", names: issue, time_spent: "1h" };
  assert.match(byHand("worklogs::add", log), adjusts);
  assert.doesNotMatch(
    byHand("worklogs::add", { ...log, adjust_estimate: "leave" }),
    adjusts
  );
  assert.match(
    lineOf("api::create-or-update-remote-issue-link", {
      body: { object: { title: "Roof", url: "https://example.com/roof" } },
      issueIdOrKey: "PROJ-1",
      names: issue,
    }),
    /, which "links to": titled "Roof"/u
  );
});

test("the input for a move says that a number is always an id", () => {
  assert.match(
    JSON.stringify(Schema.toJsonSchemaDocument(transitionIssue.input)),
    /A number is always an id, never a name/u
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
        leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
        name: "Website",
      },
      names: { people: ["Ada Lovelace"] },
    }),
    /\("WEB\), for you alone \("\)/u
  );
});

test("who may change a filter is read from Jira's search, by its id, and comes back", async () => {
  const contract = generated("api::update-filter");
  const input = {
    body: { editPermissions: [], name: "Ours" },
    id: 10_001,
    names: { editedBy: ["the group editors"], filter: "All of it" },
  };
  const FILTER = `${API}/filter/10001`;
  const SEARCH = `${API}/filter/search`;
  const editors = [{ group: { name: "editors" }, id: 1, type: "group" }];
  // Asked for by its id, Jira leaves the editors out.
  const mute = {
    [FILTER]: {
      id: "10001",
      jql: "project = WEB",
      name: "All of it",
      sharePermissions: [],
    },
  };
  const listing = (...values: readonly Schema.Json[]) => ({
    ...THERE,
    ...mute,
    [SEARCH]: { isLast: true, values },
  });
  const theirs = { editPermissions: editors, id: "10001" };
  const made = await make(
    [
      listing({ editPermissions: [], id: "10001000" }, theirs),
      listing(),
      listing({ id: "10001" }),
      listing({ editPermissions: editors, id: "100011" }),
      listing({ editPermissions: [], id: "10001" }),
    ].map((there) => ({ allowed: true, contract, input, there }))
  );
  const [right, ...others] = made;
  assert.ok(right?.result._tag === "Success", JSON.stringify(right));
  assert.deepEqual(right.result.success, {
    answer: {},
    before: {
      editPermissions: editors,
      jql: "project = WEB",
      name: "All of it",
      sharePermissions: [],
    },
  });
  assert.ok(
    right.queries.includes(`${SEARCH}?expand=editPermissions&id=10001`)
  );
  for (const { result, sent } of others) {
    assert.equal(result._tag, "Failure");
    assert.ok(
      sent.every((one) => one.startsWith("GET ")),
      sent.join(", ")
    );
  }
});
