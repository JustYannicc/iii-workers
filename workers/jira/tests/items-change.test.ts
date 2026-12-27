// The event for pages: at once after a change made here, from one look at each site somebody observes, and
// nothing asked of Jira while nobody does.
import assert from "node:assert/strict";

import { sitesLayer } from "atlassian";
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { createIssue, listItems, updateIssue } from "../src/contracts.ts";
import { lookAtIssue } from "../src/issue-watch.ts";
import { newsOf } from "../src/items/news.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { A_ROUND, observed, SHOP } from "./items-observed.ts";
import {
  HOME,
  issue,
  JiraSite,
  jqlOf,
  minute,
  ok,
  WORK,
} from "./items-world.ts";

test("one question a site for everything that is observed there, and only what changed is told", async () => {
  const shop = issue("SHOP-1");
  const there = observed({
    accounts: { home: { hosts: [HOME] }, work: { hosts: [WORK] } },
    observers: [
      { kinds: ["issue"], places: [SHOP] },
      { places: [{ host: HOME, scope: "ops" }, SHOP] },
      { kinds: ["pull_request"] },
    ],
    sites: {
      [HOME]: new JiraSite([shop, issue("OPS-2")]),
      [WORK]: new JiraSite([issue("OPS-9")]),
    },
  });
  await there.later(1);
  const [first, ...others] = there.take();
  // The other site is not observed, and its name of a project is none of its business.
  assert.ok(first !== undefined && others.length === 0);
  assert.equal(
    jqlOf(first),
    '(project in ("OPS", "SHOP")) ORDER BY updated DESC'
  );
  assert.deepEqual(there.told(), []);
  shop.fields.updated = minute(1);
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), [
    {
      by: "service",
      items: [`issue:${HOME}/shop#shop-1`],
      places: [SHOP],
    },
  ]);
  await there.later(A_ROUND);
  assert.deepEqual(there.told(), []);
  // One request a round.
  assert.equal(there.take().length, 2);
});

test("while nobody observes it, or only pull requests, Jira is asked nothing", async () => {
  const there = observed({
    observers: [],
    sites: { [HOME]: new JiraSite([issue("SHOP-1")]) },
  });
  await there.later(A_ROUND);
  assert.deepEqual(there.sent, []);
  there.now.observers = [{ kinds: ["pull_request"] }];
  await there.later(A_ROUND);
  assert.deepEqual(there.take(), []);
});

test("a project one account is not shown is looked at by the next, and costs one sorting out", async () => {
  const ops = issue("OPS-2");
  const there = observed({
    accounts: { home: { hosts: [HOME] }, work: { hosts: [HOME] } },
    observers: [{ places: [SHOP, { host: HOME, scope: "OPS" }] }],
    sites: { [HOME]: new JiraSite([issue("SHOP-1"), ops], { home: ["OPS"] }) },
  });
  await there.later(1);
  assert.deepEqual(
    there.take().map(({ account, path }) => [account, path.split("/3/")[1]]),
    [
      ["home", "search/jql"],
      ["home", "jql/parse"],
      ["home", "search/jql"],
      ["work", "search/jql"],
    ]
  );
  ops.fields.updated = minute(1);
  await there.later(A_ROUND);
  assert.deepEqual(
    there.told().map(({ items }) => items),
    [[`issue:${HOME}/ops#ops-2`]]
  );
});

test("without places it is what concerns the accounts", async () => {
  const mine = issue("SHOP-1");
  const others = issue("SHOP-2", { reporter: { accountId: "bob" } });
  const there = observed({
    observers: [{}],
    sites: { [HOME]: new JiraSite([mine, others]) },
  });
  await there.later(1);
  mine.fields.updated = minute(1);
  others.fields.updated = minute(1);
  await there.later(A_ROUND);
  assert.deepEqual(
    there.told().map(({ items }) => items),
    [[`issue:${HOME}/shop#shop-1`]]
  );
});

const NAMES = { issue: "The till of SHOP-1" };
/** Jira for one change of SHOP-1's title, answered with `status`. */
const changing =
  (status: number) => (sent: { method: string }, at: { rest: string }) => {
    if (sent.method === "PUT") {
      return { body: null, status };
    }
    return at.rest.startsWith("/issue/")
      ? ok({ fields: issue("SHOP-1").fields, id: "10001", key: "SHOP-1" })
      : undefined;
  };

