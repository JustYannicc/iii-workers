// The people to choose from: how many Jira looks at, a limit of their own, a project that is gone, a site that
// hangs, and names as a change is held to them.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import type { Schema } from "effect";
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
import type { WorldOptions } from "./items-world.ts";

const PEOPLE = "/user/assignable/multiProjectSearch";
const ISSUE = { field: "assignee", id: `issue:${HOME}/shop#shop-1` } as const;
const SITES = {
  [HOME]: new JiraSite([issue("SHOP-1"), issue("OPS-2")]),
  [WORK]: new JiraSite([issue("DESK-3")]),
};
const there = (options: Partial<WorldOptions>) =>
  world({ sites: SITES, ...options });
type Input = Omit<typeof itemChoices.input.Type, "kind">;
const chosen = async (made: ReturnType<typeof there>, input: Input) =>
  await made.run(call(itemChoices, { kind: "issue", ...input }));
const people = (...all: Schema.Json[]) => ok(all);

test("nobody among those Jira looked at is not nobody at all", async () => {
  const made = there({ instead: () => {} });
  const empty = there({
    instead: (_, { rest }) =>
      rest.startsWith("/user/") ? people() : undefined,
  });
  assert.deepEqual(await chosen(empty, ISSUE), {
    choices: [],
    more: true,
    problems: [],
  });
  // As many as Jira looks at: it is no number of answers.
  assert.equal(empty.take()[0]?.query?.maxResults, "1000");
  assert.equal(made.sent.length, 0);
});

test("a name is as Jira writes it, and who has none is not there", async () => {
  const made = there({
    instead: (_, { rest }) =>
      rest.startsWith("/user/")
        ? people(
            { ...person("cook", "Bentley Cook "), active: true },
            { ...person("hidden"), active: true },
            { ...person("blank", " "), active: true }
          )
        : undefined,
  });
  const { choices } = await chosen(made, ISSUE);
  assert.deepEqual(choices, [{ id: "cook", name: "Bentley Cook " }]);
  const listed = there({
    sites: {
      [HOME]: new JiraSite([issue("SHOP-1", { assignee: person("hidden") })]),
    },
  });
  await listed.run(call(listItems, { kind: "issue" }));
  const seen = await chosen(listed, { field: "assignee" });
  assert.deepEqual(seen.choices, []);
});

test("people of a site that hangs cost its 20 seconds once, and the other's are there", async () => {
  const made = there({
    accounts: {
      home: { hosts: [HOME] },
      second: { hosts: [HOME] },
      work: { hosts: [WORK] },
    },
    instead: (_, { host, rest }) => {
      if (rest !== PEOPLE) {
        return;
      }
      return host === HOME ? "hangs" : people(BOB);
    },
  });
  const asked = chosen(made, {
    field: "assignee",
    places: [`${HOME}/SHOP`, `${WORK}/DESK`],
  });
  await made.later(22);
  const answer = await asked;
  assert.deepEqual(
    [
      answer.choices.map(({ id }) => id),
      answer.problems.map((one) => one.code),
    ],
    [["bob"], ["timeout"]]
  );
  assert.ok(
    !made.sent.some(
      (sent) => sent.account === "second" && sent.path.endsWith(PEOPLE)
    )
  );
});

const BUSY: Answer = {
  body: {},
  headers: { "retry-after": "600" },
  status: 429,
};

test("names come from the next account when the first has to wait or fails", async () => {
  const places = [`${HOME}/SHOP`];
  for (const status of [429, 503]) {
    const made = there({
      accounts: { home: { hosts: [HOME] }, second: { hosts: [HOME] } },
      instead: ({ account }, { host, rest }) => {
        if (host === "") {
          return;
        }
        if (account === "home") {
          return { body: {}, status };
        }
        return rest === "/label"
          ? ok({ isLast: true, values: ["wet"] })
          : people(BOB);
      },
    });
    for (const [input, expected] of [
      [{ field: "assignee", places }, "bob"],
      [ISSUE, "bob"],
      [{ field: "label", places }, "wet"],
      [{ ...ISSUE, field: "label" }, "wet"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
      const answer = await chosen(made, input);
      assert.deepEqual(
        [answer.choices.map(({ id }) => id), answer.problems],
        [[expected], []]
      );
    }
  }
});

test("when nobody gives the names, what may pass is said and not that nobody is shown them", async () => {
  const made = there({
    accounts: { home: { hosts: [HOME] }, second: { hosts: [HOME] } },
    instead: ({ account }, { host }) =>
      host === ""
        ? undefined
        : { body: {}, status: account === "home" ? 403 : 503 },
  });
  const { problems } = await chosen(made, ISSUE);
  assert.deepEqual(
    problems.map(({ account, code }) => [account, code]),
    [["second", "unavailable"]]
  );
  const none = there({
    instead: (_, { host }) =>
      host === "" ? undefined : { body: {}, status: 403 },
  });
  const shut = await chosen(none, ISSUE);
  assert.deepEqual(
    shut.problems.map(({ code, place }) => [code, place]),
    [["not_found", "SHOP"]]
  );
});

test("a limit on the search for people stops no list, and holds for that search", async () => {
  const made = there({
    instead: (_, { rest }) => (rest.startsWith("/user/") ? BUSY : undefined),
  });
  const refused = await chosen(made, ISSUE);
  const { items, problems } = await made.run(
    call(listItems, { kind: "issue" })
  );
  assert.deepEqual([items.length, problems], [2, []]);
  const [problem] = refused.problems;
  assert.equal(problem?.code, "rate_limited");
  // It names the source a page knows.
  assert.match(problem.source ?? "", /^[0-9a-f]{16}$/u);
  made.take();
  const again = await chosen(made, { ...ISSUE, search: "b" });
  assert.deepEqual(
    [again.problems.map(({ code }) => code), made.take()],
    [["rate_limited"], []]
  );
});

test("a limit on everything holds the search for people too", async () => {
  // The site only: which sites there are is another question, and answered.
  const made = there({
    instead: (_, { host }) => (host === "" ? undefined : BUSY),
  });
  await made.run(call(listItems, { kind: "issue" }));
  made.take();
  const answer = await chosen(made, ISSUE);
  assert.deepEqual(
    [answer.problems.map(({ code }) => code), made.take()],
    [["rate_limited"], []]
  );
});

test("a project that is gone leaves the people of the others, and is named", async () => {
  const made = there({
    accounts: { home: { hosts: [HOME] }, second: { hosts: [HOME] } },
    instead: ({ account, query }, { rest }) => {
      if (rest !== PEOPLE) {
        return;
      }
      const wanted = (query?.projectKeys ?? "").split(",");
      const shown = account === "second" ? ["SHOP", "OPS"] : ["SHOP"];
      return wanted.every((key) => shown.includes(key))
        ? people(wanted.includes("OPS") ? BOB : ADA)
        : { body: {}, status: 404 };
    },
    sites: {
      [HOME]: new JiraSite([issue("SHOP-1"), issue("OPS-2")], {
        home: ["OPS"],
      }),
    },
  });
  const answer = await chosen(made, {
    field: "assignee",
    places: ["SHOP", "OPS", "GONE"],
  });
  assert.deepEqual(
    [
      answer.choices.map(({ id }) => id),
      answer.problems.map(({ code, place }) => [code, place]),
    ],
    [["ada", "bob"], [["not_found", "GONE"]]]
  );
});
