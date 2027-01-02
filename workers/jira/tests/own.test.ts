// What runs without asking: each touches only the person's own, hands back what it replaced, and
// refuses the one input that would reach further, unsent.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { marks } from "../src/marks.ts";
import { joined } from "./examples.ts";
import { make } from "./jira-answers.ts";

const contract = (key: string) => {
  const found = functions.contracts.find(({ id }) => id === `jira::${key}`);
  assert.ok(found, key);
  return found;
};

const CALLS = {
  "api::delete-favourite-for-filter": {
    call: { id: 10_001 },
    sends: "DELETE /rest/api/3/filter/10001/favourite",
  },
  "api::export-archived-issues": {
    call: { body: { projects: ["WEB"] } },
    sends: "PUT /rest/api/3/issues/archive/export",
  },
  "api::remove-preference": {
    call: { key: "user.autowatch.disabled" },
    sends: "DELETE /rest/api/3/mypreferences",
  },
  "api::reset-user-columns": {
    call: {},
    sends: "DELETE /rest/api/3/user/columns",
  },
  "api::set-favourite-for-filter": {
    call: { id: 10_001 },
    sends: "PUT /rest/api/3/filter/10001/favourite",
  },
  "api::set-preference": {
    call: { body: "false", key: "user.autowatch.disabled" },
    sends: "PUT /rest/api/3/mypreferences",
  },
  "api::set-user-columns": {
    call: { form: { columns: ["summary"] } },
    sends: "PUT /rest/api/3/user/columns",
  },
  "api::submit-bulk-unwatch": {
    call: { body: { selectedIssueIdsOrKeys: ["PROJ-1"] } },
    sends: "POST /rest/api/3/bulk/issues/unwatch",
  },
  "api::submit-bulk-watch": {
    call: { body: { selectedIssueIdsOrKeys: ["PROJ-1"] } },
    sends: "POST /rest/api/3/bulk/issues/watch",
  },
} satisfies Readonly<Record<string, { call: Given; sends: string }>>;

test("exactly these run", () => {
  assert.deepEqual(
    Object.entries(marks)
      .flatMap(([key, mark]) =>
        "asks" in mark || "refuses" in mark ? [] : [key]
      )
      .toSorted(),
    Object.keys(CALLS).toSorted()
  );
});

const HELD = {
  "/rest/api/3/mypreferences": "true",
  "/rest/api/3/user/columns": [],
};
const calling = (
  key: string,
  input: Given,
  there: Readonly<Record<string, Schema.Json>> = HELD
) => ({ allowed: false, contract: contract(key), input, there });

test("each runs without asking, and refuses a field that names somebody else", async () => {
  const all = Object.entries(CALLS);
  const own = await make(all.map(([key, { call }]) => calling(key, call)));
  const others = await make(
    all.flatMap(([key, { call }]) => [
      calling(key, joined(call, { accountId: "u-2" })),
      calling(key, joined(call, { username: "bentley" })),
    ])
  );
  for (const [at, [key, { sends }]] of all.entries()) {
    const { result, sent } = own[at] ?? assert.fail(key);
    assert.equal(result._tag, "Success", `${key}: ${JSON.stringify(result)}`);
    assert.equal(sent.at(-1), sends);
  }
  for (const { result, sent } of others) {
    assert.equal(result._tag, "Failure");
    assert.match(JSON.stringify(result), /is not taken here/u);
    assert.deepEqual(sent, []);
  }
});

test("the preference that decides who sees new filters is refused, unsent", async () => {
  const key = "user.default.share.private";
  const made = await make([
    calling("api::set-preference", { body: "false", key }),
    calling("api::remove-preference", { key }),
  ]);
  for (const { result, sent } of made) {
    assert.equal(result._tag, "Failure");
    assert.match(
      JSON.stringify(result),
      /others see the person's new filters/u
    );
    assert.deepEqual(sent, []);
  }
});

test("only the preferences Atlassian's document names go out, in its own spelling", async () => {
  const strange = [
    "User.default.share.private",
    "USER.DEFAULT.SHARE.PRIVATE",
    "user.default.share.private ",
    " user.default.share.private",
    "user.default.share.private\n",
    "user.default.share\u200B.private",
    "user.default.share.private\uFEFF",
    "user.default.sh\u0430re.private",
    "User.autowatch.disabled",
    "user.autowatch.disabled ",
    "own.setting",
    "",
  ];
  const made = await make(
    strange.flatMap((key) => [
      calling("api::set-preference", { body: "false", key }),
      calling("api::remove-preference", { key }),
    ])
  );
  assert.equal(made.length, strange.length * 2);
  for (const { result, sent } of made) {
    assert.ok(result._tag === "Failure");
    assert.match(
      String(result.failure),
      /"…" is no preference Atlassian's document names.*user\.autowatch\.disabled/u
    );
    assert.deepEqual(sent, []);
  }
});

test("a changed preference comes back as it was, null when there was none", async () => {
  const input = { body: "false", key: "user.autowatch.disabled" };
  const answers = await make([
    calling("api::set-preference", input),
    calling("api::set-preference", input, {}),
  ]);
  assert.deepEqual(
    answers.map(({ result }) =>
      result._tag === "Success" ? result.success : result
    ),
    [
      { answer: null, before: "true" },
      { answer: null, before: null },
    ]
  );
});

test("columns nobody set are none, and can be set", async () => {
  const none = await make([
    calling("api::set-user-columns", { form: { columns: ["summary"] } }, {}),
  ]);
  assert.deepEqual(
    none.map(({ result }) =>
      result._tag === "Success" ? result.success : result
    ),
    [{ answer: {}, before: null }]
  );
});
