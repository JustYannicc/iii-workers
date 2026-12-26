// The generated functions once their writes are marked: what runs, what asks and what it is held
// to, what always refuses, and that a write nobody marked stops everything. No engine and no
// Atlassian: the sender records what it is asked, and approval-gate stands in.
import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service-contract";
import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import {
  NeedsPersonApproval,
  refusing,
  requirePersonApproval,
} from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished, test } from "vitest";

import type { Operation, OperationTable, Refusal } from "../src/api.ts";
import { textAt, textsAt } from "../src/given.ts";
import type { Given } from "../src/given.ts";
import { handlersFile } from "../src/handlers.ts";
import { markedFunctions } from "../src/marked.ts";
import { asking } from "../src/marks.ts";
import type { Marks } from "../src/marks.ts";
import { NotWhatWasApproved, one, several } from "../src/names.ts";
import { NothingChanged } from "../src/nothing-changed.ts";
import { exact, richText, someone, words } from "../src/shows.ts";
import { tables } from "../src/tables.ts";
import { unshownFields } from "../src/testing.ts";
import { wholeList, quoted, whole } from "../src/words.ts";

class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  reason: Schema.String,
}) {}

/** What the tests change of Atlassian as it is now. */
interface Now {
  readonly issues: Map<string, string>;
  readonly people: ReadonlyMap<string, string>;
  preference: string | null;
  role: readonly string[] | undefined;
}
const now: Now = {
  issues: new Map([["PROJ-1", "Fix the roof"]]),
  people: new Map([
    ["u-1", "Ada Lovelace"],
    ["u-2", "Bentley Cook"],
  ]),
  preference: "true",
  role: ["Ada Lovelace", "Bentley Cook"],
};
const sent: { readonly method: string; readonly path: string }[] = [];
const looked: string[] = [];
const fresh = () => {
  sent.length = 0;
  looked.length = 0;
  gate.clear();
};

const siteOf = () =>
  Effect.succeed({
    root: "/ex/jira/cloud-1",
    send: (request: { readonly method: string; readonly path: string }) =>
      Effect.sync(() => {
        sent.push(request);
        return { ok: true };
      }),
    titleOf: (key: string) =>
      Effect.sync(() => {
        looked.push(key);
        return now.issues.get(key);
      }),
  });
type At = Effect.Success<ReturnType<typeof siteOf>>;

type Fails = NotOffered | UnexpectedAnswer;
const asks = asking<At, Fails, never>({
  people: (ids) =>
    Effect.succeed(
      ids.flatMap((id) => {
        const called = now.people.get(id);
        return called === undefined ? [] : [called];
      })
    ),
});
const issue = one({
  description: "The issue's title.",
  of: ["issueIdOrKey"],
  read: (given: Given, at: At) =>
    at.titleOf(textAt(given, "issueIdOrKey") ?? ""),
});

const marks: Marks<At, Fails, never> = {
  "agile::delete-build-by-key": {
    mark: "sends",
    refuses: "only a provider's app may",
    route: "A provider's credential.",
    why: "Takes builds off issues others read.",
  },
  "api::add-comment": {
    asks: asks({
      also: {
        "body.body": richText("saying"),
        "body.visibility.type": exact("only for the"),
        "body.visibility.value": exact("called"),
      },
      names: { issue },
      said: ["issueIdOrKey"],
      says: ({ most, name, text }) =>
        `Comment on ${text("issueIdOrKey")} ${quoted(name("issue"), most)}`,
    }),
    mark: "sends",
    why: "Its watchers are mailed.",
  },
  "api::create-project": {
    asks: asks({
      also: {
        "body.description": words("about"),
        "body.leadAccountId": someone("led by"),
      },
      people: ["body.leadAccountId"],
      said: ["body.key", "body.name"],
      says: ({ most, text }) =>
        `Make the project ${text("body.key")} ${quoted(text("body.name"), most)}`,
    }),
    mark: "sends",
    note: "A key that is taken fails.",
    why: "Others can see it.",
    without: { "body.permissionScheme": "it changes who may do what" },
  },
  "api::create-screen": {
    mark: "administers",
    refuses: "a screen is shared by every project that uses it",
    route: "A Jira admin, in Jira's settings.",
    why: "Shared by many projects.",
  },
  "api::delete-filter": {
    asks: asks({
      said: ["id"],
      says: ({ text }) => `Delete for good the filter ${text("id")}`,
    }),
    mark: "deletes_for_good",
    why: "Jira has no bin for a filter.",
  },
  "api::remove-preference": {
    before: () => Effect.succeed(now.preference),
    keeps: "The answer has the old value, and api::set-preference takes it.",
    mark: "nobody_else",
    takes: ["key"],
    why: "The person's own setting.",
  },
  "api::set-actors": {
    asks: asks({
      names: {
        leaving: several({
          description: "Who is in it now.",
          of: [],
          read: () => Effect.succeed(now.role),
        }),
      },
      people: ["body.categorisedActors.u"],
      said: ["body.categorisedActors.u", "id", "projectIdOrKey"],
      says: ({ given, names, person, text }) =>
        `In ${text("projectIdOrKey")}, role ${text("id")}, out: ${wholeList(names("leaving"))}, in: ${wholeList(textsAt(given, "body", "categorisedActors", "u").map(person))}`,
    }),
    mark: "sends",
    why: "Gives and takes access.",
  },
  "api::set-preference": {
    before: () => Effect.succeed(now.preference),
    mark: "nobody_else",
    refusedFor: (given) =>
      textAt(given, "key") === "user.default.share.private"
        ? "this key decides whether new filters are private"
        : undefined,
    takes: ["body", "key"],
    why: "The person's own setting.",
  },
  "api::set-user-columns": {
    mark: "nobody_else",
    takes: ["form.columns"],
    why: "The person's own list.",
    without: { accountId: "it names somebody else" },
  },
};

