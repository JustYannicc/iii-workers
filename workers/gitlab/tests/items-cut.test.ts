// Several GitLabs of which one gives nothing just now: its rows can still be reached, each reason is said,
// and names to choose from come within the time of a call.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemChoices, listItems } from "../src/contracts.ts";
import type { ListInput } from "../src/contracts/items.ts";
import { ok } from "./fixtures.ts";
import { engine } from "./items-engine.ts";
import { as, data, list, mrNode, person } from "./items-world.ts";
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

test("a later page on which one GitLab fails is not the end, and the next goes on with its rows", async () => {
  let turn = 0;
  const there = engine({
    answer: ({ account }) => {
      if (account === "work") {
        return mine([row(9, 11)]);
      }
      turn += 1;
      if (turn === 1) {
        return mine([row(1, 15), row(2, 14)], true);
      }
      return turn === 2 ? failing(503) : mine([row(3, 10), row(4, 9)]);
    },
  });
  const read = async (cursor?: string) =>
    await there.run(
      call(listItems, {
        ...MINE,
        limit: 2,
        ...(cursor !== undefined && { cursor }),
      })
    );
  const first = await read();
  const second = await read(first.next);
  assert.deepEqual(
    second.items.map(({ key }) => key),
    ["9"]
  );
  assert.deepEqual(
    second.problems.map(({ account, code }) => [account, code]),
    [["home", "unavailable"]]
  );
  const third = await read(second.next);
  assert.deepEqual(
    third.items.map(({ key }) => key),
    ["3", "4"]
  );
  assert.equal(third.next, undefined);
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
