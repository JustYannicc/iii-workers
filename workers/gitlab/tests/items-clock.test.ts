// The worker has the clock, so that no page needs one: an open merge request and the lists are looked at
// while somebody observes them, and what that costs GitLab is counted.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems, readItem } from "../src/contracts.ts";
import { ChangeArgs } from "../src/contracts/items-change.ts";
import { tell } from "../src/items/news.ts";
import { changeEngine } from "./change-engine.ts";
import { ok, project } from "./fixtures.ts";
import { as, data, list, mrNode, questionOf } from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const SHOP = { host: "gitlab.com", scope: "acme/shop" };
const ID = "pull_request:gitlab.com/acme/shop#12";
const LISTS = [{ kinds: ["pull_request"], places: [SHOP] }] as const;
const BUSY: Answer = {
  body: {},
  headers: { "retry-after": "600" },
  status: 429,
};

interface Now {
  /** What GitLab says of its limit. */
  headers: Record<string, string> | undefined;
  instead: Answer | undefined;
  /** GitLab fails on the question of a page's list, and on nothing else. */
  isListDown: boolean;
  isSignedIn: boolean;
  mr: Fields;
  observers: readonly ChangeArgs[];
  /** What the list by the time of the last change has. */
  updated: readonly (Fields & { readonly updated_at: string })[];
}

/** One merge request on one GitLab. */
const world = (observers: readonly ChangeArgs[] = [], takes = 0) => {
  const now: Now = {
    headers: undefined,
    instead: undefined,
    isListDown: false,
    isSignedIn: true,
    mr: {},
    observers,
    updated: [],
  };
  const said = (value: Fields) => data(value, now.headers);
  const answer = (sent: Sent): Answer => {
    if (now.instead !== undefined) {
      return now.instead;
    }
    if (sent.path !== "/api/graphql") {
      if (sent.path.endsWith("/acme%2Fshop/merge_requests")) {
        // As GitLab: only what was updated since, that time included.
        const after = sent.query?.updated_after ?? "";
        return ok(now.updated.filter(({ updated_at }) => updated_at >= after));
      }
      if (/\/projects\/\d+$/u.test(sent.path)) {
        return ok({ path_with_namespace: "acme/till" });
      }
      return sent.path.endsWith("/projects/acme%2Fshop")
        ? ok({ ...project, namespace: { kind: "group" } })
        : ok([]);
    }
    const { query } = questionOf(sent);
    if (now.isListDown && query.includes("projects(fullPaths")) {
      return { body: {}, status: 503 };
    }
    const mr = mrNode(12, now.mr);
    if (query.includes("discussions(")) {
      return said({
        project: { item: { discussions: { nodes: [], pageInfo: {} } } },
      });
    }
    if (query.includes("p0: project")) {
      return said({ p0: { mergeRequests: { nodes: [mr] } } });
    }
    return query.includes("projects(fullPaths")
      ? said({
          projects: { nodes: [{ all: list([mr]), fullPath: "acme/shop" }] },
        })
      : said({ project: { mergeRequest: mr } });
  };
  const made = changeEngine({
    accounts: () => [
      as("home", "gitlab.com", now.isSignedIn ? "connected" : "needs_sign_in"),
    ],
    answer,
    isRunning: true,
    observers: () => now.observers,
    takes,
    withClock: true,
  });
  return {
    ...made,
    list: async () =>
      await made.run(
        call(listItems, { kind: "pull_request", places: ["acme/shop"] })
      ),
    now,
    read: async () => await made.run(call(readItem, { id: ID })),
    told: () => made.raised.splice(0).map(({ by, items }) => ({ by, items })),
  };
};
const NEWS = { by: "service", items: [ID] };
const pipeline = (status: string) => ({
  headPipeline: {
    jobs: { count: 1, nodes: [{ allowFailure: false, status }] },
    status,
  },
});

test("a pipeline that finishes is told to whoever has the merge request open, and no list is asked for", async () => {
  const there = world([{ ids: [ID] }]);
  there.now.mr = pipeline("RUNNING");
  const { refresh_after_ms } = await there.read();
  assert.equal(refresh_after_ms, 30_000);
  there.now.mr = pipeline("SUCCESS");
  await there.later(40);
  assert.deepEqual(there.told(), [NEWS]);
  assert.equal(
    there.sent.some(({ path }) => path.endsWith("/merge_requests")),
    false
  );
});

