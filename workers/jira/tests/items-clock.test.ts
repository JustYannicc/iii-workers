// The worker has the clock, so that no page needs one: an open issue and the lists are looked at while
// somebody observes them, and what that costs Jira is counted.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems, readItem } from "../src/contracts.ts";
import { ChangeArgs } from "../src/contracts/items-change.ts";
import { tell } from "../src/items/news.ts";
import { A_ROUND, observed, SHOP } from "./items-observed.ts";
import { HOME, issue, JiraSite, minute, ok } from "./items-world.ts";

const ID = `issue:${HOME}/shop#shop-1`;
const NEWS = { by: "service", items: [ID], places: [SHOP] };
const LOWER = { ...SHOP, scope: "shop" };
const BUSY: Answer = {
  body: {},
  headers: { "retry-after": "600" },
  status: 429,
};

interface Now {
  /** In place of what Jira answers. */
  instead: Answer | undefined;
}

/** One issue on one site, whole. */
const world = (observers: readonly ChangeArgs[] = []) => {
  const shop = issue("SHOP-1");
  const now: Now = { instead: undefined };
  const comments: Schema.Json[] = [];
  const made = observed({
    instead: (_, { host, rest }) => {
      if (host === "") {
        return;
      }
      if (now.instead !== undefined) {
        return now.instead;
      }
      if (/^\/issue\/[^/]+$/u.test(rest)) {
        const { fields, id, key } = shop;
        return ok({ editmeta: { fields: {} }, fields, id, key });
      }
      return new Map<string, Answer>([
        ["/comment", ok({ comments, total: comments.length })],
        ["/mypermissions", ok({ permissions: {} })],
        ["/remotelink", ok([])],
        ["/transitions", ok({ transitions: [] })],
      ]).get(rest.slice(rest.lastIndexOf("/")));
    },
    observers,
    sites: { [HOME]: new JiraSite([shop]) },
  });
  return {
    ...made,
    comments,
    jira: now,
    list: async () =>
      await made.run(call(listItems, { kind: "issue", places: ["SHOP"] })),
    read: async () => await made.run(call(readItem, { id: ID })),
    shop,
  };
};

test("a comment is told to whoever has the issue open, and no list is asked for", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.comments.push({
    body: { content: [], type: "doc", version: 1 },
    created: minute(0),
    id: "100",
    updated: minute(0),
  });
  await there.later(70);
  assert.deepEqual(there.told(), [{ ...NEWS, places: [LOWER] }]);
  assert.equal(
    there.take().some(({ path }) => path.endsWith("/search/jql")),
    false
  );
});

test("an hour with an issue open and nothing happening is 300 requests for any number of windows", async () => {
  const there = world([{ ids: [ID] }, { ids: [ID] }]);
  await there.read();
  there.take();
  await there.later(3600);
  assert.equal(there.take().length, 300);
  assert.deepEqual(there.told(), []);
  // Nobody looks any more.
  there.now.observers = [];
  await there.later(1);
  there.take();
  await there.later(600);
  assert.deepEqual(there.take(), []);
});

test("while Jira says to wait it is asked nothing, and once it answers its pages are told, once", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.jira.instead = BUSY;
  await there.later(70);
  there.take();
  await there.later(500);
  assert.deepEqual(there.take(), []);
  there.jira.instead = undefined;
  await there.later(300);
  assert.deepEqual(there.told(), [{ ...NEWS, places: [LOWER] }]);
});

test("an hour with a list open and nothing happening is 30 requests at most", async () => {
  const there = world([{ places: [SHOP] }]);
  await there.list();
  await there.later(6);
  there.take();
  await there.later(3600);
  const { length } = there.take();
  assert.ok(length <= 30 && length >= 28, String(length));
  assert.deepEqual(there.told(), []);
});

test("what changed between a page's list and the first look is told", async () => {
  const there = world();
  await there.list();
  await there.later(20);
  there.shop.fields.updated = minute(0, 10);
  there.now.observers = [{ places: [SHOP] }];
  await there.later(10);
  assert.deepEqual(there.told(), [NEWS]);
});

test("after a change from here the site is looked at as soon as its search is taken to know it", async () => {
  const there = world([{ places: [SHOP] }]);
  await there.later(10);
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  await there.later(1);
  assert.deepEqual(there.told(), [{ ...NEWS, by: "worker" }]);
  there.shop.fields.updated = minute(0, 10);
  await there.later(68);
  assert.deepEqual(there.told(), [NEWS]);
});

test("a list that Jira gave no answer for is told of once it does", async () => {
  const there = world([{ places: [SHOP] }]);
  there.jira.instead = { body: {}, status: 503 };
  const { problems } = await there.list();
  assert.equal(problems[0]?.code, "unavailable");
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), []);
  there.jira.instead = undefined;
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
});

test("the worker says that it looks at both, and takes no id that is none of its own", async () => {
  const there = world();
  const { watches } = await there.run(call(itemSources, {}));
  assert.deepEqual(watches, ["item", "list"]);
  const isTaken = Schema.is(ChangeArgs);
  assert.equal(isTaken({ ids: [ID] }), true);
  for (const id of ["SHOP-1", `pull_request:${HOME}/shop#1`, `${ID}x`]) {
    assert.equal(isTaken({ ids: [id] }), false, id);
  }
});
