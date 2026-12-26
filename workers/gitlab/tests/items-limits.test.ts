// How long a list may take, and how often it goes on: on a clock the test moves.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { listItems } from "../src/contracts.ts";
import { engine } from "./items-engine.ts";
import { as, data, list, mrNode, nodes } from "./items-world.ts";

const HOME = [as("home", "gitlab.com")];
const {
  sourceBranch: _,
  title: __,
  ...UNSHOWN
} = mrNode(1, { updatedAt: "2026-12-02T11:00:00Z" });

test("a list has one limit for all it asks: a part with nothing to show begins no second one", async () => {
  const there = engine({
    answer: ({ account }) =>
      account === "home"
        ? "hangs"
        : data({
            projects: nodes({
              all: list([UNSHOWN], true),
              fullPath: "acme/shop",
            }),
          }),
    withClock: true,
  });
  let isOver = false;
  const asked = there
    .run(
      call(listItems, {
        kind: "pull_request",
        places: ["gitlab.com/acme/shop", "git.example.com/acme/shop"],
      })
    )
    .finally(() => {
      isOver = true;
    });
  await there.later(22);
  assert.equal(isOver, true);
  const { problems } = await asked;
  assert.ok(problems.some(({ code }) => code === "timeout"));
  assert.equal(there.sent.length, 2);
});

test("after four parts with nothing to show the list says so, and ends", async () => {
  let turn = 0;
  const there = engine({
    accounts: () => HOME,
    answer: () => {
      turn += 1;
      const updatedAt = `2026-12-02T${String(20 - turn)}:00:00Z`;
      return data({
        currentUser: {
          assignee: list([]),
          author: list([{ ...UNSHOWN, id: `gid://${turn}`, updatedAt }], true),
          review: list([]),
        },
      });
    },
  });
  const answer = await there.run(call(listItems, { kind: "pull_request" }));
  assert.equal(there.sent.length, 4);
  assert.deepEqual(answer.items, []);
  assert.match(answer.problems.at(-1)?.message ?? "", /^Too many in a row/u);
});