test("an hour with a merge request open and nothing happening is 492 requests for any number of windows", async () => {
  const there = world([{ ids: [ID] }, { ids: [ID] }]);
  await there.read();
  there.sent.splice(0);
  await there.later(3600);
  // Eight for each of 60 reads, and the project itself every five minutes.
  assert.equal(there.sent.length, 492);
  assert.deepEqual(there.told(), []);
  // Nobody looks any more.
  there.now.observers = [];
  await there.later(1);
  there.sent.splice(0);
  await there.later(600);
  assert.deepEqual(there.sent, []);
});

test("while GitLab says to wait it is asked nothing, and its pages are told once then and once after", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.instead = BUSY;
  await there.later(70);
  there.sent.splice(0);
  assert.deepEqual(there.told(), [NEWS]);
  const { late } = await there.read();
  assert.equal(late?.problem.code, "rate_limited");
  await there.later(500);
  assert.deepEqual(there.sent, []);
  assert.deepEqual(there.told(), []);
  there.now.instead = undefined;
  await there.later(300);
  assert.deepEqual(there.told(), [NEWS]);
});

test("a pipeline that finishes or runs again on a list is told, though no merge request was updated", async () => {
  const there = world(LISTS);
  there.now.mr = pipeline("RUNNING");
  await there.list();
  await there.later(10);
  for (const status of ["SUCCESS", "RUNNING", "FAILED"]) {
    there.now.mr = pipeline(status);
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await there.later(130);
    assert.deepEqual(there.told(), [NEWS], status);
    // What was read before is old by then.
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { items } = await there.list();
    assert.equal(items[0]?.checks?.running, status === "RUNNING" ? 1 : 0);
  }
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("GitLab working out whether it can be merged is no news", async () => {
  const there = world(LISTS);
  await there.list();
  await there.later(10);
  there.now.mr = { detailedMergeStatus: "CHECKING" };
  await there.later(130);
  there.now.mr = {};
  await there.later(130);
  assert.deepEqual(there.told(), []);
  there.now.mr = { detailedMergeStatus: "CONFLICT" };
  await there.later(130);
  assert.deepEqual(there.told(), [NEWS]);
});

test("a list that was read while it was not known is told once it is, also when it is as before", async () => {
  const there = world(LISTS);
  await there.list();
  await there.later(10);
  there.now.mr = { detailedMergeStatus: "CHECKING" };
  await there.later(130);
  const { items } = await there.list();
  assert.equal(items[0]?.merge?.state, "unknown");
  await there.later(130);
  assert.deepEqual(there.told(), []);
  there.now.mr = {};
  await there.later(130);
  assert.deepEqual(there.told(), [NEWS]);
  const known = await there.list();
  assert.equal(known.items[0]?.merge?.state, "ready");
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("a list opened again much later is compared with how it is then", async () => {
  const there = world(LISTS);
  await there.list();
  await there.later(10);
  there.now.observers = [];
  await there.later(600);
  there.now.mr = pipeline("SUCCESS");
  await there.list();
  there.now.observers = LISTS;
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("an hour with a list open and nothing happening is 60 requests, two for each look", async () => {
  const there = world(LISTS);
  await there.list();
  await there.later(6);
  there.sent.splice(0);
  await there.later(3600);
  assert.ok(there.sent.length <= 60, String(there.sent.length));
  assert.ok(there.sent.length >= 56, String(there.sent.length));
  assert.deepEqual(there.told(), []);
});

test("what changed between a page's list and the first look is told", async () => {
  const there = world();
  await there.list();
  await there.later(20);
  there.now.updated = [
    {
      id: 1012,
      iid: 12,
      state: "opened",
      updated_at: "2026-12-20T10:00:10.000Z",
    },
  ];
  there.now.observers = LISTS;
  await there.later(10);
  assert.deepEqual(there.told(), [NEWS]);
});

test("a list that GitLab gave no answer for is told of once it does", async () => {
  const there = world(LISTS);
  there.now.instead = { body: {}, status: 503 };
  const { problems } = await there.list();
  assert.equal(problems[0]?.code, "unavailable");
  await there.later(130);
  assert.deepEqual(there.told(), []);
  there.now.instead = undefined;
  await there.later(130);
  assert.deepEqual(there.told(), [{ by: "service", items: [] }]);
});

test("when GitLab stops answering for a list that is told once, and once more when it is back", async () => {
  const there = world(LISTS);
  await there.list();
  await there.later(10);
  there.now.instead = { body: {}, status: 503 };
  await there.later(130);
  assert.deepEqual(there.told(), [{ by: "service", items: [] }]);
  // However new the last one was, the page is given it as an older one.
  const { items, late } = await there.list();
  assert.equal(items.length, 1);
  assert.equal(late?.problem.code, "unavailable");
  await there.later(600);
  assert.deepEqual(there.told(), []);
  there.now.instead = undefined;
  await there.later(130);
  assert.deepEqual(there.told(), [{ by: "service", items: [] }]);
  const afterwards = await there.list();
  assert.equal(afterwards.late, undefined);
});

test("the last tenth of a limit: its pages are told, read what is there, and GitLab is asked nothing", async () => {
  const there = world();
  // For half an hour.
  there.now.headers = {
    "ratelimit-observed": "1990",
    "ratelimit-remaining": "10",
    "ratelimit-reset": String(Date.parse("2026-12-20T10:30:00.000Z") / 1000),
  };
  await there.list();
  await there.read();
  there.sent.splice(0);
  there.now.observers = [...LISTS, { ids: [ID] }];
  /** What a page does, and how often it was told. */
  const follow = async (rounds: number) => {
    let told = 0;
    for (let round = 0; round < rounds; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another.
      await there.later(5);
      const { length } = there.told();
      told += length;
      if (length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await there.list();
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await there.read();
      }
    }
    return told;
  };
  // One for the list and one for the item.
  assert.equal(await follow(300), 2);
  assert.deepEqual(there.sent, []);
  const lowList = await there.list();
  assert.equal(lowList.late?.problem.code, "rate_limited");
  const lowItem = await there.read();
  assert.equal(lowItem.late?.problem.code, "rate_limited");
  there.now.headers = undefined;
  assert.equal(await follow(120), 2);
  const newList = await there.list();
  assert.equal(newList.late, undefined);
  const newItem = await there.read();
  assert.equal(newItem.late, undefined);
});

test("what an open merge request's own look finds makes the list old, and not what it has just read", async () => {
  const there = world([{ ids: [ID] }]);
  there.now.mr = pipeline("RUNNING");
  await there.list();
  await there.read();
  there.now.mr = pipeline("SUCCESS");
  await there.later(40);
  assert.deepEqual(there.told(), [NEWS]);
  there.sent.splice(0);
  const { item } = await there.read();
  assert.equal(item.checks?.running, 0);
  assert.deepEqual(there.sent, []);
  const { items } = await there.list();
  assert.equal(items[0]?.checks?.running, 0);
});

test("GitLab working out whether an open merge request can go in is no news, but what it then is", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.mr = { detailedMergeStatus: "CHECKING" };
  await there.later(100);
  there.now.mr = {};
  await there.later(100);
  assert.deepEqual(there.told(), []);
  there.now.mr = { detailedMergeStatus: "CHECKING" };
  await there.later(100);
  there.now.mr = { detailedMergeStatus: "CONFLICT" };
  await there.later(40);
  assert.deepEqual(there.told(), [NEWS]);
});

test("a page that shows that it is not known is told once it is, also when it is as before", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.mr = { detailedMergeStatus: "CHECKING" };
  await there.later(70);
  const { item } = await there.read();
  assert.equal(item.merge?.state, "unknown");
  await there.later(70);
  assert.deepEqual(there.told(), []);
  there.now.mr = {};
  await there.later(40);
  assert.deepEqual(there.told(), [NEWS]);
  const known = await there.read();
  assert.equal(known.item.merge?.state, "ready");
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("a list whose own question goes on failing is told of ever less often while the look works", async () => {
  const there = world(LISTS);
  there.now.isListDown = true;
  await there.list();
  let told = 0;
  for (let round = 0; round < 180; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await there.later(20);
    const { length } = there.told();
    told += length;
    if (length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await there.list();
    }
  }
  // Within the hour, and not at each of 30 looks.
  assert.ok(told >= 4 && told <= 6, String(told));
  there.now.isListDown = false;
  await there.later(17 * 60);
  assert.deepEqual(there.told(), [{ by: "service", items: [] }]);
  const works = await there.list();
  assert.deepEqual(works.problems, []);
});

test("an answer from before a write is not given out after it, though it brought another change", async () => {
  // Each request takes a second, and a read some of them one after another.
  const there = world([{ ids: [ID] }], 1);
  const read = async () => {
    const reading = there.read();
    await there.later(15);
    return await reading;
  };
  there.now.mr = pipeline("RUNNING");
  await read();
  there.now.mr = pipeline("SUCCESS");
  there.sent.splice(0);
  // The worker's own look is under way, and somebody changes the title from here. Pages are told of one
  // change after another, so it takes a while until they are told of this one.
  for (let second = 0; second < 60 && there.sent.length === 0; second += 1) {
    // oxlint-disable-next-line no-await-in-loop -- until it begins.
    await there.later(1);
  }
  assert.ok(there.sent.length > 0);
  there.now.mr = { ...there.now.mr, title: "Mended" };
  const one = { by: "worker", iid: 12, kind: "pull_request" } as const;
  const others = Array.from({ length: 10 }, (_, index) => String(index + 1));
  for (const path of [...others, "acme/shop"]) {
    // oxlint-disable-next-line no-await-in-loop -- in this order.
    await there.run(tell({ ...one, project: path }));
  }
  await there.later(14);
  assert.ok(there.told().some(({ items }) => items.includes(ID)));
  const { item } = await read();
  assert.equal(item.title, "Mended");
});

test("a merge request that is merged is asked for again soon after an outage", async () => {
  const there = world([{ ids: [ID] }]);
  there.now.mr = { state: "merged" };
  await there.read();
  there.now.instead = { body: {}, status: 503 };
  await there.later(905);
  assert.deepEqual(there.told(), [NEWS]);
  there.now.instead = undefined;
  await there.later(70);
  assert.deepEqual(there.told(), [NEWS]);
});

test("once a person signed in again the pages with a list are told", async () => {
  const there = world(LISTS);
  there.now.isSignedIn = false;
  const { problems } = await there.list();
  assert.equal(problems[0]?.code, "not_signed_in");
  await there.later(70);
  assert.deepEqual(there.told(), []);
  there.now.isSignedIn = true;
  await there.later(70);
  assert.deepEqual(there.told(), [{ by: "service", items: [] }]);
});

test("the worker says that it looks at both, and takes no id that is none of its own", async () => {
  const there = world();
  const { watches } = await there.run(call(itemSources, {}));
  assert.deepEqual(watches, ["item", "list"]);
  const isTaken = Schema.is(ChangeArgs);
  assert.equal(isTaken({ ids: [ID] }), true);
  for (const id of ["acme/shop!12", "issue:gitlab.com/shop#7", `${ID}x`]) {
    assert.equal(isTaken({ ids: [id] }), false, id);
  }
});

test("whoever comes back to a list hours later begins with what is there then", async () => {
  const there = world(LISTS);
  await there.later(10);
  const others = [{ ...SHOP, scope: "acme/till" }];
  there.now.observers = [{ kinds: ["pull_request"], places: others }];
  await there.later(600);
  const change = { id: 1012, iid: 12, state: "opened" };
  there.now.updated = [{ ...change, updated_at: "2026-12-20T10:05:00.000Z" }];
  await there.later(600);
  there.told();
  // Its page reads the list with that change in it, and observes.
  await there.list();
  there.now.observers = LISTS;
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("projects nobody may see are asked for at their pace, and no more often than others", async () => {
  const places = Array.from({ length: 80 }, (_, index) => ({
    ...SHOP,
    scope: `acme/p${index}`,
  }));
  const there = world([{ kinds: ["pull_request"], places }]);
  there.now.instead = { body: {}, status: 404 };
  await there.later(60);
  there.sent.splice(0);
  await there.later(960);
  // Eighty in four minutes.
  assert.ok(there.sent.length <= 330, String(there.sent.length));
});
