// The worker has the clock, so that no page needs one: an open merge request and the lists are looked at
// while somebody observes them, and what that costs GitLab is counted.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems, readItem } from "../src/contracts.ts";
import { ChangeArgs } from "../src/contracts/items-change.ts";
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
  instead: Answer | undefined;
  mr: Fields;
  observers: readonly ChangeArgs[];
  /** What the list by the time of the last change has. */
  updated: readonly Fields[];
}

/** One merge request on one GitLab. */
const world = (observers: readonly ChangeArgs[] = []) => {
  const now: Now = { instead: undefined, mr: {}, observers, updated: [] };
  const answer = (sent: Sent): Answer => {
    if (now.instead !== undefined) {
      return now.instead;
    }
    if (sent.path !== "/api/graphql") {
      if (sent.path.endsWith("/acme%2Fshop/merge_requests")) {
        return ok([...now.updated]);
      }
      return sent.path.endsWith("/projects/acme%2Fshop")
        ? ok({ ...project, namespace: { kind: "group" } })
        : ok([]);
    }
    const { query } = questionOf(sent);
    const mr = mrNode(12, now.mr);
    if (query.includes("discussions(")) {
      return data({
        project: { item: { discussions: { nodes: [], pageInfo: {} } } },
      });
    }
    if (query.includes("p0: project")) {
      return data({ p0: { mergeRequests: { nodes: [mr] } } });
    }
    return query.includes("projects(fullPaths")
      ? data({
          projects: { nodes: [{ all: list([mr]), fullPath: "acme/shop" }] },
        })
      : data({ project: { mergeRequest: mr } });
  };
  const made = changeEngine({
    accounts: () => [as("home", "gitlab.com")],
    answer,
    isRunning: true,
    observers: () => now.observers,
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

test("while GitLab says to wait it is asked nothing, and once it answers its pages are told, once", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.instead = BUSY;
  await there.later(70);
  there.sent.splice(0);
  await there.later(500);
  assert.deepEqual(there.sent, []);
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
