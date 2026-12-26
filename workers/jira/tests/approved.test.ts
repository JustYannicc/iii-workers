// Every function that asks, run once the person approved: it looks up what the call names, then
// makes its one change. Nothing is sent when a name is another now, or when Jira does not say.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved, textAt, textsAt } from "atlassian";
import { tables } from "atlassian/tables";
import type { Example } from "atlassian/testing";
import type { Schema } from "effect";
import { Predicate } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import type { BY_HAND } from "../src/by-hand.ts";
import {
  addWorklog,
  createComment,
  createIssue,
  deleteComment,
  deleteIssue,
  transitionIssue,
  updateComment,
  updateIssue,
} from "../src/contracts.ts";
import { byHand, examples, joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

type Contract = FunctionSpec<Given, unknown, unknown>;

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Where each change goes: Atlassian's own path, its ids from the call. */
const wentTo = (key: string, input: Given) => {
  const operation = [tables.jira, tables.jiraSoftware]
    .flatMap((table) =>
      table.operations.map((each) => ({
        ...each,
        key: `${table.segment}::${each.name}`,
      }))
    )
    .find((each) => each.key === key);
  assert.ok(operation, key);
  return `${operation.method} ${operation.path.replaceAll(/\{(?<name>\w+)\}/gu, (_whole, name: string) => textAt(input, name) ?? "")}`;
};
interface Hand {
  readonly change: string;
  readonly contract: Contract;
}

/** The functions written by hand, each with where its change goes. */
const HAND = {
  "comments::create": {
    change: "POST /rest/api/3/issue/PROJ-1/comment",
    contract: taking(createComment),
  },
  "comments::delete": {
    change: "DELETE /rest/api/3/issue/PROJ-1/comment/100",
    contract: taking(deleteComment),
  },
  "comments::update": {
    change: "PUT /rest/api/3/issue/PROJ-1/comment/100",
    contract: taking(updateComment),
  },
  "issues::create": {
    change: "POST /rest/api/3/issue",
    contract: taking(createIssue),
  },
  "issues::delete": {
    change: "DELETE /rest/api/3/issue/PROJ-1",
    contract: taking(deleteIssue),
  },
  "issues::transition": {
    change: "POST /rest/api/3/issue/PROJ-1/transitions",
    contract: taking(transitionIssue),
  },
  "issues::update": {
    change: "PUT /rest/api/3/issue/PROJ-1",
    contract: taking(updateIssue),
  },
  "worklogs::add": {
    change: "POST /rest/api/3/issue/PROJ-1/worklog",
    contract: taking(addWorklog),
  },
} satisfies Readonly<Record<keyof typeof BY_HAND, Hand>>;

interface Case {
  readonly change: string;
  readonly contract: Contract;
  readonly input: Given;
  readonly name: string;
}
const each = (example: Example | readonly Example[]) => [example].flat();
const cases: Case[] = [
  ...Object.entries(examples).flatMap(([key, example]) => {
    const contract = functions.contracts.find(
      ({ id }) => id === `jira::${key}`
    );
    assert.ok(contract, key);
    return each(example).map(({ call: input }, at) => ({
      change: wentTo(key, input),
      contract,
      input,
      name: `${key} ${at + 1}`,
    }));
  }),
  ...Object.entries(HAND).flatMap(([key, { change, contract }]) =>
    each(new Map(Object.entries(byHand)).get(key) ?? []).map(
      ({ call: input }) => ({ change, contract, input, name: key })
    )
  ),
];

const EVERYONE = "everyone who sees the issue";
const COLUMNS = "/rest/api/3/filter/10001/columns";

const changes = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET "));

test("approved, each looks up what it names and makes its one change last", async () => {
  const made = await make(
    cases.map((each_) => ({ ...each_, allowed: true, there: THERE }))
  );
  for (const [at, { change, name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(result._tag, "Success", `${name}: ${JSON.stringify(result)}`);
    assert.deepEqual(changes(sent), [change], name);
    assert.equal(sent.at(-1), change, name);
  }
});

test("not approved, nothing is changed and nothing is even read", async () => {
  const made = await make(
    cases.map((each_) => ({ ...each_, allowed: false, there: THERE }))
  );
  for (const [at, { name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", name);
    assert.ok(result.failure instanceof NeedsPersonApproval, name);
    assert.deepEqual(sent, [], name);
  }
});

test("a field inside another that nobody takes refuses the call, approved or not: nothing is read or sent", async () => {
  const inside = cases.flatMap((each_) =>
    ["description_adf", "text_adf"].flatMap((field) => {
      const { [field]: document } = each_.input;
      return each_.name.includes("::update") &&
        document !== undefined &&
        isRecord(document)
        ? [
            {
              ...each_,
              field,
              input: joined(each_.input, {
                [field]: joined(document, { unknown: "x" }),
              }),
            },
          ]
        : [];
    })
  );
  assert.deepEqual([...new Set(inside.map(({ name }) => name))].toSorted(), [
    "comments::update",
    "issues::update",
  ]);
  const made = await make(
    inside.map((each_) => ({ ...each_, allowed: true, there: THERE }))
  );
  for (const [at, { field, name }] of inside.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", name);
    assert.match(
      JSON.stringify(result.failure),
      new RegExp(`it takes no field ${field}\\.unknown`, "u")
    );
    assert.deepEqual(sent, [], name);
  }
});

/** A name that is another one now; of a list, its first. */
const another = (name: Schema.Json): Schema.Json => {
  const [first = "", ...rest] = textsAt({ names: [name].flat() }, "names");
  return Array.isArray(name) ? [`${first}q`, ...rest] : `${first}q`;
};

/** Every call once for each name it carries, with that name another one. */
const renamed = cases.flatMap((each_) => {
  const { names = {} } = each_.input;
  return Object.entries(isRecord(names) ? names : {}).flatMap(([key, name]) =>
    // Who reads a new comment is one of two, each with a line of its own: which.test.ts.
    name === EVERYONE || (Array.isArray(name) && name.length === 0)
      ? []
      : [
          {
            ...each_,
            input: joined(each_.input, {
              names: joined(isRecord(names) ? names : {}, {
                [key]: another(name),
              }),
            }),
            key,
          },
        ]
  );
});

test("any name that is another one now stops the change, and the failure says neither", async () => {
  const made = await make(
    renamed.map((each_) => ({ ...each_, allowed: true, there: THERE }))
  );
  assert.ok(renamed.length > cases.length);
  for (const [at, { key, name }] of renamed.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", `${name} ${key}`);
    assert.ok(
      result.failure instanceof NotWhatWasApproved,
      `${name} ${key}: ${JSON.stringify(result)}`
    );
    const { reason, what } = result.failure;
    assert.deepEqual(
      { reason, what },
      { reason: "reads_otherwise", what: `names.${key}` },
      name
    );
    assert.equal(JSON.stringify(result.failure).includes('q"'), false, name);
    assert.deepEqual(changes(sent), [], `${name} ${key}`);
  }
});

test("what Jira leaves out is not read as nothing: the change stops", async () => {
  const silent = Object.fromEntries(
    Object.entries(THERE).map(([path, held]) => [
      path,
      Array.isArray(held) ? [] : {},
    ])
  );
  const naming = cases.filter(({ name }) =>
    renamed.some((each_) => each_.name === name)
  );
  const made = await make(
    naming.map((each_) => ({ ...each_, allowed: true, there: silent }))
  );
  for (const [at, { name }] of naming.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(result._tag, "Failure", name);
    assert.deepEqual(changes(sent), [], name);
  }
});

test("a filter whose columns nobody set yet gets some, and says it had none", async () => {
  const example = cases.find(({ name }) => name === "api::set-columns 1");
  assert.ok(example);
  const { [COLUMNS]: _unset, ...there } = THERE;
  const [made] = await make([
    {
      ...example,
      allowed: true,
      input: joined(example.input, {
        names: { dropped: [], fields: ["Colour"], filter: "All of it" },
      }),
      there,
    },
  ]);
  assert.ok(made?.result._tag === "Success", JSON.stringify(made));
  assert.deepEqual(made.result.success, { answer: {}, before: null });
});
