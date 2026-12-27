// Several GitLabs of which one gives nothing just now: its rows can still be reached, each reason is said,
// and names to choose from come within the time of a call.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemChoices, listItems } from "../src/contracts.ts";
import type { ListInput } from "../src/contracts/items.ts";
import { ok } from "./fixtures.ts";
import { engine } from "./items-engine.ts";
import { as, data, list, mrNode, person, questionOf } from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const MINE = { kind: "pull_request" } satisfies ListInput;
const mine = (rows: readonly Fields[], hasMore = false) =>
  data({
    currentUser: {
      assignee: list([]),
      author: list(rows, hasMore),
      review: list([]),
    },
  });
const failing = (status: number, headers = {}): Answer => ({
  body: {},
  headers,
  status,
});
const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10:00:00Z`;
const row = (iid: number, day: number) => mrNode(iid, { updatedAt: at(day) });

test("what a GitLab owes of a page on which it failed comes when that page is asked for again", async () => {
  let isDown = false;
  // Two of home's rows are newer than work's only one, and one is older.
  const home = [15, 14, 13, 12, 10].map((day, index) => ({
    at: Date.parse(at(day)),
    node: row(index + 1, day),
  }));
  const until = Schema.decodeUnknownOption(
    Schema.Struct({ updatedBefore: Schema.String })
  );
  const there = engine({
    answer: (sent) => {
      if (sent.account === "work") {
        return mine([row(9, 11)]);
      }
      if (isDown) {
        return failing(503);
      }
      const asked = Option.getOrUndefined(until(questionOf(sent).variables));
      const before = Date.parse(asked?.updatedBefore ?? at(31));
      return mine(
        home.flatMap(({ at: time, node }) => (time < before ? [node] : []))
      );
    },
  });
  const read = async (cursor: string | undefined, limit = 2) => {
    const { items, next, problems } = await there.run(
      call(listItems, {
        ...MINE,
        limit,
        ...(cursor !== undefined && { cursor }),
      })
    );
    return {
      keys: items.map(({ key }) => key),
      next,
      said: problems.map(({ account, code }) => [account, code]),
    };
  };
  const first = await read(undefined);
  assert.deepEqual(first.keys, ["1", "2"]);
  isDown = true;
  const second = await read(first.next, 10);
  assert.deepEqual(second, {
    keys: ["9"],
    next: first.next,
    said: [["home", "unavailable"]],
  });
  isDown = false;
  const again = await read(second.next, 10);
  // The other's row once more, and all that was owed.
  assert.deepEqual(again, {
    keys: ["3", "4", "9", "5"],
    next: undefined,
    said: [],
  });
});

test("a list that another account gave whole is at its end, though one fails", async () => {
  let isDown = false;
  const there = engine({
    accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
    answer: ({ account }) =>
      account === "home" && isDown
        ? failing(503)
        : data({
            projects: {
              nodes: [
                {
                  all: list([row(1, 15), row(2, 14)]),
                  fullPath: "acme/shop",
                },
              ],
            },
          }),
  });
  const ask = async (cursor?: string) =>
    await there.run(
      call(listItems, {
        ...MINE,
        limit: 1,
        places: ["acme/shop"],
        ...(cursor !== undefined && { cursor }),
      })
    );
  const first = await ask();
  isDown = true;
  const last = await ask(first.next);
  assert.deepEqual(
    last.items.map(({ key }) => key),
    ["2"]
  );
  assert.deepEqual([last.next, last.problems.length], [undefined, 1]);
});

test("of mine each account has a list of its own, and what one owes stays owed", async () => {
  let isDown = false;
  const there = engine({
    accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
    answer: ({ account }) => {
      if (account === "home" && isDown) {
        return failing(503);
      }
      const rows = account === "home" ? [row(1, 15), row(2, 12)] : [row(9, 13)];
      return data({
        projects: {
          nodes: [
            {
              assignee: list([]),
              author: list(rows),
              fullPath: "acme/shop",
              review: list([]),
            },
          ],
        },
      });
    },
  });
  const ask = async (cursor?: string) =>
    await there.run(
      call(listItems, {
        ...MINE,
        limit: 1,
        mine: "any",
        places: ["acme/shop"],
        ...(cursor !== undefined && { cursor }),
      })
    );
  const first = await ask();
  isDown = true;
  const second = await ask(first.next);
  assert.deepEqual(
    second.items.map(({ key }) => key),
    ["9"]
  );
  assert.ok(second.next !== undefined && second.next === first.next);
});

test("one that may not be asked at all is no reason to go on", async () => {
  const there = engine({
    answer: ({ account }) =>
      account === "work" ? mine([row(9, 11)]) : failing(403),
  });
  const answer = await there.run(call(listItems, MINE));
  assert.equal(answer.next, undefined);
});

test("two GitLabs that give an older answer each say why", async () => {
  let isDown = false;
  const there = engine({
    answer: ({ account }) => {
      if (!isDown) {
        return mine([row(account === "home" ? 1 : 2, 10)]);
      }
      return account === "home"
        ? failing(503)
        : failing(429, { "retry-after": "300" });
    },
  });
  await there.run(call(listItems, MINE));
  isDown = true;
  const answer = await there.run(call(listItems, { ...MINE, fresh: true }));
  assert.equal(answer.items.length, 2);
  assert.equal(answer.late?.problem.code, "unavailable");
  assert.deepEqual(
    answer.problems.map(({ account, code }) => [account, code]),
    [["work", "rate_limited"]]
  );
});

test("names of a GitLab that hangs cost its 20 seconds once, and the other's are there", async () => {
  const there = engine({
    accounts: () => [
      as("home", "gitlab.com"),
      as("second", "gitlab.com"),
      as("work", "git.example.com"),
    ],
    answer: ({ account }) =>
      account === "work" ? ok([{ ...person("bob"), id: 2 }]) : "hangs",
    withClock: true,
  });
  const asked = there.run(
    call(itemChoices, {
      field: "assignee",
      kind: "issue",
      places: ["gitlab.com/acme/shop", "git.example.com/acme/shop"],
    })
  );
  await there.later(22);
  const answer = await asked;
  assert.deepEqual(
    answer.choices.map(({ id }) => id),
    ["bob"]
  );
  assert.deepEqual(
    answer.problems.map(({ code }) => code),
    ["timeout"]
  );
  assert.ok(!there.sent.some(({ account }) => account === "second"));
});

test("ten projects on a GitLab that hangs cost 20 seconds in all", async () => {
  const there = engine({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => "hangs",
    withClock: true,
  });
  let isAnswered = false;
  const asked = there
    .run(
      call(itemChoices, {
        field: "label",
        kind: "issue",
        places: Array.from({ length: 10 }, (_, index) => `acme/shop${index}`),
      })
    )
    .finally(() => {
      isAnswered = true;
    });
  await there.later(22);
  assert.equal(isAnswered, true);
  const { problems } = await asked;
  assert.deepEqual([...new Set(problems.map(({ code }) => code))], ["timeout"]);
});

test("names come from the next account when the first has to wait or fails", async () => {
  for (const status of [429, 503]) {
    const there = engine({
      accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
      answer: ({ account }) =>
        account === "second"
          ? ok([{ ...person("bob"), id: 2 }])
          : failing(status),
    });
    // oxlint-disable-next-line no-await-in-loop -- each on a worker of its own, one after another.
    const answer = await there.run(
      call(itemChoices, {
        field: "assignee",
        kind: "issue",
        places: ["acme/shop"],
      })
    );
    assert.deepEqual(
      [answer.choices.map(({ id }) => id), answer.problems],
      [["bob"], []]
    );
  }
});

test("when nobody gives the names, what may pass is said and not that one is not shown them", async () => {
  const there = engine({
    accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
    answer: ({ account }) => failing(account === "home" ? 404 : 503),
  });
  const answer = await there.run(
    call(itemChoices, {
      field: "assignee",
      kind: "issue",
      places: ["acme/shop"],
    })
  );
  assert.deepEqual(
    answer.problems.map(({ account, code }) => [account, code]),
    [["second", "unavailable"]]
  );
});

test("who is not shown a project leaves it to the next account", async () => {
  const there = engine({
    accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
    answer: ({ account }) =>
      account === "second" ? ok([{ ...person("bob"), id: 2 }]) : failing(404),
  });
  const answer = await there.run(
    call(itemChoices, {
      field: "assignee",
      kind: "issue",
      places: ["acme/shop"],
    })
  );
  assert.deepEqual(
    [answer.choices.map(({ id }) => id), answer.problems],
    [["bob"], []]
  );
});
