// Every function that asks, run once the person approved it: it looks up what the call names, then
// makes its one change. Nothing is sent when a name is another now, or when Atlassian does not say.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved, textAt, textsAt } from "atlassian";
import type { Example } from "atlassian/testing";
import { SignInRequired } from "connect/service";
import type { Schema } from "effect";
import { Predicate } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import type { BY_HAND } from "../src/by-hand.ts";
import {
  addAttachments,
  addCustomers,
  answerApproval,
  createComment,
  createCustomer,
  createRequest,
  transitionRequest,
} from "../src/contracts.ts";
import { TABLES } from "../src/service.ts";
import { changesIn, DESK, make, OPS, THERE } from "./desk-answers.ts";
import { byHand, examples, joined } from "./examples.ts";
import { taking } from "./taking.ts";

type Contract = FunctionSpec<Given, unknown, unknown>;

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

const generated = (key: string) =>
  functions.contracts.find(
    ({ id }) => id === `jira-service-management::${key}`
  ) ?? assert.fail(key);

/** Where each change goes: Atlassian's own path, its ids from the call. */
const wentTo = (key: string, input: Given) => {
  const operation = TABLES.flatMap((table) =>
    table.operations.map((each) => ({
      ...each,
      key: `${table.segment}::${each.name}`,
    }))
  ).find((each) => each.key === key);
  assert.ok(operation, key);
  const path = operation.path
    .replace("/jsm/ops/api/{cloudId}/v1", OPS)
    .replaceAll(
      /\{(?<name>\w+)\}/gu,
      (_whole, name: string) => textAt(input, name) ?? ""
    );
  return `${operation.method} ${path}`;
};

interface Hand {
  readonly changes: readonly string[];
  readonly contract: Contract;
}
const REQUEST = `${DESK}/request/HELP-1`;
/** The functions written by hand, each with where its change goes. */
const HAND = {
  "approvals::answer": {
    changes: [`POST ${REQUEST}/approval/3`],
    contract: taking(answerApproval),
  },
  "attachments::add": {
    changes: [
      `POST ${DESK}/servicedesk/1/attachTemporaryFile`,
      `POST ${REQUEST}/attachment`,
    ],
    contract: taking(addAttachments),
  },
  "comments::create": {
    changes: [`POST ${REQUEST}/comment`],
    contract: taking(createComment),
  },
  "customers::add": {
    changes: [`POST ${DESK}/servicedesk/1/customer`],
    contract: taking(addCustomers),
  },
  "customers::create": {
    changes: [`POST ${DESK}/customer`],
    contract: taking(createCustomer),
  },
  "requests::create": {
    changes: [`POST ${DESK}/request`],
    contract: taking(createRequest),
  },
  "requests::transition": {
    changes: [`POST ${REQUEST}/transition`],
    contract: taking(transitionRequest),
  },
} satisfies Readonly<Record<keyof typeof BY_HAND, Hand>>;

const each = (example: Example | readonly Example[]) => [example].flat();
const cases = [
  ...Object.entries(examples).flatMap(([key, example]) =>
    each(example).map(({ call: input }, at) => ({
      changes: [wentTo(key, input)],
      contract: generated(key),
      input,
      name: `${key} ${at + 1}`,
    }))
  ),
  ...Object.entries(HAND).flatMap(([key, { changes, contract }]) =>
    each(new Map(Object.entries(byHand)).get(key) ?? []).map(
      ({ call: input }) => ({ changes, contract, input, name: key })
    )
  ),
];

