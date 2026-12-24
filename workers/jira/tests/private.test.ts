// The person's own filters, dashboards and watching, which run without asking: only while Jira
// says that nobody else can see or change the thing, and never when it does not say.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  addOwnGadget,
  copyToOwnDashboard,
  createOwnDashboard,
  createOwnFilter,
  setOwnFilterColumns,
  unwatchIssue,
  updateOwnDashboard,
  updateOwnFilter,
  updateOwnGadget,
  watchIssue,
} from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const FILTER = `${API}/filter/10001`;
const DASHBOARD = `${API}/dashboard/10000`;
const SCOPE = `${API}/filter/defaultShareScope`;
const WATCHERS = `${API}/issue/PROJ-1/watchers`;
const MINE = { accountId: "u-1" };
const NOBODY = { editPermissions: [], sharePermissions: [] };
const filter = {
  ...NOBODY,
  description: "Drips",
  id: "10001",
  jql: "project = WEB",
  name: "Ours",
  owner: MINE,
  subscriptions: { items: [], size: 0 },
};
const dashboard = {
  ...NOBODY,
  description: "All of it",
  id: "10000",
  name: "Roof",
  owner: MINE,
};
const HOME = {
  [`${API}/myself`]: MINE,
  [`${DASHBOARD}/gadget`]: {
    gadgets: [{ color: "red", id: 6, title: "Open ones" }],
  },
  [`${FILTER}/columns`]: [{ label: "Key", value: "issuekey" }],
  [DASHBOARD]: dashboard,
  [FILTER]: filter,
  [SCOPE]: { scope: "PRIVATE" },
  [WATCHERS]: { isWatching: false },
};
type There = Readonly<Record<string, Schema.Json>>;

interface Run {
  readonly answer: unknown;
  readonly body?: unknown;
  readonly call: Given;
  readonly change: string;
  readonly contract: FunctionSpec<Given, unknown, unknown>;
  /** The function that does it for what others see. */
  readonly asks?: string;
  /** What Jira is asked first, to know that the thing is private. */
  readonly looks?: string;
  readonly made?: Schema.Json;
}

const RUNS: readonly Run[] = [
  {
    answer: { before: { watching: false }, key: "PROJ-1", watching: true },
    body: "u-1",
    call: { key: "PROJ-1" },
    change: `POST ${WATCHERS}`,
    contract: taking(watchIssue),
  },
  {
    answer: { before: { watching: false }, key: "PROJ-1", watching: false },
    call: { key: "PROJ-1" },
    change: `DELETE ${WATCHERS}`,
    contract: taking(unwatchIssue),
  },
  {
    answer: { id: "7", name: "Mine", note: null },
    asks: "jira::api::create-filter",
    body: { ...NOBODY, jql: "project = WEB", name: "Mine" },
    call: { jql: "project = WEB", name: "Mine" },
    change: `POST ${API}/filter`,
    contract: taking(createOwnFilter),
    looks: SCOPE,
    made: { ...NOBODY, id: "7", name: "Mine" },
  },
  {
    answer: {
      before: { description: "Drips", name: "Ours" },
      id: "10001",
    },
    asks: "jira::api::update-filter",
    body: {
      ...NOBODY,
      description: "Drips",
      jql: "project = WEB",
      name: "Slates",
    },
    call: { id: "10001", name: "Slates" },
    change: `PUT ${FILTER}`,
    contract: taking(updateOwnFilter),
    looks: FILTER,
  },
  {
    answer: { before: { columns: ["issuekey"] }, id: "10001" },
    asks: "jira::api::set-columns",
    body: { columns: ["summary"] },
    call: { columns: ["summary"], id: "10001" },
    change: `PUT ${FILTER}/columns`,
    contract: taking(setOwnFilterColumns),
    looks: FILTER,
  },
  {
    answer: { id: "8", name: "Mine", note: null },
    asks: "jira::api::create-dashboard",
    body: { ...NOBODY, description: "For me", name: "Mine" },
    call: { description: "For me", name: "Mine" },
    change: `POST ${API}/dashboard`,
    contract: taking(createOwnDashboard),
    looks: SCOPE,
    made: { ...NOBODY, id: "8", name: "Mine" },
  },
  {
    answer: { id: "9", name: "Copy", note: null },
    asks: "jira::api::copy-dashboard",
    body: { ...NOBODY, name: "Copy" },
    call: { id: "10000", name: "Copy" },
    change: `POST ${DASHBOARD}/copy`,
    contract: taking(copyToOwnDashboard),
    looks: SCOPE,
    made: { ...NOBODY, id: "9", name: "Copy" },
  },
  {
    answer: { before: { description: "All of it", name: "Roof" }, id: "10000" },
    asks: "jira::api::update-dashboard",
    body: { ...NOBODY, description: "All of it", name: "Slates" },
    call: { id: "10000", name: "Slates" },
    change: `PUT ${DASHBOARD}`,
    contract: taking(updateOwnDashboard),
    looks: DASHBOARD,
  },
  {
    answer: { gadget_id: "11", id: "10000" },
    asks: "jira::api::add-gadget",
    body: { color: "blue", moduleKey: "a.b:c" },
    call: { color: "blue", id: "10000", module_key: "a.b:c" },
    change: `POST ${DASHBOARD}/gadget`,
    contract: taking(addOwnGadget),
    looks: DASHBOARD,
    made: { id: 11 },
  },
  {
    answer: {
      before: { color: "red", title: "Open ones" },
      gadget_id: "6",
      id: "10000",
    },
    asks: "jira::api::update-gadget",
    body: { color: "red", title: "Ours" },
    call: { gadget_id: "6", id: "10000", title: "Ours" },
    change: `PUT ${DASHBOARD}/gadget/6`,
    contract: taking(updateOwnGadget),
    looks: DASHBOARD,
  },
];

