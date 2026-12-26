// How long an item may take, and what of it is read again: on a clock the test moves.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { readItem } from "../src/contracts.ts";
import { ok, project } from "./fixtures.ts";
import { engine } from "./items-engine.ts";
import { as, data, mrNode, questionOf } from "./items-world.ts";

const HOME = [as("home", "gitlab.com")];
const ID = "pull_request:gitlab.com/acme/shop#12";
const item = (sent: Sent): Answer => {
  if (sent.path !== "/api/graphql") {
    return sent.path.endsWith("/projects/acme%2Fshop") ? ok(project) : ok([]);
  }
  return questionOf(sent).query.includes("discussions(")
    ? data({ project: { item: { discussions: { nodes: [], pageInfo: {} } } } })
    : data({ project: { mergeRequest: mrNode(12, { state: "merged" }) } });
};

const readWithout = async (end: string) => {
  const there = engine({
    accounts: () => HOME,
    answer: (sent) => (sent.path.endsWith(end) ? "hangs" : item(sent)),
    withClock: true,
  });
  const asked = there.run(call(readItem, { id: ID }));
  await there.later(9);
  return await asked;
};

test("a part of an item that hangs is missing, and the item is there", async () => {
  const { unread } = await readWithout("/closes_issues");
  assert.deepEqual(unread, ["ties"]);
  const { problems } = await readWithout("/projects/acme%2Fshop");
  assert.deepEqual(
    problems.map(({ code, place }) => [code, place]),
    [["timeout", "acme/shop"]]
  );
});

test("whoever goes back in a conversation after a minute has the item read no second time", async () => {
  const there = engine({
    accounts: () => HOME,
    answer: item,
    withClock: true,
  });
  await there.run(call(readItem, { id: ID }));
  await there.later(60);
  const before = there.sent.length;
  await there.run(call(readItem, { before: "older", id: ID }));
  assert.equal(there.sent.length - before, 1);
});
