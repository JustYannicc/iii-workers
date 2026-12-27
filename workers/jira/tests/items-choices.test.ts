// People and labels to choose from: whom they are asked of, and that nothing is asked twice.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemChoices, listItems } from "../src/contracts.ts";
import {
  ADA,
  BOB,
  HOME,
  issue,
  JiraSite,
  ok,
  person,
  WORK,
  world,
} from "./items-world.ts";

const SITES = {
  [HOME]: new JiraSite([issue("SHOP-1", { labels: ["wet", "roof"] })]),
  [WORK]: new JiraSite([issue("OPS-2", { assignee: BOB })]),
};
const people = (_: Sent, { rest }: { rest: string }) => {
  if (rest.startsWith("/user/assignable/")) {
    return ok([
      { ...BOB, active: true },
      { ...ADA, active: true },
      { ...person("gone", "Former"), active: false },
    ]);
  }
  return rest === "/label"
    ? ok({ isLast: false, values: ["roof", "wet"] })
    : undefined;
};
const there = () =>
  world({
    accounts: { home: { hosts: [HOME, WORK] } },
    instead: people,
    sites: SITES,
  });
type Input = Omit<typeof itemChoices.input.Type, "kind">;
const chosen = async (made: ReturnType<typeof there>, input: Input) =>
  await made.run(call(itemChoices, { kind: "issue", ...input }));
const query = ({ query: asked }: Sent) => asked;

test("whom an issue can be given to is asked of its own site, once", async () => {
  const made = there();
  const input = { field: "assignee", id: `issue:${HOME}/shop#shop-1` } as const;
  const answer = await chosen(made, { ...input, search: " b " });
  assert.deepEqual(answer, {
    choices: [
      { id: "ada", name: "Ada Example" },
      { id: "bob", name: "Bob Example" },
    ],
    more: true,
    problems: [],
  });
  await chosen(made, { ...input, search: "b" });
  const [only, ...others] = made.take();
  assert.ok(only !== undefined && others.length === 0);
  assert.deepEqual(query(only), {
    issueKey: "SHOP-1",
    maxResults: "1000",
    query: "b",
  });
});

test("for a filter all projects of a site are one question, and no site hears of another's", async () => {
  const made = there();
  const answer = await chosen(made, {
    field: "author",
    places: [`${HOME}/shop`, `${HOME}/TILL`, `${WORK}/OPS`, "OPS"],
  });
  assert.deepEqual(
    made
      .take()
      .map((sent) => [
        sent.path.includes(HOME) ? HOME : WORK,
        query(sent)?.projectKeys,
      ]),
    [
      [HOME, "SHOP,TILL"],
      [WORK, "OPS"],
    ]
  );
  // Whoever reported something need not be one of them.
  assert.equal(answer.more, true);
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["invalid", "OPS"]]
  );
});

test("labels are the site's", async () => {
  const made = there();
  const answer = await chosen(made, {
    field: "label",
    id: `issue:${HOME}/shop#shop-1`,
    search: "o",
  });
  assert.deepEqual(
    [answer.choices.map(({ id }) => id), answer.more],
    [["roof", "wet"], true]
  );
  assert.deepEqual(made.take().map(query), [{ maxResults: "50", query: "o" }]);
});

test("without an issue or a project it is what the lists had in them", async () => {
  const made = there();
  await made.run(call(listItems, { kind: "issue" }));
  made.take();
  const labels = await chosen(made, { field: "label", search: "RO" });
  assert.deepEqual(
    [labels.choices.map(({ id }) => id), labels.more],
    [["roof"], true]
  );
  const assignees = await chosen(made, { field: "assignee" });
  assert.deepEqual(
    assignees.choices.map(({ name }) => name),
    ["Bob Example"]
  );
  assert.deepEqual(made.take(), []);
});

test("what Jira has not is said, and a failure is a line", async () => {
  const made = world({
    instead: () => ({ body: {}, status: 403 }),
    sites: SITES,
  });
  for (const field of ["milestone", "reviewer"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    const answer = await chosen(made, { field });
    assert.equal(answer.problems[0]?.code, "unsupported");
  }
  const shut = await chosen(made, {
    field: "assignee",
    id: `issue:${HOME}/shop#shop-1`,
  });
  assert.deepEqual(
    [shut.choices, shut.problems.map(({ code }) => code)],
    [[], ["forbidden"]]
  );
});