/** One full call of each function that asks. */
const examples = {
  "api::add-comment": {
    call: {
      body: {
        body: {
          content: [
            {
              content: [
                { text: "See ", type: "text" },
                { attrs: { id: "u-2" }, type: "mention" },
                {
                  marks: [
                    { attrs: { href: "https://example.com/a" }, type: "link" },
                  ],
                  text: " here",
                  type: "text",
                },
              ],
              type: "paragraph",
            },
          ],
          type: "doc",
          version: 1,
        },
        visibility: { type: "role", value: "Developers" },
      },
      issueIdOrKey: "PROJ-1",
      names: { issue: "Fix the roof", people: ["Bentley Cook"] },
    },
    others: { "body.visibility.type": "group" },
  },
  "api::create-project": {
    call: {
      body: {
        description: "What it is for",
        key: "NEW",
        leadAccountId: "u-1",
        name: "New",
      },
      names: { people: ["Ada Lovelace"] },
    },
  },
  "api::delete-filter": { call: { id: 10_000 } },
  "api::set-actors": {
    call: {
      body: { categorisedActors: { u: ["u-1"] } },
      id: 10_002,
      names: { leaving: ["Bentley Cook"], people: ["Ada Lovelace"] },
      projectIdOrKey: "PROJ",
    },
  },
};

const only = (table: OperationTable, names: readonly string[]) => ({
  ...table,
  operations: table.operations.filter(({ name }) => names.includes(name)),
});
const small = [
  only(tables.jira, [
    "get-issue",
    ...Object.keys(marks).map((key) => key.split("::")[1] ?? ""),
  ]),
  only(tables.jiraSoftware, ["delete-build-by-key"]),
];

const build = (
  with_: Marks<At, Fails, never> = marks,
  scopes: readonly string[] = [
    "read:jira-work",
    "write:jira-work",
    "manage:jira-configuration",
    "manage:jira-project",
  ]
) =>
  markedFunctions({
    at: siteOf,
    failure: Schema.Union([NotOffered, UnexpectedAnswer]),
    marks: with_,
    refuse: (_operation: Operation, { reason }: Refusal) =>
      new NotOffered({ reason }),
    scopes,
    tables: small,
  });
const functions = build();

const named = (id: string) => {
  const found = functions.contracts.find((contract) => contract.id === id);
  assert.ok(found, id);
  return found;
};
const describes = (id: string) => {
  const found = functions.lines.find((line) => line.id === `${id}::describe`);
  assert.ok(found, id);
  return found;
};

const gate = new GateStandIn();
const comment = named("jira::api::add-comment");
const project = named("jira::api::create-project");
const actors = named("jira::api::set-actors");
const screen = named("jira::api::create-screen");
const builds = named("jira::agile::delete-build-by-key");

const deletion = named("jira::api::delete-filter");