test("a change made here is told at once, and what was read before is old", async () => {
  for (const [status, isTold] of [
    [204, true],
    // It may have happened all the same.
    [502, true],
    [403, false],
    [400, false],
  ] as const) {
    const there = observed({
      instead: changing(status),
      observers: [{}],
      sites: { [HOME]: new JiraSite([issue("SHOP-1")]) },
    });
    // oxlint-disable-next-line no-await-in-loop -- each on a worker of its own, one after another.
    await there.run(call(listItems, { kind: "issue" }));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.approved(updateIssue, {
      key: "SHOP-1",
      names: NAMES,
      summary: "Wet",
    });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.later(1);
    assert.deepEqual(
      there.told(),
      isTold
        ? [
            {
              by: "worker",
              items: [`issue:${HOME}/shop#shop-1`],
              places: [SHOP],
            },
          ]
        : [],
      String(status)
    );
    there.take();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.run(call(listItems, { kind: "issue" }));
    assert.equal(there.take().length, isTold ? 1 : 0, String(status));
  }
});

test("an issue named by its number is told by its key, and a new one by its project", async () => {
  const there = observed({
    instead: (sent, { rest }) => {
      if (rest === "/issue/10001") {
        return changing(204)(sent, { rest });
      }
      if (rest === "/project/SHOP") {
        return ok({ id: "10000", key: "SHOP", name: "Shop" });
      }
      return rest === "/issue" ? ok({ id: "10002", key: "SHOP-2" }) : undefined;
    },
    observers: [{}],
    sites: { [HOME]: new JiraSite([issue("SHOP-1")]) },
  });
  await there.approved(updateIssue, {
    key: "10001",
    names: NAMES,
    summary: "Wet",
  });
  await there.later(1);
  assert.deepEqual(
    there.told().map(({ items }) => items),
    [[`issue:${HOME}/shop#shop-1`]]
  );
  const created = await there.approved(createIssue, {
    issue_type: "Bug",
    names: { project: "Shop" },
    project: "SHOP",
    summary: "New",
  });
  assert.equal(created._tag, "Success", JSON.stringify(created));
  await there.later(1);
  assert.deepEqual(there.told(), [{ by: "worker", items: [], places: [SHOP] }]);
});

test("what a watch sees is told to the pages too", async () => {
  const look = defineFunction({
    description: "One look of a watch.",
    error: Schema.Json,
    id: "test::look",
    input: Schema.Struct({ version: Schema.String }),
    output: Schema.Struct({}),
  });
  const snapshot = {
    account: "home",
    assigned_to_me: false,
    due: null,
    issue_id: "10001",
    last_comment_id: null,
    priority_id: "2",
    site_id: `cloud-${HOME}`,
    state: "open",
    status_id: "20",
  } as const;
  const there = observed({
    instead: (sent, at) => {
      if (at.rest.endsWith("/comment")) {
        return ok({ comments: [] });
      }
      return at.rest === "/myself"
        ? ok({ accountId: "ada" })
        : changing(204)(sent, at);
    },
    more: serve(
      implement(look, ({ version }) =>
        lookAtIssue({ key: "SHOP-1" }, { snapshot, version }).pipe(
          Effect.as({}),
          Effect.mapError(String)
        )
      )
    ).pipe(
      Layer.provide(sitesLayer(service, "jira")),
      Layer.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({})))
    ),
    observers: [{}],
    sites: { [HOME]: new JiraSite([]) },
  });
  await there.run(call(look, { version: minute(-10) }));
  await there.later(1);
  assert.deepEqual(there.told(), []);
  await there.run(call(look, { version: "before" }));
  await there.later(1);
  assert.deepEqual(there.told(), [
    { by: "service", items: [`issue:${HOME}/shop#shop-1`], places: [SHOP] },
  ]);
});

test("every way a request can name issues, and what changes none", () => {
  const where = { account: "home", host: HOME };
  const issuesOf = (request: Partial<Parameters<typeof newsOf>[1]>) =>
    newsOf(where, { method: "POST", path: "/x", ...request })?.issues;
  assert.deepEqual(issuesOf({ params: { issueIdOrKey: "shop-1" } }), [
    "SHOP-1",
  ]);
  assert.deepEqual(
    issuesOf({
      body: {
        inwardIssue: { key: "SHOP-1" },
        outwardIssue: { key: "OPS-2" },
      },
    }),
    ["SHOP-1", "OPS-2"]
  );
  assert.deepEqual(issuesOf({ body: { issues: ["SHOP-1", "10002"] } }), [
    "SHOP-1",
    "10002",
  ]);
  assert.deepEqual(issuesOf({ body: { selectedIssueIdsOrKeys: ["SHOP-3"] } }), [
    "SHOP-3",
  ]);
  assert.equal(issuesOf({ method: "GET" }), undefined);
  assert.equal(issuesOf({ reads: true }), undefined);
  assert.equal(
    issuesOf({ path: "/ex/jira/{cloudId}/rest/api/3/filter/{filter}/columns" }),
    undefined
  );
});