test("approved, each looks up what it names and makes its one change last", async () => {
  const made = await make(
    cases.map((one) => ({ ...one, allowed: true, there: THERE }))
  );
  for (const [at, { changes, name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(
      result._tag,
      "Success",
      `${name}: ${JSON.stringify(result)} ${sent.join(", ")}`
    );
    assert.deepEqual(changesIn(sent), changes, name);
    assert.equal(sent.at(-1), changes.at(-1), name);
  }
});

test("a field of a file that nobody takes refuses the call, approved or not: nothing is read or sent", async () => {
  const add = byHand["attachments::add"].call;
  const [made] = await make([
    {
      allowed: true,
      contract: taking(addAttachments),
      input: {
        ...add,
        files: add.files.map((one) => ({ ...one, unknown: "x" })),
      },
      there: THERE,
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.match(
    JSON.stringify(made.result.failure),
    /it takes no field files\[0\]\.unknown/u
  );
  assert.deepEqual(made.sent, []);
});

test("a customer is made for an address, and people are let into a desk, by Atlassian's public addresses", async () => {
  const [created, added] = await make([
    {
      allowed: true,
      contract: taking(createCustomer),
      input: { display_name: "Grace Hopper", email: "grace@example.com" },
      there: THERE,
    },
    {
      allowed: true,
      contract: taking(addCustomers),
      input: {
        account_ids: ["u-2"],
        names: { desk: "Help desk", people: ["Bentley Cook"] },
        service_desk_id: "1",
      },
      there: THERE,
    },
  ]);
  assert.ok(created?.result._tag === "Success", JSON.stringify(created));
  assert.deepEqual(created.result.success, { account_id: "u-9" });
  assert.deepEqual(created.sent, [`POST ${DESK}/customer`]);
  assert.deepEqual(created.bodies, [
    { displayName: "Grace Hopper", email: "grace@example.com" },
  ]);
  assert.ok(added?.result._tag === "Success", JSON.stringify(added));
  assert.deepEqual(added.result.success, { done: true });
  assert.equal(added.sent.at(-1), `POST ${DESK}/servicedesk/1/customer`);
  assert.deepEqual(added.bodies, [{ accountIds: ["u-2"] }]);
});

test("not approved, nothing is changed and nothing is even read", async () => {
  const made = await make(
    cases.map((one) => ({ ...one, allowed: false, there: THERE }))
  );
  for (const [at, { name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", name);
    assert.ok(result.failure instanceof NeedsPersonApproval, name);
    assert.deepEqual(sent, [], name);
  }
});

/** Another word of the same shape: a number for a number, and an id at its end stays there. */
const otherWord = (name: string) =>
  /^\d+$/u.test(name)
    ? `${name}1`
    : name.replace(/(?<id> \(id \S+\))?$/u, "q$<id>");
/** A name that is another one now; of a list, its first. */
const another = (name: Schema.Json): Schema.Json => {
  const [first = "", ...rest] = textsAt({ names: [name].flat() }, "names");
  return Array.isArray(name) ? [otherWord(first), ...rest] : otherWord(first);
};
/** One that takes a single word: any other is refused before it is read. */
const isFixed = (name: Schema.Json) => name === "not ended";
/** Nothing is dropped: dropped.test.ts has what comes of saying that wrongly. */
const isEmpty = (name: Schema.Json) => Array.isArray(name) && name.length === 0;

/** Every call once for each name it carries, with that name another one. */
const renamed = cases.flatMap((one) => {
  const { names = {} } = one.input;
  return Object.entries(isRecord(names) ? names : {}).flatMap(([key, name]) =>
    isFixed(name) || isEmpty(name)
      ? []
      : [
          {
            ...one,
            input: joined(one.input, {
              names: joined(isRecord(names) ? names : {}, {
                [key]: another(name),
              }),
              // The heartbeat is given by its name, and the two are held to each other.
              ...(key === "heartbeat" && { name: "backupq" }),
            }),
            key,
          },
        ]
  );
});

test("any name that is another one now stops the change, and the failure says neither", async () => {
  const made = await make(
    renamed.map((one) => ({ ...one, allowed: true, there: THERE }))
  );
  assert.ok(renamed.length > cases.length);
  for (const [at, { key, name }] of renamed.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", `${name} ${key}`);
    assert.ok(
      result.failure instanceof NotWhatWasApproved,
      `${name} ${key}: ${JSON.stringify(result)}`
    );
    assert.equal(result.failure.what, `names.${key}`, name);
    assert.equal(JSON.stringify(result.failure).includes('q"'), false, name);
    assert.deepEqual(changesIn(sent), [], `${name} ${key}`);
  }
});

test("what Atlassian leaves out is not read as nothing: the change stops", async () => {
  const silent = Object.fromEntries(
    Object.entries(THERE).map(([path, held]) => [
      path,
      Array.isArray(held) ? [] : {},
    ])
  );
  const naming = cases.filter(({ name }) =>
    renamed.some((one) => one.name === name)
  );
  const made = await make(
    naming.map((one) => ({ ...one, allowed: true, there: silent }))
  );
  for (const [at, { name }] of naming.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(result._tag, "Failure", name);
    assert.deepEqual(changesIn(sent), [], name);
  }
});

test("an account that may not look people up is told to sign in again, and Atlassian is not asked", async () => {
  const people = cases.filter(({ input }) => {
    const { names = {} } = input;
    return isRecord(names) && names.people !== undefined;
  });
  assert.ok(people.length > 5);
  const made = await make(
    people.map((one) => ({ ...one, allowed: true, there: THERE })),
    "before"
  );
  for (const [at, { name }] of people.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", name);
    assert.ok(result.failure instanceof SignInRequired, name);
    assert.match(result.failure.reason, /read:jira-user/u);
    assert.deepEqual(changesIn(sent), [], name);
    assert.ok(!sent.some((one) => one.includes("/user")), name);
  }
});