const asked = [comment, project, actors, deletion].map((contract) =>
  implement(contract, () =>
    requirePersonApproval(contract).pipe(Effect.flatMap(functions.act))
  )
);
const refused = [screen, builds].map((contract) =>
  implement(contract, refusing(contract, functions.refusalOf(contract)))
);

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        serve(...functions.served, ...asked, ...refused, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
const fromSession = { metadata: { __harness_session: "s_1" } };

/** A call as the harness makes it once the person allowed it. */
const approved = async (contract: typeof comment, input: Given) => {
  gate.allow(contract, input, "s_1");
  return await run(call(contract, input, fromSession));
};

const lineOf = async (id: string, input: Given) => {
  const result = await run(call(describes(id), { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return Schema.decodeUnknownSync(Schema.Struct({ summary: Schema.String }))(
    result.success
  ).summary;
};

/** What the describe function says of a call that is refused whatever the person says. */
const refusedOf = async (id: string, input: Given) => {
  const result = await run(call(describes(id), { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return Schema.decodeUnknownSync(
    Schema.Struct({ refused: Schema.optionalKey(Schema.String) })
  )(result.success).refused;
};

const COMMENT = {
  body: {
    body: {
      content: [
        { content: [{ text: "Done", type: "text" }], type: "paragraph" },
      ],
      type: "doc",
      version: 1,
    },
  },
  issueIdOrKey: "PROJ-1",
  names: { issue: "Fix the roof" },
};

test("a write without an entry, an entry for none, and one that could never run stop everything", () => {
  const { "api::add-comment": _left, ...without } = marks;
  assert.throws(
    () => build(without),
    /api::add-comment \(POST .* has no entry/u
  );
  assert.throws(
    () =>
      build({
        ...marks,
        "api::no-such-thing": { mark: "nobody_else", takes: [], why: "" },
      }),
    /api::no-such-thing is no write/u
  );
  assert.throws(
    () =>
      build({
        ...marks,
        "agile::delete-build-by-key": {
          mark: "nobody_else",
          takes: ["buildNumber", "pipelineId"],
          why: "",
        },
      }),
    /agile::delete-build-by-key is never sent.*delete:build-info:jira/u
  );
  assert.throws(
    () =>
      build({
        ...marks,
        "api::set-user-columns": {
          mark: "nobody_else",
          takes: ["form.colums"],
          why: "",
          without: { acountId: "misspelt" },
        },
      }),
    /has no field form\.colums[^]*cannot leave out acountId/u
  );
  assert.throws(
    () =>
      build({
        ...marks,
        "api::set-preference": { mark: "nobody_else", takes: ["key"], why: "" },
      }),
    /api::set-preference needs body, which it does not take/u
  );
  // A read needs none, and is never given one.
  assert.throws(
    () =>
      build({
        ...marks,
        "api::get-issue": { mark: "nobody_else", takes: [], why: "" },
      }),
    /api::get-issue is no write/u
  );
});

test("each contract says what its entry says", () => {
  assert.equal(named("jira::api::get-issue").readOnly, true);
  assert.equal(comment.onBehalf, "sends");
  assert.equal(comment.approvalDescribe, "jira::api::add-comment::describe");
  assert.equal(screen.onBehalf, "administers");
  assert.match(screen.description, /Always refuses: a screen is shared/u);
  assert.equal(screen.approvalDescribe, "jira::refused::describe");
  assert.equal(named("jira::api::set-preference").onBehalf, "nobody_else");
  assert.match(
    project.description,
    /exactly this call\. A key that is taken fails\. Does not take body\.permissionScheme: /u
  );
  for (const contract of functions.contracts) {
    assert.equal(
      contract.readOnly === true,
      contract.onBehalf === undefined,
      contract.id
    );
  }
});

test("a deletion for good asks as a send does, and what is only put back says why nothing is lost", async () => {
  assert.equal(deletion.onBehalf, "deletes_for_good");
  assert.equal(deletion.approvalDescribe, "jira::api::delete-filter::describe");
  const back = named("jira::api::remove-preference");
  assert.equal(back.onBehalf, "nobody_else");
  assert.equal(
    back.keeps,
    "The answer has the old value, and api::set-preference takes it."
  );
  assert.equal(named("jira::api::set-preference").keeps, undefined);
  assert.throws(
    () =>
      build({
        ...marks,
        "api::remove-preference": {
          keeps: " ",
          mark: "nobody_else",
          takes: ["key"],
          why: "",
        },
      }),
    /remove-preference: keeps needs why nothing is lost for good/u
  );
  // Of one that always refuses too, since check:worker asks for it by the name.
  const later = build({
    ...marks,
    "api::remove-preference": {
      keeps: "It can be set again.",
      mark: "nobody_else",
      refuses: "nobody built it",
      route: "Later.",
      why: "",
    },
  });
  assert.equal(
    later.contracts.find(({ id }) => id === back.id)?.keeps,
    "It can be set again."
  );

  fresh();
  const input = { id: 10_000 };
  assert.equal(
    await lineOf(deletion.id, input),
    "Delete for good the filter 10000. As default account"
  );
  const unasked = await run(call(deletion, input, fromSession));
  assert.ok(
    unasked._tag === "Failure" && unasked.failure instanceof NeedsPersonApproval
  );
  assert.deepEqual(sent, []);
  const result = await approved(deletion, input);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.map(({ method, path }) => [method, path]),
    [["DELETE", "/ex/jira/cloud-1/rest/api/3/filter/{id}"]]
  );
  const text = await handlersFile(small, marks);
  assert.match(
    text,
    /requirePersonApproval\(\s*contracts\.apiDeleteFilter\s*\)/u
  );
  assert.doesNotMatch(text, /apiRemovePreference/u);
});

test("an approved call is sent as approved, once its names are what Atlassian says now", async () => {
  fresh();
  const result = await approved(comment, COMMENT);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(looked, ["PROJ-1"]);
  assert.deepEqual(sent, [
    {
      body: COMMENT.body,
      method: "POST",
      params: { issueIdOrKey: "PROJ-1" },
      path: "/ex/jira/cloud-1/rest/api/3/issue/{issueIdOrKey}/comment",
    },
  ]);
});

test("without the person's approval nothing is read and nothing is sent", async () => {
  fresh();
  const result = await run(call(comment, COMMENT, fromSession));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NeedsPersonApproval);
  assert.deepEqual([looked, sent], [[], []]);
});

for (const [why, key, reason] of [
  ["is called otherwise now", "PROJ-1", "reads_otherwise"],
  ["cannot be read", "PROJ-9", "unreadable"],
] as const) {
  test(`a thing that ${why} is refused unsent, the failure saying neither name`, async () => {
    fresh();
    const result = await approved(comment, {
      ...COMMENT,
      issueIdOrKey: key,
      names: { issue: "Fix the cellar" },
    });
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof NotWhatWasApproved);
    assert.deepEqual(
      { reason: result.failure.reason, what: result.failure.what },
      { reason, what: "names.issue" }
    );
    assert.doesNotMatch(
      `${JSON.stringify(result.failure)} ${result.failure.message}`,
      /roof|cellar/u
    );
    assert.deepEqual(sent, []);
  });
}

test("a call that lacks a name is refused, and its line says so", async () => {
  fresh();
  const { names: _names, ...nameless } = COMMENT;
  const result = await run(call(comment, nameless, fromSession));
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /names\.issue needs one name/u);
  assert.deepEqual(gate.asked, []);
  assert.equal(
    await lineOf("jira::api::add-comment", nameless),
    "This will be refused: names.issue needs one name"
  );
  assert.equal(
    await lineOf("jira::api::add-comment", { issueIdOrKey: 7 }),
    "This will be refused: it does not fit what the function takes"
  );
  // The same, for a gate to tell the agent.
  assert.equal(
    await refusedOf("jira::api::add-comment", nameless),
    "names.issue needs one name"
  );
  assert.equal(
    await refusedOf("jira::api::add-comment", { issueIdOrKey: 7 }),
    "it does not fit what the function takes"
  );
  assert.equal(await refusedOf("jira::api::add-comment", COMMENT), undefined);
});

const led = (end: string) =>
  `Make the project WEB "Website": led by "Ada Lovelace" (id ${end}). As default account`;

test("two people of one name are told apart where one of them is given something", async () => {
  const lines = await Promise.all(
    ["5b10ac8d82e05b22cc7d4ef5", "5b10ac8d82e05b22ccaa0b17", "u-1"].map(
      async (id) =>
        await lineOf("jira::api::create-project", {
          body: { key: "WEB", leadAccountId: id, name: "Website" },
          names: { people: ["Ada Lovelace"] },
        })
    )
  );
  assert.deepEqual(lines, [led("…7d4ef5"), led("…aa0b17"), led("u-1")]);
});

test("everyone in a list only Atlassian knows is held to it, in any order", async () => {
  fresh();
  const input = {
    ...examples["api::set-actors"].call,
    names: {
      leaving: ["Bentley Cook", "Ada Lovelace"],
      people: ["Ada Lovelace"],
    },
  };
  assert.equal(
    await lineOf("jira::api::set-actors", input),
    'In PROJ, role 10002, out: "Bentley Cook", "Ada Lovelace", in: "Ada Lovelace". As default account'
  );
  const result = await approved(actors, input);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  // One is missing from who is in it now.
  const missing = await approved(actors, examples["api::set-actors"].call);
  assert.ok(missing._tag === "Failure");
  assert.ok(missing.failure instanceof NotWhatWasApproved);
  assert.equal(sent.length, 1);
});

test("a list Atlassian does not answer is not read as an empty one", async () => {
  fresh();
  const before = now.role;
  onTestFinished(() => {
    now.role = before;
  });
  now.role = undefined;
  const result = await approved(actors, {
    ...examples["api::set-actors"].call,
    names: { leaving: [], people: ["Ada Lovelace"] },
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.equal(result.failure.reason, "unreadable");
  assert.deepEqual(sent, []);
});

test("people who do not fit the line are never cut off: the call is refused, and says so", async () => {
  fresh();
  const many = Array.from({ length: 12 }, (_, at) => `Maximiliane ${at}`);
  const input = {
    ...examples["api::set-actors"].call,
    body: { categorisedActors: { u: many.map((_, at) => `m-${at}`) } },
    names: { leaving: ["Bentley Cook"], people: many },
  };
  assert.match(
    await lineOf("jira::api::set-actors", input),
    /^This will be refused: the person could not read all of it/u
  );
  const result = await run(call(actors, input, fromSession));
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /could not read all of it/u);
  assert.deepEqual([gate.asked, sent], [[], []]);
});

test("every field a function takes shows in its line, and nothing else gets through", () => {
  assert.deepEqual(unshownFields(functions, examples), []);
});

test("a field that would not show is found, however deep", () => {
  const { "api::add-comment": comments } = marks;
  assert.ok(comments && "asks" in comments);
  const silent = build({
    ...marks,
    "api::add-comment": {
      ...comments,
      asks: asks({
        names: { issue },
        said: [
          "body.body",
          "body.visibility.type",
          "body.visibility.value",
          "issueIdOrKey",
        ],
        says: ({ name, text }) =>
          `Comment on ${text("issueIdOrKey")} ${whole(name("issue"))} for ${text("body.visibility.type")}`,
      }),
    },
  });
  const found = unshownFields(silent, examples);
  assert.ok(
    found.includes("api::add-comment: body.visibility.value does not show"),
    found.join("\n")
  );
  assert.ok(
    found.some((each) => each.includes("body.body.content.0.content.0.text")),
    found.join("\n")
  );
  const { "api::create-project": _left, ...fewer } = examples;
  assert.deepEqual(unshownFields(functions, fewer), [
    "api::create-project has no example",
  ]);
});

test("a mention shows the person's name at Atlassian, a link where it leads, whatever the text says", async () => {
  assert.equal(
    await lineOf("jira::api::add-comment", examples["api::add-comment"].call),
    'Comment on PROJ-1 "Fix the roof": saying "See @Bentley Cook here (https://example.com/a)", only for the "role", called "Developers". It names "Bentley Cook". As default account'
  );
  // A picture, an app's block, a name other than the person's, an attribute nobody would see, a
  // text inside what shows by itself, an emoji without its name, and days that are none.
  const hidden = [{ text: "HIDDEN", type: "text" }];
  for (const node of [
    { content: hidden, type: "hardBreak" },
    { content: hidden, type: "rule" },
    { attrs: { text: "Done" }, content: hidden, type: "status" },
    {
      attrs: { url: "https://example.com/a" },
      content: hidden,
      type: "inlineCard",
    },
    { attrs: { shortName: ":tada:" }, content: hidden, type: "emoji" },
    { attrs: { text: "Any words" }, type: "emoji" },
    { attrs: { text: { hidden: "words" } }, type: "status" },
    // What stands where nobody looks: words as how it looks, an object as a text, a link to nowhere.
    { attrs: { shortName: ":x:", text: { h: "HIDDEN" } }, type: "emoji" },
    { attrs: { id: "u-2", text: { h: "HIDDEN" } }, type: "mention" },
    { attrs: { accessLevel: { h: "HIDDEN" }, id: "u-2" }, type: "mention" },
    { attrs: { accessLevel: "every word", id: "u-2" }, type: "mention" },
    { attrs: { language: "HIDDEN words" }, type: "codeBlock" },
    { attrs: { language: ["HIDDEN"] }, type: "codeBlock" },
    { attrs: { localId: { h: "HIDDEN" } }, type: "paragraph" },
    { attrs: { colwidth: ["HIDDEN"] }, type: "tableCell" },
    ...[undefined, {}, { href: ["HIDDEN"] }].map((attrs) => ({
      content: [
        {
          marks: [{ ...(attrs !== undefined && { attrs }), type: "link" }],
          text: "Here",
          type: "text",
        },
      ],
      type: "paragraph",
    })),
    // Nobody looks up who a number is.
    { attrs: { id: 5 }, type: "mention" },
    { attrs: { timestamp: "1767225600000" }, content: hidden, type: "date" },
    ...["9e99", "9".repeat(20), "8640000000000000", "", "soon"].map(
      (timestamp) => ({ attrs: { timestamp }, type: "date" })
    ),
    { attrs: { id: "m-1" }, type: "mediaSingle" },
    { attrs: { extensionKey: "x" }, type: "extension" },
    { attrs: { id: "u-2", text: "@Ada" }, type: "mention" },
    { attrs: { note: "unseen" }, type: "paragraph" },
  ]) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
      await lineOf("jira::api::add-comment", {
        ...COMMENT,
        body: { body: { content: [node], type: "doc", version: 1 } },
        names: {
          issue: "Fix the roof",
          ...(node.type === "mention" &&
            "attrs" in node &&
            "id" in node.attrs &&
            node.attrs.id === "u-2" && { people: ["Bentley Cook"] }),
        },
      }),
      "This will be refused: body.body holds something no line can show the person"
    );
  }
});

const lineSaying = async (...content: readonly Schema.JsonObject[]) =>
  await lineOf("jira::api::add-comment", {
    ...COMMENT,
    body: {
      body: {
        content: [{ content, type: "paragraph" }],
        type: "doc",
        version: 1,
      },
    },
  });

test("struck out words show as that, a link says what it says when pointed at, a line break is one", async () => {
  assert.match(
    await lineSaying(
      { text: "Do ", type: "text" },
      { marks: [{ type: "strike" }], text: "not", type: "text" },
      { text: " delete", type: "text" },
      { attrs: { text: "\n" }, type: "hardBreak" },
      {
        marks: [
          {
            attrs: { href: "https://example.com/a", title: "Plan 7" },
            type: "link",
          },
        ],
        text: "it",
        type: "text",
      }
    ),
    /saying "Do ~~not~~ delete\\nit \(https:\/\/example\.com\/a \\"Plan 7\\"\)"/u
  );
  assert.match(
    await lineSaying({
      attrs: { text: "Done" },
      marks: [{ type: "strike" }],
      type: "status",
    }),
    /saying "~~\[Done\]~~"/u
  );
  // A mention is written anew by the person's name, and stays struck out.
  assert.match(
    await lineOf("jira::api::add-comment", {
      ...COMMENT,
      body: {
        body: {
          content: [
            {
              attrs: { id: "u-2" },
              marks: [{ type: "strike" }],
              type: "mention",
            },
          ],
          type: "doc",
          version: 1,
        },
      },
      names: { issue: "Fix the roof", people: ["Bentley Cook"] },
    }),
    /saying "~~@Bentley Cook~~"/u
  );
  assert.match(
    await lineSaying({ attrs: { text: "Any words" }, type: "hardBreak" }),
    /^This will be refused: body\.body holds something no line can show/u
  );
});

test("somebody named in a text too long to show is still named, whole", async () => {
  const long = `${"Road trip ".repeat(40)}[~accountid:u-2]`;
  const line = await lineOf("jira::api::add-comment", {
    ...COMMENT,
    body: { body: long },
    names: { issue: "Fix the roof", people: ["Bentley Cook"] },
  });
  assert.match(line, /\(416 characters\)\. It names "Bentley Cook"\./u);
  assert.ok(line.length <= 256, line);
});

test("whoever a text mentions is named, though another text reads like their name", async () => {
  fresh();
  const line = await lineOf("jira::api::create-project", {
    body: {
      description: `${"Road trip ".repeat(40)}[~accountid:u-2]`,
      key: "NEW",
      leadAccountId: "u-1",
      name: "Bentley Cook",
    },
    names: { people: ["Ada Lovelace", "Bentley Cook"] },
  });
  assert.match(line, /"Bentley Cook".*\. It names "Bentley Cook"\. As/u);
  assert.doesNotMatch(line, /It names.*Ada/u);
});

test("two people of the same name both show", async () => {
  assert.match(
    await lineOf("jira::api::create-project", {
      body: {
        description: "For [~accountid:u-2]",
        key: "NEW",
        leadAccountId: "u-1",
        name: "New",
      },
      names: { people: ["Ada Lovelace", "Ada Lovelace"] },
    }),
    /"Ada Lovelace".*\. It names "Ada Lovelace"\. As/u
  );
});

const withEmoji = async (attrs: Schema.JsonObject) =>
  await lineOf("jira::api::add-comment", {
    ...COMMENT,
    body: {
      body: {
        content: [{ content: [{ attrs, type: "emoji" }], type: "paragraph" }],
        type: "doc",
        version: 1,
      },
    },
  });

test("how a text looks goes unsaid when it is only that", async () => {
  const line = await lineOf("jira::api::add-comment", {
    ...COMMENT,
    body: {
      body: {
        content: [
          {
            attrs: { language: "c++", localId: "4f-2" },
            content: [{ text: "a = 1", type: "text" }],
            type: "codeBlock",
          },
        ],
        type: "doc",
        version: 1,
      },
    },
  });
  assert.match(line, /saying "a = 1"/u);
});

test("an emoji shows by its name, and with whatever else the call says of it", async () => {
  for (const [attrs, said] of [
    [{ id: "1f44d", shortName: ":thumbsup:", text: "👍" }, ":thumbsup: 👍"],
    [{ shortName: ":thumbsdown:", text: "👍" }, ":thumbsdown: 👍"],
    [{ shortName: ":x:", text: "I agree" }, ":x: I agree"],
    [{ id: "1f44e", shortName: ":thumbsup:" }, ":thumbsup: 1f44e"],
    [{ shortName: ":tada:", text: ":tada:" }, ":tada:"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const line = await withEmoji(attrs);
    assert.ok(line.includes(`saying "${said}"`), line);
  }
});

test("a long title is shortened where it can be seen, and whose account it is stays whole", async () => {
  const account = "a".repeat(32);
  for (const title of [
    "Road trip ".repeat(40),
    "\u202E".repeat(300),
    '"'.repeat(300),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const line = await lineOf("jira::api::add-comment", {
      ...COMMENT,
      account,
      names: { issue: title },
      site: "example",
    });
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
    assert.ok(line.endsWith(`As account ${whole(account)} on "example"`), line);
    assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
  }
});

test("a field that is not taken refuses the call by its name, rather than running without it", async () => {
  fresh();
  const columns = named("jira::api::set-user-columns");
  assert.match(
    columns.description,
    /Does not take accountId: it names somebody else\./u
  );
  const other = await run(call(columns, { accountId: "u-2" }));
  assert.equal(other._tag, "Failure");
  assert.match(
    JSON.stringify(other),
    /accountId.* is not taken here: it names somebody else/u
  );
  const deeper = await run(call(columns, { form: { colums: ["summary"] } }));
  assert.equal(deeper._tag, "Failure");
  assert.match(JSON.stringify(deeper), /form\.colums.* is not taken here/u);
  const own = await run(call(columns, { form: { columns: ["summary"] } }));
  assert.equal(own._tag, "Success", JSON.stringify(own));
  assert.equal(sent.length, 1);
  const { body, names } = examples["api::create-project"].call;
  for (const [with_, why] of [
    [
      { body: { ...body, permissionScheme: 1 }, names },
      '"body.permissionScheme" is not taken here: it changes who may do what',
    ],
    [{ body, names, dryRun: true }, '"dryRun" is not taken here'],
    // A name that could be somebody's words is not repeated.
    [{ body, names, "Ada said": "q" }, '"\u2026" is not taken here'],
    [
      { body, names: { ...names, lead: "Ada" } },
      '"names.lead" is not taken here',
    ],
  ] as const) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
      await lineOf("jira::api::create-project", with_),
      `This will be refused: ${why}`
    );
  }
});

test("what runs hands back what it replaced, and refuses what its entry says", async () => {
  fresh();
  onTestFinished(() => {
    now.preference = "true";
  });
  const preference = named("jira::api::set-preference");
  const set = await run(
    call(preference, { body: "false", key: "own.setting" })
  );
  assert.ok(set._tag === "Success", JSON.stringify(set));
  assert.deepEqual(set.success, { answer: null, before: "true" });
  now.preference = null;
  const first = await run(
    call(preference, { body: "false", key: "own.setting" })
  );
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.deepEqual(first.success, { answer: null, before: null });
  const share = await run(
    call(preference, { body: "false", key: "user.default.share.private" })
  );
  assert.equal(share._tag, "Failure");
  assert.match(
    JSON.stringify(share),
    /decides whether new filters are private/u
  );
  assert.equal(sent.length, 2);
});

test("an approved change hands back what it replaced, never in a failure", async () => {
  fresh();
  const { "api::add-comment": comments } = marks;
  assert.ok(comments && "asks" in comments);
  const replacing = build({
    ...marks,
    "api::add-comment": {
      ...comments,
      before: () => Effect.succeed({ text: "The old words" }),
    },
  });
  const contract = replacing.contracts.find(({ id }) => id === comment.id);
  assert.ok(contract);
  const change = async (input: Given) => {
    gate.allow(contract, input, "s_1");
    return await Effect.runPromise(
      Effect.result(call(contract, input, fromSession)).pipe(
        Effect.provide(
          serve(
            implement(contract, () =>
              requirePersonApproval(contract).pipe(
                Effect.flatMap(replacing.act)
              )
            ),
            gate.consume
          ).pipe(
            Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
          )
        )
      )
    );
  };
  const done = await change(COMMENT);
  assert.ok(done._tag === "Success", JSON.stringify(done));
  assert.deepEqual(done.success, {
    answer: { ok: true },
    before: { text: "The old words" },
  });
  const other = await change({ ...COMMENT, names: { issue: "Another" } });
  assert.equal(other._tag, "Failure");
  assert.doesNotMatch(JSON.stringify(other), /old words|roof|Another/u);
});

/** What a restricted comment would lose, put back; undefined when there is nothing to tell it by. */
const filled = (given: Given, there: Schema.Json) =>
  there === null
    ? undefined
    : Object.fromEntries([
        ...Object.entries(given),
        ["body", { ...COMMENT.body, visibility: there }],
      ]);

const { "api::add-comment": comments } = marks;
/** The approved comment, sent by a function that puts back what `before` reads. */
const keeping = async (
  before: () => Schema.Json,
  unread?: UnexpectedAnswer,
  fills = filled
) => {
  assert.ok(comments && "asks" in comments);
  const kept = build({
    ...marks,
    "api::add-comment": {
      ...comments,
      before: () =>
        Effect.sync(before).pipe(
          Effect.andThen((there) =>
            unread === undefined ? Effect.succeed(there) : Effect.fail(unread)
          )
        ),
      filled: fills,
    },
  });
  const contract =
    kept.contracts.find(({ id }) => id === comment.id) ??
    assert.fail(comment.id);
  gate.allow(contract, COMMENT, "s_1");
  return await Effect.runPromise(
    Effect.result(call(contract, COMMENT, fromSession)).pipe(
      Effect.provide(
        serve(
          implement(contract, () =>
            requirePersonApproval(contract).pipe(Effect.flatMap(kept.act))
          ),
          gate.consume
        ).pipe(Layer.provideMerge(testLayer({ caller: { worker: "harness" } })))
      )
    )
  );
};
const DEVELOPERS = { type: "role", value: "Developers" };

test("what a change would empty goes back as it is, and nothing is sent when that cannot be read", async () => {
  assert.ok(comments && "asks" in comments);
  assert.throws(
    () => build({ ...marks, "api::add-comment": { ...comments, filled } }),
    /add-comment cannot fill in what is there without before/u
  );
  fresh();
  const kept = await keeping(() => DEVELOPERS);
  assert.equal(kept._tag, "Success", JSON.stringify(kept));
  assert.deepEqual(
    sent.map((each) => ("body" in each ? each.body : undefined)),
    [{ ...COMMENT.body, visibility: DEVELOPERS }]
  );

  fresh();
  const unread = await keeping(() => null);
  assert.ok(
    unread._tag === "Failure" && unread.failure instanceof NotWhatWasApproved
  );
  assert.equal(unread.failure.reason, "rest_unreadable");
  assert.match(
    unread.failure.message,
    /^Nothing was changed: the rest of what is there cannot be sent back/u
  );
  assert.deepEqual(sent, []);
});

test("what goes back is read before the names are held, so it is no newer than what was approved", async () => {
  fresh();
  onTestFinished(() => {
    now.issues.set("PROJ-1", "Fix the roof");
  });
  const result = await keeping(() => {
    // Changed by somebody as soon as it was read.
    now.issues.set("PROJ-1", "Another title");
    return DEVELOPERS;
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.what, "names.issue");
  assert.deepEqual(sent, []);
});

test("what is there is read again after the names, and one change there and back stops the call", async () => {
  fresh();
  let read = 0;
  const result = await keeping(() => {
    read += 1;
    // Open to everyone for the first look alone.
    return read === 1 ? { type: "role", value: "Everyone" } : DEVELOPERS;
  });
  assert.equal(read, 2);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(
    [result.failure.reason, result.failure.what],
    ["reads_otherwise", "before"]
  );
  assert.match(
    result.failure.message,
    /^Nothing was changed: what is there was/u
  );
  assert.deepEqual(sent, []);
});

test("what moves beside what goes back does not stop the call", async () => {
  fresh();
  let count = 0;
  const result = await keeping(
    () => {
      count += 1;
      return { ...DEVELOPERS, count };
    },
    undefined,
    (given, there) =>
      filled(given, { type: "role", value: textAt(there, "value") ?? "" })
  );
  assert.equal(count, 2);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.map((each) => ("body" in each ? each.body : undefined)),
    [{ ...COMMENT.body, visibility: DEVELOPERS }]
  );
});

test("a look that cannot be read says that nothing was changed, and a name that differs comes first", async () => {
  const unread = new UnexpectedAnswer({ reason: "no JSON", service: "Jira" });
  const said = async (before: () => Schema.Json) => {
    const result = await keeping(before, unread);
    assert.deepEqual(sent, []);
    return result._tag === "Failure" &&
      result.failure instanceof NotWhatWasApproved
      ? result.failure.message
      : assert.fail(JSON.stringify(result));
  };
  fresh();
  assert.equal(
    await said(() => null),
    "Nothing was changed: Atlassian did not say what is there now, which the change replaces."
  );
  onTestFinished(() => {
    now.issues.set("PROJ-1", "Fix the roof");
  });
  fresh();
  assert.match(
    await said(() => {
      now.issues.set("PROJ-1", "Another title");
      return null;
    }),
    /names\.issue is not what it is called now/u
  );
});

test("what runs says too that nothing was changed when it cannot read what it replaces", async () => {
  fresh();
  const { "api::remove-preference": runs } = marks;
  assert.ok(runs && !("asks" in runs) && !("refuses" in runs));
  const { contracts, served } = build({
    ...marks,
    "api::remove-preference": {
      ...runs,
      before: () =>
        Effect.fail(
          new UnexpectedAnswer({ reason: "no JSON", service: "Jira" })
        ),
    },
  });
  const contract =
    contracts.find(({ id }) => id === "jira::api::remove-preference") ??
    assert.fail();
  const result = await Effect.runPromise(
    Effect.result(call(contract, { key: "own.setting" })).pipe(
      Effect.provide(serve(...served).pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NothingChanged);
  assert.match(result.failure.message, /^Nothing was changed: /u);
  assert.deepEqual(sent, []);
});

test("what always refuses answers why, asks nobody and sends nothing", async () => {
  fresh();
  const administers = await run(
    call(screen, { body: { name: "S" } }, fromSession)
  );
  assert.ok(administers._tag === "Failure");
  assert.ok(administers.failure instanceof NotOffered);
  assert.match(administers.failure.reason, /shared by every project/u);
  // One Atlassian would not take anyway says which right it lacks.
  const provider = await run(
    call(builds, { buildNumber: 1, pipelineId: "p" }, fromSession)
  );
  assert.ok(provider._tag === "Failure");
  assert.ok(provider.failure instanceof NotOffered);
  assert.match(provider.failure.reason, /delete:build-info:jira/u);
  assert.deepEqual([gate.asked, looked, sent], [[], [], []]);
  assert.throws(() => functions.refusalOf(comment), /does not always refuse/u);
});

test("act takes only a proof this process was given, of a function that asks", async () => {
  fresh();
  const forged = {
    arguments: COMMENT,
    contract: { id: comment.id, onBehalf: comment.onBehalf },
    decidedAt: 1,
  };
  // @ts-expect-error -- a forged proof does not type-check either
  const forging = implement(comment, () => functions.act(forged));
  const result = await Effect.runPromise(
    Effect.result(call(comment, COMMENT)).pipe(
      Effect.provide(serve(forging).pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});