const calling = (
  { call: input, contract, made }: Run,
  there: There = HOME
) => ({
  allowed: false,
  contract,
  input,
  made,
  there,
});
const changesOf = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET "));

test("each changes the person's own thing without asking, and says what was there", async () => {
  const made = await make(RUNS.map((each) => calling(each)));
  for (const [at, { answer, body, change, contract }] of RUNS.entries()) {
    const { bodies, result, sent } = made[at] ?? assert.fail(contract.id);
    assert.ok(result._tag === "Success", `${contract.id} ${String(result)}`);
    assert.deepEqual(result.success, answer, contract.id);
    assert.deepEqual(changesOf(sent), [change], contract.id);
    assert.deepEqual(bodies, [body], contract.id);
  }
});

/** What Jira may say of a thing that is not the person's alone, or leave out. */
const NOT_ALONE: readonly (readonly [string, Schema.JsonObject])[] = [
  ["not_theirs", { owner: { accountId: "u-2" } }],
  ["cannot_tell", { owner: null }],
  ["cannot_tell", { owner: {} }],
  ["shared", { sharePermissions: [{ type: "loggedin" }] }],
  ["shared", { editPermissions: [{ type: "user", user: MINE }] }],
  ["cannot_tell", { sharePermissions: null }],
  ["cannot_tell", { editPermissions: null }],
];
const ONLY_FILTERS: typeof NOT_ALONE = [
  [
    "group_subscribed",
    { subscriptions: { items: [{ group: { name: "roofers" } }], size: 1 } },
  ],
  [
    "group_subscribed",
    { subscriptions: { items: [{ user: { accountId: "u-2" } }], size: 1 } },
  ],
  ["cannot_tell", { subscriptions: null }],
  ["cannot_tell", { subscriptions: { items: [], size: 3 } }],
  ["cannot_tell", { subscriptions: { items: [] } }],
  [
    "cannot_tell",
    {
      subscriptions: {
        items: Array.from({ length: 1000 }, () => ({ user: MINE })),
        size: 1000,
      },
    },
  ],
];
const SCOPES: typeof NOT_ALONE = [
  ["shared_by_default", { scope: "AUTHENTICATED" }],
  ["shared_by_default", { scope: "GLOBAL" }],
  ["cannot_tell", {}],
];
const lookedAt = new Map([
  [
    DASHBOARD,
    {
      cases: [...NOT_ALONE, ["shared", { systemDashboard: true }] as const],
      now: dashboard,
    },
  ],
  [FILTER, { cases: [...NOT_ALONE, ...ONLY_FILTERS], now: filter }],
  [SCOPE, { cases: SCOPES, now: {} }],
]);

test("what is not the person's alone is left as it is, naming the function that asks", async () => {
  const calls = RUNS.flatMap((each) => {
    const { looks = "" } = each;
    const found = lookedAt.get(looks);
    return (found?.cases ?? []).map(([reason, said]) => ({
      asks: each.asks,
      reason,
      run: calling(each, { ...HOME, [looks]: joined(found?.now ?? {}, said) }),
    }));
  });
  const made = await make(calls.map(({ run }) => run));
  assert.equal(made.length, 3 * SCOPES.length + 2 * 13 + 3 * 8);
  for (const [at, { asks, reason, run }] of calls.entries()) {
    const { result, sent } = made[at] ?? assert.fail(run.contract.id);
    const what = `${run.contract.id} ${JSON.stringify(run.there)}`;
    assert.ok(result._tag === "Failure", what);
    const failure = Schema.decodeUnknownSync(
      Schema.Struct({ function_id: Schema.String, reason: Schema.String })
    )(result.failure);
    assert.deepEqual(failure, { function_id: asks, reason }, what);
    assert.deepEqual(changesOf(sent), [], what);
  }
});

