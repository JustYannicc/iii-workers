// A click on the page of an issue: what needed an approval is carried out by the page's own call, by the
// same code, and by nobody else's call. Jira is the fake one the issue was read from.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, CallFailed, eventText } from "iii-effect";
import type { CallOptions } from "iii-effect";
import { ChangeRefused } from "item-pages/click";
import type { Action } from "item-pages/format";
import { test } from "vitest";

import { ChangedSince, changeItem, CommentNotAdded } from "../src/contracts.ts";
import { DOES } from "../src/contracts/items-click.ts";
import { settings } from "../src/settings.ts";
import { FINISH, TITLE } from "./items-issue.ts";
import type { IssueOptions, Transition } from "./items-issue.ts";
import { byId, inputOf, press } from "./items-press.ts";

const PAGE = "browser:tab-1";
const textIn = Schema.decodeUnknownSync(Schema.String);
const SECRET = "violet-heron-41";
const DESK = {
  project: { id: "10000", key: "PROJ", projectTypeKey: "service_desk" },
};

const clicking = async (
  options: IssueOptions = {},
  pick: (action: Action) => boolean = () => true,
  inTalk = false
) => await press({ caller: PAGE, clicks: "all", ...options }, pick, inTalk);
type Clicking = Awaited<ReturnType<typeof clicking>>;

const wrote = ({ sent }: Clicking) =>
  sent.filter(
    ({ method, path }) =>
      method !== "GET" && path.startsWith("/ex/") && !path.endsWith("/jql")
  );

/** The page's own input: what was chosen and typed, and over it what the action fixed. */
const sentFor = (action: Action, choice = action.choices?.[1]) => {
  const { names: _names, ...typed } = inputOf({ ...action, input: {} }, choice);
  return {
    ...typed,
    ...(choice?.input?.names !== undefined && { names: choice.input.names }),
    ...action.input,
  };
};

const CALL = {
  do: "comment",
  fixed: {
    key: "PROJ-1",
    names: { issue: TITLE, seenBy: "everyone who sees the issue" },
    site: "example.atlassian.net",
  },
  text: SECRET,
} as const satisfies typeof changeItem.input.Type;

const failing = async (
  jira: Clicking,
  input: typeof changeItem.input.Type = CALL,
  options?: CallOptions
) => {
  const result = await jira.run(call(changeItem, input, options));
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};
const refusedAs = async (
  jira: Clicking,
  code: ChangeRefused["code"],
  input?: typeof changeItem.input.Type,
  options?: CallOptions
) => {
  const failure = await failing(jira, input, options);
  assert.ok(failure instanceof ChangeRefused, String(failure));
  assert.equal(failure.code, code);
  assert.deepEqual(wrote(jira), []);
  return failure;
};

test("turned off, which it is by itself, nothing is a click and the function refuses", async () => {
  const read = Schema.decodeUnknownSync(settings.schema);
  for (const stored of [undefined, false, true, "yes", "ALL"]) {
    assert.equal(
      read(stored === undefined ? {} : { console_changes: stored })
        .console_changes,
      "off"
    );
  }
  const jira = await clicking({ clicks: "off" });
  assert.ok(
    jira.found.every(({ function_id }) => function_id !== changeItem.id)
  );
  assert.ok(
    jira.found.some(({ blocked }) => blocked?.name === "needs_approval")
  );
  await refusedAs(jira, "unsupported");
});

test("turned on, every change is a click, and goes through as the page sends it", async () => {
  const done: string[] = [];
  for (const inTalk of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    const { found } = await clicking({}, () => true, inTalk);
    for (const [at, { action, function_id }] of found.entries()) {
      if (action === "watch") {
        continue;
      }
      assert.equal(function_id, changeItem.id, action);
      // oxlint-disable-next-line no-await-in-loop -- each on an issue of its own.
      const jira = await clicking({}, () => true, inTalk);
      const one = jira.found[at];
      assert.ok(one !== undefined && one.blocked === undefined, action);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const result = await jira.run(call(byId(one.function_id), sentFor(one)));
      assert.equal(
        result._tag,
        "Success",
        `${action}: ${JSON.stringify(result)}`
      );
      assert.ok(wrote(jira).length > 0, `${action} changed nothing`);
      done.push(textIn(one.input.do));
    }
  }
  assert.deepEqual([...new Set(done)].toSorted(), [...DOES]);
});

test("a move and a deleted comment are asked about once more", async () => {
  const { found } = await clicking();
  const talk = await clicking({}, () => true, true);
  assert.deepEqual(
    [...found, ...talk.found].flatMap(({ asks, input }) =>
      asks ? [input.do] : []
    ),
    ["move", "delete_comment"]
  );
});

