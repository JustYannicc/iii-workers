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
  /** By account: Jira fails on the question of a page's list, and on no look. */
  isListDown: (account: string) => boolean;
}

/** One issue on one site, whole. */
const world = (
  observers: readonly ChangeArgs[] = [],
  accounts: readonly string[] = ["home"]
) => {
  const shop = issue("SHOP-1");
  const now: Now = { instead: undefined, isListDown: () => false };
  const comments: Schema.Json[] = [];
  const site = new JiraSite([shop]);
  const made = observed({
    accounts: Object.fromEntries(
      accounts.map((name) => [name, { hosts: [HOME] }] as const)
    ),
    instead: ({ account = "home", body }, { host, rest }) => {
      if (host === "") {
        return;
      }
      if (now.instead !== undefined) {
        return now.instead;
      }
      // Only a page's list wants to know what an issue is called.
      const isList =
        rest === "/search/jql" && JSON.stringify(body).includes("summary");
      if (isList && now.isListDown(account)) {
        return { body: {}, status: 503 };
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
    sites: { [HOME]: site },
  });
  return {
    ...made,
    comments,
    jira: now,
    list: async () =>
      await made.run(call(listItems, { kind: "issue", places: ["SHOP"] })),
    read: async () => await made.run(call(readItem, { id: ID })),
    shop,
    site,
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

test("while Jira says to wait it is asked nothing, and its pages are told once then and once after", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.jira.instead = BUSY;
  await there.later(70);
  there.take();
  assert.deepEqual(there.told(), [{ ...NEWS, places: [LOWER] }]);
  const { late } = await there.read();
  assert.equal(late?.problem.code, "rate_limited");
  await there.later(500);
  assert.deepEqual(there.take(), []);
  assert.deepEqual(there.told(), []);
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

test("when Jira stops answering for a list that is told once, and once more when it is back", async () => {
  const there = world([{ places: [SHOP] }]);
  await there.list();
  await there.later(10);
  there.jira.instead = { body: {}, status: 503 };
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
  const { items, late } = await there.list();
  assert.equal(items.length, 1);
  assert.equal(late?.problem.code, "unavailable");
  await there.later(600);
  assert.deepEqual(there.told(), []);
  there.jira.instead = undefined;
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
  const afterwards = await there.list();
  assert.equal(afterwards.late, undefined);
});

test("a list read before the search knows of a change is told of once it does, also of what left it", async () => {
  const there = world([{ places: [SHOP] }]);
  there.site.issues.push(issue("SHOP-2"));
  await there.later(10);
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  await there.later(1);
  assert.deepEqual(there.told(), [{ ...NEWS, by: "worker" }]);
  // It was deleted, and the search still has it.
  const early = await there.list();
  assert.equal(early.items.length, 2);
  there.site.issues.splice(0, 1);
  await there.later(68);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
  const settled = await there.list();
  assert.equal(settled.items.length, 1);
  await there.later(300);
  assert.deepEqual(there.told(), []);
});

test("what an open issue's own look finds makes the list old, until the search is taken to know it", async () => {
  const there = world([{ ids: [ID], places: [SHOP] }]);
  await there.later(6);
  await there.read();
  await there.list();
  there.shop.fields.summary = "Wet";
  await there.later(70);
  assert.deepEqual(there.told(), [{ ...NEWS, places: [LOWER] }]);
  there.take();
  await there.read();
  assert.deepEqual(there.take(), []);
  const { items } = await there.list();
  assert.equal(items[0]?.title, "Wet");
  await there.later(68);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
});

test("a look that comes sooner after a change from here does not put the next one off", async () => {
  const there = world([{ places: [SHOP] }]);
  await there.later(115);
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  // Two minutes after the first look, and the search does not know it yet.
  await there.later(20);
  assert.deepEqual(there.told(), [{ ...NEWS, by: "worker" }]);
  there.shop.fields.updated = minute(1, 55);
  await there.later(50);
  assert.deepEqual(there.told(), [NEWS]);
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

test("a list whose own question fails after a change from here is told of ever less often too", async () => {
  const there = world([{ places: [SHOP] }]);
  await there.list();
  await there.later(10);
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  await there.later(1);
  there.told();
  there.jira.isListDown = () => true;
  await there.list();
  let told = 0;
  for (let round = 0; round < 90; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await there.later(20);
    const { length } = there.told();
    told += length;
    if (length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await there.list();
    }
  }
  // In half an hour, and not at each of 15 looks.
  assert.ok(told >= 2 && told <= 5, String(told));
});

test("a list read too early is told of a minute later, however busy the site is", async () => {
  const there = world([{ places: [SHOP] }]);
  there.site.issues.push(issue("SHOP-2"));
  await there.later(10);
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  await there.later(1);
  const early = await there.list();
  assert.equal(early.items.length, 2);
  there.site.issues.splice(0, 1);
  there.told();
  const rounds: number[] = [];
  for (let round = 1; round <= 4; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await there.later(35);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.run(tell({ by: "worker", host: HOME, issues: ["TILL-1"] }));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.later(1);
    if (there.told().some(({ items }) => items.length === 0)) {
      rounds.push(round);
    }
    // Another window reads it too, each time too early for the newest change.
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.list();
  }
  // A minute after the first of them, and a minute after the first one since then.
  assert.deepEqual(rounds, [2, 4]);
});

test("a page is told that a second account answers again, though the first one sees the project", async () => {
  const there = world([{ places: [SHOP] }], ["home", "work"]);
  const read = async () =>
    await there.run(
      call(listItems, { kind: "issue", mine: "any", places: ["SHOP"] })
    );
  there.jira.isListDown = (account) => account === "work";
  const { problems } = await read();
  assert.deepEqual(
    problems.map(({ account, code }) => [account, code]),
    [["work", "unavailable"]]
  );
  there.jira.isListDown = () => false;
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), [{ ...NEWS, items: [] }]);
});