test("a filter the person alone gets by mail is still theirs", async () => {
  const update = RUNS.filter(({ looks }) => looks === FILTER);
  const mailed = { items: [{ user: MINE }], size: 1 };
  const made = await make(
    update.map((each) =>
      calling(each, { ...HOME, [FILTER]: { ...filter, subscriptions: mailed } })
    )
  );
  assert.deepEqual(
    made.map(({ result }) => result._tag),
    update.map(() => "Success")
  );
});

test("something made that Jira does not call private is said, not passed over", async () => {
  const making = RUNS.filter(({ looks }) => looks === SCOPE);
  const open = [
    {
      editPermissions: [],
      id: "7",
      name: "Mine",
      sharePermissions: [{ type: "global" }],
    },
    { editPermissions: [], id: "7", name: "Mine" },
    {
      editPermissions: [{ type: "user", user: { accountId: "u-2" } }],
      id: "7",
      name: "Mine",
      sharePermissions: [],
    },
  ];
  const made = await make(
    making.flatMap((each) => open.map((as) => calling({ ...each, made: as })))
  );
  for (const { result } of made) {
    assert.ok(result._tag === "Failure");
    assert.match(String(result.failure), /7 was made and exists now/u);
  }
});

test("something made is handed back though Jira leaves out who may edit it, with that said", async () => {
  const making = RUNS.filter(({ looks }) => looks === SCOPE);
  const made = await make(
    making.map((each) =>
      calling({
        ...each,
        made: { id: "7", name: "Mine", sharePermissions: [] },
      })
    )
  );
  assert.equal(made.length, 3);
  for (const { result } of made) {
    assert.ok(result._tag === "Success", String(result));
    assert.match(
      JSON.stringify(result.success),
      /"id":"7".*did not say whether somebody else may edit it/u
    );
  }
});

test("a filter's query is not changed here, and the refusal says what changes it", async () => {
  const [made] = await make([
    {
      allowed: false,
      contract: taking(updateOwnFilter),
      input: { id: "10001", jql: "project = APP", name: "Ours" },
      there: HOME,
    },
  ]);
  assert.equal(made?.result._tag, "Failure");
  assert.match(
    JSON.stringify(made?.result),
    /jql: not taken here\. An automation rule may run on the filter.*jira::api::update-filter/u
  );
  assert.deepEqual(made?.sent, []);
});

test("a field for somebody else, or for sharing, is refused by its name and nothing is sent", async () => {
  const fields = [
    "accountId",
    "sharePermissions",
    "names",
    "toString",
    "constructor",
  ];
  const made = await make(
    RUNS.flatMap((each) =>
      fields.map((field) =>
        calling({ ...each, call: joined(each.call, { [field]: "u-2" }) })
      )
    )
  );
  for (const [at, { result, sent }] of made.entries()) {
    assert.equal(result._tag, "Failure");
    assert.ok(
      JSON.stringify(result).includes(
        `${fields[at % fields.length]}: not taken`
      )
    );
    assert.deepEqual(sent, []);
  }
});

test("a call that changes nothing, or a gadget of two kinds or none, is refused unsent", async () => {
  const wrong = [
    { contract: taking(updateOwnFilter), input: { id: "10001" } },
    { contract: taking(updateOwnDashboard), input: { id: "10000" } },
    {
      contract: taking(updateOwnGadget),
      input: { gadget_id: "6", id: "10000" },
    },
    { contract: taking(addOwnGadget), input: { id: "10000" } },
    {
      contract: taking(addOwnGadget),
      input: { id: "10000", module_key: "a", uri: "rest/gadgets/1.0/g/b" },
    },
    {
      contract: taking(addOwnGadget),
      input: { id: "10000", uri: "https://example.com/gadget.xml" },
    },
  ];
  const made = await make(
    wrong.map((each) => ({ ...each, allowed: false, there: HOME }))
  );
  for (const { result, sent } of made) {
    assert.equal(result._tag, "Failure");
    assert.deepEqual(sent, []);
  }
});

test("a gadget of another dashboard is not changed", async () => {
  const made = await make([
    {
      allowed: false,
      contract: taking(updateOwnGadget),
      input: { gadget_id: "99", id: "10000", title: "Ours" },
      there: HOME,
    },
  ]);
  assert.deepEqual(
    made.map(({ result, sent }) => [result._tag, changesOf(sent)]),
    [["Failure", []]]
  );
});