test("whoever gets the issue is named by Jira, where the page only knows who was chosen", async () => {
  const jira = await clicking(
    {},
    ({ action, needs }) => action === "assignees" && needs !== undefined
  );
  const [give] = jira.found;
  assert.ok(give !== undefined);
  const sent = sentFor(give);
  assert.ok(!JSON.stringify(sent).includes("people"));
  const result = await jira.run(call(byId(give.function_id), sent));
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(wrote(jira).at(-1)?.body, {
    fields: { assignee: { accountId: "u-2" } },
  });
});

test("a comment on a service desk's request is no click: it keeps its own function and its approval", async () => {
  const jira = await clicking(DESK, ({ action }) => action === "comment");
  const [comment] = jira.found;
  assert.equal(
    comment?.function_id,
    "jira-service-management::comments::create"
  );
  assert.equal(comment.blocked?.name, "needs_approval");
});

test("on a request no call through a click adds a comment, whatever it says of who reads it", async () => {
  const jira = await clicking(DESK);
  const { seenBy: _, ...names } = CALL.fixed.names;
  const customer = "the customer and everyone who sees the request";
  for (const given of [names, { ...names, seenBy: customer }]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const failure = await refusedAs(jira, "invalid", {
      ...CALL,
      fixed: { ...CALL.fixed, names: given },
    });
    assert.match(failure.said, /no customer reads the comment/u);
  }
  // One that says that no customer reads it is held to what Jira says.
  assert.ok((await failing(jira)) instanceof CommentNotAdded);
  // The other worker's word for it is no field of this change.
  for (const typed of [{ public: false }, { internal: true }]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(jira, "invalid", { ...CALL, ...typed });
  }
  assert.deepEqual(wrote(jira), []);
});

test("where Jira does not say what kind of project it is, no comment is offered or added", async () => {
  const jira = await clicking(
    { project: { id: "10000", key: "PROJ" } },
    ({ action }) => action === "comment"
  );
  const [comment] = jira.found;
  assert.match(comment?.blocked?.why ?? "", /Jira does not say who reads it/u);
  assert.equal(comment?.function_id, "jira::comments::create");
  for (const names of [{ issue: TITLE }, CALL.fixed.names]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await failing(jira, { ...CALL, fixed: { ...CALL.fixed, names } });
  }
  assert.deepEqual(wrote(jira), []);
});

const COMMENT = {
  name: "Comment",
  required: true,
  schema: { system: "comment", type: "comments-page" },
};
const TOLD: Transition = { ...FINISH, fields: { comment: COMMENT } };
const MOVE = {
  do: "move",
  fixed: {
    key: "PROJ-1",
    names: { issue: TITLE, status: "Done", transition: "Finish" },
    site: "example.atlassian.net",
    to: "21",
  },
} as const satisfies typeof changeItem.input.Type;
const seenBy = (readers: string) => ({
  ...MOVE,
  comment: SECRET,
  fixed: { ...MOVE.fixed, names: { ...MOVE.fixed.names, seenBy: readers } },
});

