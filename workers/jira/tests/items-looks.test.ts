// The looks behind the event for pages: more changes than one answer holds, a request that fails on the way,
// a site that waits or hangs, and writes that name no key.
import assert from "node:assert/strict";

import { sitesLayer } from "atlassian";
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { itemsChanged, lookForItemChanges } from "../src/contracts.ts";
import { tell } from "../src/items/news.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { API, siteOf } from "../src/site.ts";
import { A_ROUND, observed, SHOP } from "./items-observed.ts";
import { HOME, issue, JiraSite, minute, ok } from "./items-world.ts";
import type { Issue } from "./items-world.ts";

const many = (length: number): Issue[] =>
  Array.from({ length }, (_, index) => issue(`SHOP-${index + 1}`));
const BUSY = { body: {}, headers: { "retry-after": "600" }, status: 429 };
const search = "/search/jql";

test("more changes than one answer holds are all told in one round", async () => {
  const all = many(40);
  const there = observed({
    observers: [{ places: [SHOP] }],
    sites: { [HOME]: new JiraSite(all) },
  });
  await there.later(1);
  for (const [index, one] of all.entries()) {
    one.fields.updated = minute(1, index);
  }
  await there.later(A_ROUND);
  const [told, ...others] = there.told();
  assert.equal(told?.items.length, 40);
  assert.deepEqual(others, []);
});

test("a part that fails takes nothing along that was found before it", async () => {
  const all = many(40);
  let searches = 0;
  const there = observed({
    // The first look, a part of the second, and then a failure.
    instead: (_, { rest }) => {
      searches += rest === search ? 1 : 0;
      return rest === search && searches === 3
        ? { body: {}, status: 503 }
        : undefined;
    },
    observers: [{ places: [SHOP] }],
    sites: { [HOME]: new JiraSite(all) },
  });
  await there.later(1);
  for (const [index, one] of all.entries()) {
    one.fields.updated = minute(1, index);
  }
  await there.later(A_ROUND);
  assert.equal(there.told().flatMap(({ items }) => items).length, 25);
  await there.later(A_ROUND);
  await there.later(A_ROUND);
  assert.equal(there.told().flatMap(({ items }) => items).length, 15);
});

test("a look asks nothing while the account has to wait, and nor does the naming of a change", async () => {
  let isBusy = false;
  const there = observed({
    // The site only: which sites there are is another question, and answered.
    instead: (_, { host }) => (isBusy && host !== "" ? BUSY : undefined),
    observers: [{ places: [SHOP] }],
    sites: { [HOME]: new JiraSite(many(1)) },
  });
  await there.later(1);
  isBusy = true;
  await there.later(A_ROUND);
  assert.equal(
    there.take().filter(({ path }) => path.endsWith(search)).length,
    2
  );
  await there.later(A_ROUND);
  await there.run(
    tell({ by: "worker", host: HOME, issues: ["SHOP-2", "10001"] })
  );
  await there.later(1);
  assert.deepEqual(there.take(), []);
  // The one with a number may be in any project, so everybody hears of it.
  assert.deepEqual(there.told(), [
    { by: "worker", items: [`issue:${HOME}/shop#shop-2`], places: [] },
  ]);
});

test("an account that stood in for another once begins with now when it does so again", async () => {
  const all = many(2);
  const [one, two] = all;
  assert.ok(one !== undefined && two !== undefined);
  let isDown = false;
  const there = observed({
    accounts: { home: { hosts: [HOME] }, second: { hosts: [HOME] } },
    instead: ({ account }, { rest }) =>
      isDown && account === "home" && rest === search
        ? { body: {}, status: 503 }
        : undefined,
    observers: [{ places: [SHOP] }],
    sites: { [HOME]: new JiraSite(all) },
  });
  await there.later(1);
  isDown = true;
  await there.later(A_ROUND);
  isDown = false;
  one.fields.updated = minute(3);
  await there.later(A_ROUND);
  assert.equal(there.told().length, 1);
  // Much later home fails again: what it told in between is no news.
  isDown = true;
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), []);
  // And what changes from then on is.
  two.fields.updated = minute(7);
  await there.later(A_ROUND);
  assert.deepEqual(
    there.told().map(({ items }) => items),
    [[`issue:${HOME}/shop#shop-2`]]
  );
});

test("a round on a site that hangs ends before the next one begins", async () => {
  const names = ["a", "b", "c", "d", "e", "f", "g"];
  const there = observed({
    accounts: Object.fromEntries(
      names.map((name) => [name, { hosts: [HOME] }] as const)
    ),
    instead: (_, { rest }) => (rest === search ? "hangs" : undefined),
    observers: [{ places: [SHOP] }],
    sites: { [HOME]: new JiraSite(many(1)) },
  });
  await there.later(118);
  // Twenty seconds each, and nobody after the eightieth.
  assert.deepEqual(
    there.take().map(({ account }) => account),
    names.slice(0, 4)
  );
});

test("a write that Jira only begins is told too, with every issue it names", async () => {
  const begin = defineFunction({
    description: "A change of many issues, which Jira does in the background.",
    error: Schema.Json,
    id: "test::begin",
    input: Schema.Struct({}),
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
  });
  const there = observed({
    instead: (_, { rest }) =>
      rest === "/bulk/issues/fields" ? ok({ taskId: "1" }, 201) : undefined,
    more: serve(
      implement(begin, () =>
        siteOf({}).pipe(
          Effect.flatMap((site) =>
            site.begin({
              body: { selectedIssueIdsOrKeys: ["SHOP-1", "SHOP-2"] },
              method: "POST",
              path: `${API}/bulk/issues/fields`,
            })
          ),
          Effect.as({}),
          Effect.mapError(String)
        )
      )
    ).pipe(
      Layer.provide(sitesLayer(service, "jira")),
      Layer.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({})))
    ),
    observers: [{}],
    sites: { [HOME]: new JiraSite(many(2)) },
  });
  await there.run(call(begin, {}));
  await there.later(1);
  assert.deepEqual(there.told(), [
    {
      by: "worker",
      items: [`issue:${HOME}/shop#shop-1`, `issue:${HOME}/shop#shop-2`],
      places: [SHOP],
    },
  ]);
});

test("nobody but the worker can call what tells the pages", () => {
  assert.equal(lookForItemChanges.private, true);
  assert.equal(itemsChanged.private, true);
});
