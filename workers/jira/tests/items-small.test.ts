// What a click alone may change where console_changes is small: a comment, labels and who has it. Nothing
// that may start something, nothing on an issue that is otherwise by now, not too many at once, and each is
// written down.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { ChangeRefused } from "item-pages/click";
import type { Action } from "item-pages/format";
import { test } from "vitest";

import { changeItem, listClicks } from "../src/contracts.ts";
import { DOES, SMALL } from "../src/contracts/items-click.ts";
import { ID, TITLE } from "./items-issue.ts";
import type { IssueOptions } from "./items-issue.ts";
import { byId, inputOf, press } from "./items-press.ts";

const PAGE = "browser:tab-1";
const SECRET = "violet-heron-41";

/** Jira says who is a person: u-2 is, u-9 is an app. */
const people: NonNullable<IssueOptions["instead"]> = (request, rest) =>
  request.method === "GET" && rest === "/user"
    ? {
        body: {
          accountId: request.query?.accountId ?? "",
          accountType: request.query?.accountId === "u-9" ? "app" : "atlassian",
          displayName: "Bentley Cook",
        },
        status: 200,
      }
    : undefined;
const page = async (
  options: IssueOptions = {},
  pick: (action: Action) => boolean = () => true
) =>
  await press(
    { caller: PAGE, clicks: "small", instead: people, ...options },
    pick
  );
type Page = Awaited<ReturnType<typeof page>>;
const wrote = ({ sent }: Page) =>
  sent.filter(
    ({ method, path }) =>
      method !== "GET" && path.startsWith("/ex/") && !path.endsWith("/jql")
  );
const textIn = Schema.decodeUnknownSync(Schema.String);
const isClick = ({ function_id }: Action) => function_id === changeItem.id;

const statusOf = async (jira: Page) => {
  const { item } = await jira.read();
  return item.state.name ?? "";
};
const callFor = (state_shown: string, text = SECRET) =>
  ({
    do: "comment",
    fixed: {
      key: "PROJ-1",
      names: { issue: TITLE, seenBy: "everyone who sees the issue" },
      site: "example.atlassian.net",
      state_shown,
    },
    text,
  }) as const satisfies typeof changeItem.input.Type;
const refusedAs = async (
  jira: Page,
  code: ChangeRefused["code"],
  input: typeof changeItem.input.Type
) => {
  const result = await jira.run(call(changeItem, input));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChangeRefused,
    JSON.stringify(result)
  );
  assert.equal(result.failure.code, code, result.failure.said);
  assert.deepEqual(wrote(jira), []);
  return result.failure.said;
};
const listed = async (jira: Page) => {
  const result = await jira.run(call(listClicks, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("only the small changes are clicks; every other one is as it was, with why", async () => {
  const { found } = await page();
  const { found: before } = await page({ clicks: "off" });
  const offered = new Set<string>();
  for (const [at, action] of found.entries()) {
    if (isClick(action)) {
      offered.add(textIn(action.input.do));
    } else {
      assert.deepEqual(action, before[at]);
    }
  }
  assert.deepEqual([...offered].toSorted(), [...SMALL]);
});

test("a small change goes through as the page sends it, and is written down without a word of it", async () => {
  const { found } = await page({}, isClick);
  for (const at of found.keys()) {
    // oxlint-disable-next-line no-await-in-loop -- each on an issue of its own.
    const jira = await page({}, isClick);
    const one = jira.found[at];
    assert.ok(one !== undefined);
    const { names: _names, ...typed } = inputOf({ ...one, input: {} });
    const sent = { ...typed, ...one.input };
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const result = await jira.run(call(byId(one.function_id), sent));
    assert.equal(result._tag, "Success", JSON.stringify(result));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { clicks } = await listed(jira);
    assert.deepEqual(
      clicks.map(({ at: _at, account: _account, ...rest }) => rest),
      [
        {
          became: "done",
          do: one.input.do,
          id: ID,
          label: "PROJ-1",
          scope: "PROJ",
        },
      ]
    );
  }
  const jira = await page();
  const result = await jira.run(
    call(changeItem, callFor(await statusOf(jira)))
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const kept = JSON.stringify([...jira.state.held.values()]);
  assert.ok(!kept.includes(SECRET) && !kept.includes(TITLE), kept);
});

test("whatever else a call asks for is refused before Jira is asked anything", async () => {
  for (const does of DOES.filter((one) => !SMALL.some((is) => is === one))) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const jira = await page();
    const before = jira.sent.length;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await refusedAs(jira, "needs_approval", { ...callFor("To Do"), do: does });
    assert.equal(jira.sent.length, before);
    assert.equal(jira.state.held.size, 0);
  }
});

test("a comment that may be a command, or names an app, needs an approval", async () => {
  for (const text of [
    "/transition done",
    "Fine.\n  /assign me",
    "[~accountid:u-9] look at this",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const jira = await page();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await statusOf(jira);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await refusedAs(jira, "needs_approval", callFor(shown, text));
  }
  const jira = await page();
  const result = await jira.run(
    call(
      changeItem,
      callFor(await statusOf(jira), "[~accountid:u-2] look at this")
    )
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
});

test("an app is given no issue by a click", async () => {
  const jira = await page(
    {},
    ({ action, needs }) => action === "assignees" && needs !== undefined
  );
  const [give] = jira.found;
  assert.ok(give !== undefined);
  const result = await jira.run(
    call(byId(give.function_id), { ...give.input, assignee_id: "u-9" })
  );
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /needs_approval/u);
  assert.deepEqual(wrote(jira), []);
});

test("an issue in another status by now, moved elsewhere, or not said how it was shown, is left alone", async () => {
  const jira = await page();
  await refusedAs(jira, "changed", callFor("Somewhere else"));
  const { fixed, ...rest } = callFor(await statusOf(jira));
  const { state_shown: _, ...unsaid } = fixed;
  await refusedAs(jira, "changed", { ...rest, fixed: unsaid });
});

test("what cannot be written down is not done", async () => {
  const jira = await page();
  const shown = await statusOf(jira);
  jira.state.isAway = true;
  await refusedAs(jira, "unavailable", callFor(shown));
});