test("a move takes the comment it demands where only colleagues read it", async () => {
  const jira = await clicking({ transitions: [TOLD] });
  const result = await jira.run(
    call(changeItem, seenBy("everyone who sees the issue"))
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.equal(wrote(jira).length, 1);
});

test.each([
  ["on a service desk's request", "service_desk"],
  ["where Jira does not say what kind of project it is", undefined],
])("%s a move takes no comment, whoever it says reads it", async (_, kind) => {
  const jira = await clicking({
    project: {
      id: "10000",
      key: "PROJ",
      ...(kind !== undefined && { projectTypeKey: kind }),
    },
    transitions: [TOLD],
  });
  const [finish] =
    jira.found.find(({ action }) => action === "move")?.choices ?? [];
  assert.ok(finish?.blocked !== undefined);
  assert.equal(finish.needs, undefined);
  for (const readers of [
    "the customer and everyone who sees the request",
    "everyone who sees the issue",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const failure = await refusedAs(jira, "invalid", seenBy(readers));
    assert.match(failure.said, /a move takes no|a move takes none/u);
  }
});

test("a move sets only what this very transition demands, and says which fields it set", async () => {
  const jira = await clicking();
  const resolution = { name: "Done" };
  for (const [fields, name] of [
    [{ priority: { name: SECRET }, resolution }, "priority"],
    [{ duedate: "2027-01-15", resolution }, "duedate"],
    [{ Resolution: resolution }, "Resolution"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const failure = await refusedAs(jira, "invalid", { ...MOVE, fields });
    assert.ok(failure.said.includes(name), failure.said);
  }
  // Nor a comment that Jira does not ask for.
  const talk = await refusedAs(
    jira,
    "invalid",
    seenBy("everyone who sees the issue")
  );
  assert.match(talk.said, /"comment"/u);
  // What another transition demands is not taken for this one.
  const start = await refusedAs(jira, "invalid", {
    ...MOVE,
    fields: { resolution },
    fixed: {
      ...MOVE.fixed,
      names: { issue: TITLE, status: "In Progress", transition: "Start" },
      to: "11",
    },
  });
  assert.match(start.said, /"resolution"/u);
  jira.events.length = 0;
  const result = await jira.run(
    call(changeItem, { ...MOVE, fields: { resolution } })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(
    jira.events.flatMap((event) => ("change" in event ? [event.change] : [])),
    [
      {
        do: "move",
        fields: ["resolution"],
        key: "PROJ-1",
        site: "example.atlassian.net",
      },
    ]
  );
  assert.ok(!eventText(jira.events).includes(SECRET));
});

test("a move that is not offered any more is refused, by a name too", async () => {
  const jira = await clicking();
  for (const to of ["99", "Finish"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(jira, "changed", {
      ...MOVE,
      fixed: { ...MOVE.fixed, to },
    });
  }
});

test.each([
  ["assignees", { assignee_id: "u-2" }],
  ["comment", { text: "Ask [~accountid:u-2]" }],
  ["edit_comment", { id: "100", text: "Ask [~accountid:u-2]" }],
  ["move", { fields: { assignee: { accountId: "u-2" } }, to: "21" }],
] as const)(
  "%s: a key that is no key reaches neither Jira nor the log",
  async (does, more) => {
    const jira = await clicking();
    const asked = jira.sent.length;
    jira.events.length = 0;
    for (const key of [`${SECRET} and more`, SECRET]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another.
      await refusedAs(jira, "invalid", {
        do: does,
        ...more,
        fixed: { ...CALL.fixed, key },
      });
    }
    assert.equal(jira.sent.length, asked);
    assert.ok(!eventText(jira.events).includes(SECRET));
  }
);

test("a site by any other word than its host is on no line of the log", async () => {
  const jira = await clicking();
  jira.events.length = 0;
  await failing(jira, { ...CALL, fixed: { ...CALL.fixed, site: SECRET } });
  const lines = JSON.stringify(
    jira.events.flatMap((event) => ("change" in event ? [event.change] : []))
  );
  assert.match(lines, /"do":"comment"/u);
  assert.ok(!lines.includes(SECRET));
});

test("an issue somebody changed since it was read is left alone", async () => {
  const jira = await clicking();
  const failure = await failing(jira, {
    do: "edit",
    fixed: {
      ...CALL.fixed,
      names: { issue: TITLE },
      unchanged_since: "2020-01-01T10:00:00.000+0100",
    },
    summary: "Another",
  });
  assert.ok(failure instanceof ChangedSince, String(failure));
  assert.deepEqual(wrote(jira), []);
  assert.match(eventText(jira.events), /"failed":"ChangedSince"/u);
});

test("what is filled in never counts over what is fixed", async () => {
  const jira = await clicking();
  const result = await jira.run(
    call(changeItem, { ...CALL, key: "PROJ-2", site: "other.atlassian.net" })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.match(wrote(jira)[0]?.path ?? "", /\/issue\/PROJ-1\/comment$/u);
});

test.each([
  ["labels", { add_labels: ["wet"], summary: "Another" }, "summary"],
  ["comment", { fields: {}, text: "x" }, "fields"],
  ["edit", { fields: { priority: { name: "High" } } }, "fields"],
] as const)("%s does no more than it is called", async (does, more, field) => {
  const failure = await refusedAs(await clicking(), "invalid", {
    do: does,
    fixed: CALL.fixed,
    ...more,
  });
  assert.ok(failure.said.includes(field), failure.said);
});

test("a comment longer than a person asked about it could be shown goes through", async () => {
  const jira = await clicking();
  const result = await jira.run(
    call(changeItem, { ...CALL, text: "word ".repeat(4000).trim() })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result).slice(0, 400));
});

test.each(["harness", "mcp-apps", "approval-gate", "gitlab", "browser", ""])(
  "the worker %j is refused",
  async (caller) => {
    const jira = await clicking({ caller });
    const failure = await failing(jira);
    assert.ok(failure instanceof CallFailed, String(failure));
    assert.equal(failure.code, "denied");
    assert.deepEqual(wrote(jira), []);
  }
);

test("the worker itself and a tab without a name are refused", async () => {
  for (const caller of ["browser:", "test-worker"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(await clicking({ caller }), "forbidden");
  }
});

test.each([
  { __harness_session: "s_1" },
  { __approval_session: "out_1" },
  { __test_observer: "obs-1" },
  { anything: true },
])("a page's call with %j is refused", async (metadata) => {
  await refusedAs(await clicking(), "forbidden", CALL, { metadata });
});

test("one line says what was done, where and how it ended, and nothing that was written", async () => {
  const jira = await clicking();
  await jira.run(call(changeItem, CALL));
  const lines = jira.events.flatMap((event) =>
    "change" in event ? [event.change] : []
  );
  assert.deepEqual(lines, [
    { do: "comment", key: "PROJ-1", site: "example.atlassian.net" },
  ]);
  const text = eventText(jira.events);
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes(TITLE));
});
