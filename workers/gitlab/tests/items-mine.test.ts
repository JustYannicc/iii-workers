// What concerns the account, together with a filter for a person: only lists that can hold such items are
// asked for, and none of them is asked for the account in place of whom the filter names.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { listItems } from "../src/contracts.ts";
import type { ListInput } from "../src/contracts/items.ts";
import { as, data, list, nodes, questionOf, world } from "./items-world.ts";

const NONE = list([]);
const LISTS = { all: NONE, assignee: NONE, author: NONE, review: NONE };
const bobs = {
  ...as("bobs", "gitlab.com"),
  identity: { id: "8", name: "bob" },
};

/** What is asked of GitLab for it, by account: the lists, and the variables that name somebody. */
const askedFor = async (
  input: ListInput,
  accounts = [as("home", "gitlab.com")]
) => {
  const { run, sent } = world(
    () =>
      data({
        ...LISTS,
        currentUser: LISTS,
        projects: nodes({ ...LISTS, fullPath: "acme/shop" }),
      }),
    accounts
  );
  const result = await run(call(listItems, input));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.problems, []);
  return {
    asked: sent.map((one) => {
      const { query, variables } = questionOf(one);
      return {
        account: one.account,
        lists: [...query.matchAll(/(?<name>\w+): \w+\(/gu)].flatMap(
          ({ groups: { name = "" } = {} }) =>
            Object.hasOwn(LISTS, name) ? [name] : []
        ),
        people: Object.fromEntries(
          Object.entries(variables).filter(([name]) => name.includes("sername"))
        ),
      };
    }),
    unsupported: result.success.unsupported,
  };
};
const BOB = { author: "bob" };

test("issues that concern the account, by somebody else: those assigned to it, and none it opened", async () => {
  const { asked } = await askedFor({
    filters: BOB,
    kind: "issue",
    mine: "any",
  });
  assert.deepEqual(asked, [
    {
      account: "home",
      lists: ["assignee"],
      people: { assigneeUsernames: ["ada"], authorUsername: "bob" },
    },
  ]);
});

test("the same for merge requests, over all of GitLab and in one project", async () => {
  const all = await askedFor({ filters: BOB, kind: "pull_request" });
  assert.deepEqual(all.asked, [
    {
      account: "home",
      lists: ["assignee", "review"],
      people: { authorUsername: "bob" },
    },
  ]);
  const shop = await askedFor({
    filters: { reviewer: "bob" },
    kind: "pull_request",
    mine: "any",
    places: ["acme/shop"],
  });
  assert.deepEqual(shop.asked, [
    {
      account: "home",
      lists: ["author", "assignee"],
      people: {
        assignee_assigneeUsernames: ["ada"],
        author_authorUsername: "ada",
        reviewerUsername: "bob",
      },
    },
  ]);
});

test("where no list is left the filter is said to be unsupported, and GitLab is asked nothing", async () => {
  const one = await askedFor({
    filters: BOB,
    kind: "pull_request",
    mine: "author",
    places: ["acme/shop"],
  });
  assert.deepEqual(one, { asked: [], unsupported: ["author"] });
  const both = await askedFor({
    filters: { assignee: "eve", author: "bob" },
    kind: "issue",
  });
  assert.deepEqual(both, { asked: [], unsupported: ["author", "assignee"] });
});

test("a filter for the account itself takes no list away, and is not sent to the one that is its own", async () => {
  const { asked } = await askedFor({
    filters: { author: "Ada" },
    kind: "pull_request",
  });
  assert.deepEqual(asked, [
    {
      account: "home",
      lists: ["author", "assignee", "review"],
      people: { assignee_authorUsername: "Ada", review_authorUsername: "Ada" },
    },
  ]);
});

test("of two accounts only the one it can be true of is asked", async () => {
  const { asked, unsupported } = await askedFor(
    { filters: BOB, kind: "pull_request", mine: "author" },
    [as("home", "gitlab.com"), bobs]
  );
  assert.deepEqual(
    asked.map(({ account, lists }) => [account, lists]),
    [["bobs", ["author"]]]
  );
  assert.deepEqual(unsupported, []);
});
