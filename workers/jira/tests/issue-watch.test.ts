// The watch of one issue on a test worker, with Jira's answers standing in. The rules every watch
// keeps are tested in iii-effect-adapters; here: what is asked of Jira, and what counts as news.
import assert from "node:assert/strict";

import { sitesLayer } from "atlassian";
import type { Answer } from "atlassian/stand-in";
import { productTestWorker } from "atlassian/testing";
import { wentTo } from "connect/testing";
import { Effect, Layer, Result, Schema } from "effect";
import { createLogger } from "evlog";
import { call, EvlogLogger } from "iii-effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import { issueWatch } from "../src/contracts/watch.ts";
import { issueWatching, lookAtIssue } from "../src/issue-watch.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const SITE = "cloud-1";
const API = `/ex/jira/${SITE}/rest/api/3`;
const READ = "?fields=assignee%2Cduedate%2Cpriority%2Cstatus%2Cupdated";
const OWN = "u-1";
const SITES = [
  {
    id: SITE,
    name: "private-site",
    scopes: ["read:jira-work"],
    url: "https://private-site.atlassian.net",
  },
];

/** The fields of an issue Jira answers with. */
interface Fields {
  readonly assignee: { readonly accountId: string } | null;
  readonly duedate: string | null;
  readonly labels: readonly string[];
  readonly priority: { readonly id: string; readonly name: string };
  readonly status: {
    readonly id: string;
    readonly name: string;
    readonly statusCategory: { readonly key: string };
  };
  readonly summary: string;
  readonly updated: string;
}

const FIELDS: Fields = {
  assignee: null,
  duedate: "2026-12-30",
  labels: ["private"],
  priority: { id: "3", name: "private priority" },
  status: {
    id: "10",
    name: "private status",
    statusCategory: { key: "new" },
  },
  summary: "private summary",
  updated: "2026-12-08T10:00:00.000+0000",
};
const LATER = "2026-12-08T11:00:00.000+0000";
const SETTINGS = {
  default_site: "",
  due_limit: 1000,
  event_accounts: [],
  event_attempts: 5,
  page_size: 25,
  poll_seconds: 60,
  watch_seconds: 60,
};
const NOT_FOUND: Answer = { body: {}, status: 404 };
const ASKS_FOR_TIME = {
  body: {},
  headers: { "retry-after": "1200" },
  status: 429,
};

const ok = (body: Answer["body"]): Answer => ({ body, status: 200 });
const issue = (change: Partial<Fields> = {}) =>
  ok({ fields: { ...FIELDS, ...change }, id: "10001", key: "PROJ-1" });
const comment = (id: string, accountId: string) => ({
  author: { accountId, displayName: "private person" },
  body: "private words",
  id,
});
const commented = (...comments: readonly ReturnType<typeof comment>[]) =>
  ok({ comments, total: comments.length });

interface Jira {
  readonly comments: Answer;
  readonly issue: Answer;
  readonly sites: Answer;
}

const watchOf = (thing: { readonly account?: string; readonly key: string }) =>
  call(issueWatch.watch, {
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    thing,
    watch_id: "w1",
  });
const watch = watchOf({ key: "PROJ-1" });

/** Jira with one issue and its comments, both to be changed between two looks. */
const jiraWith = (
  first: Partial<Jira> = {},
  options: { readonly token?: boolean } = {}
) => {
  const now: Jira = {
    comments: commented(),
    issue: issue(),
    sites: ok(SITES),
    ...first,
  };
  const { run, sent } = productTestWorker({
    fake: ({ path }) => {
      if (path === "/oauth/token/accessible-resources") {
        return now.sites;
      }
      if (path.endsWith("/myself")) {
        return ok({ accountId: OWN, emailAddress: "private@example.com" });
      }
      return path.endsWith("/comment") ? now.comments : now.issue;
    },
    functions: issueWatching.layer.pipe(
      Layer.provide(
        settings.of({
          ...SETTINGS,
          default_site: options.token === true ? "private-site" : "",
        })
      )
    ),
    product: "jira",
    service,
    sites: { "private-site.atlassian.net": SITE },
    ...options,
  });
  /** Watched, and watched again after each change: what the last answer says. */
  const result = async (...changes: readonly Partial<Jira>[]) =>
    await run(
      Effect.gen(function* watchAgain() {
        let answer = yield* watch;
        for (const change of changes) {
          Object.assign(now, change);
          answer = yield* watch;
        }
        return answer;
      })
    );
  const said = async (...changes: readonly Partial<Jira>[]) =>
    Result.getOrThrow(await result(...changes));
  const asked = () =>
    sent.map(wentTo).filter((line) => line.startsWith(`GET ${API}/issue`));
  return { asked, result, run, said, sent };
};

/** What an answer names as untold, by kind. */
const kindsOf = ({
  untold,
}: {
  readonly untold: readonly { readonly kind: string }[];
}) => untold.map(({ kind }) => kind);

const newsAfter = async (change: Partial<Fields>) =>
  kindsOf(await jiraWith().said({ issue: issue(change) }));

test("watching an issue reads it and its comments, and says ids, a state and a day only", async () => {
  const { asked, said } = jiraWith({
    comments: commented(comment("102", OWN), comment("101", "u-2")),
  });
  const answer = await said();
  assert.deepEqual(answer.snapshot, {
    account: "work",
    assigned_to_me: false,
    due: "2026-12-30",
    issue_id: "10001",
    last_comment_id: "101",
    priority_id: "3",
    site_id: SITE,
    state: "open",
    status_id: "10",
  });
  assert.deepEqual(answer.thing, {
    account: "work",
    key: "PROJ-1",
    site: SITE,
  });
  assert.deepEqual(kindsOf(answer), []);
  assert.deepEqual(asked(), [
    `GET ${API}/issue/PROJ-1${READ}`,
    `GET ${API}/issue/10001/comment?maxResults=50&orderBy=-created`,
  ]);
  const text = JSON.stringify(answer);
  assert.equal(text.includes("private"), false);
  assert.equal(text.includes(OWN), false);
});

test("an issue that did not change is one request, by its id", async () => {
  const { asked, said } = jiraWith();
  await said({});
  assert.deepEqual(asked().slice(2), [`GET ${API}/issue/10001${READ}`]);
});

test("an account that is an API token goes on at its site's address", async () => {
  const { said } = jiraWith({}, { token: true });
  const answer = await said({});
  assert.equal(answer.thing.site, "private-site.atlassian.net");
  assert.equal(answer.snapshot.site_id, SITE);
});

test("a comment by somebody else is news, the account's own and a deleted one are not", async () => {
  const old = comment("101", "u-2");
  const after = async (...comments: readonly ReturnType<typeof comment>[]) =>
    kindsOf(
      await jiraWith({ comments: commented(old) }).said({
        comments: commented(...comments),
        issue: issue({ updated: LATER }),
      })
    );
  assert.deepEqual(await after(comment("1000", "u-3"), old), ["commented"]);
  assert.deepEqual(await after(comment("102", OWN), old), []);
  assert.deepEqual(await after(), []);
  assert.deepEqual(await after(comment("90", "u-3")), []);
});

test("another status, day or priority and being assigned are news, a label or a summary is not", async () => {
  const status = { ...FIELDS.status, id: "11" };
  assert.deepEqual(await newsAfter({ status }), ["status_changed"]);
  assert.deepEqual(await newsAfter({ assignee: { accountId: OWN } }), [
    "assigned",
  ]);
  assert.deepEqual(await newsAfter({ assignee: { accountId: "u-2" } }), []);
  assert.deepEqual(await newsAfter({ duedate: null }), ["rescheduled"]);
  assert.deepEqual(await newsAfter({ priority: { id: "1", name: "High" } }), [
    "priority_changed",
  ]);
  assert.deepEqual(
    await newsAfter({ labels: [], summary: "other", updated: LATER }),
    []
  );
});

test("an issue is done in the done category, and gone once Jira no longer shows it", async () => {
  const done = await jiraWith().said({
    issue: issue({
      status: { id: "12", name: "Closed", statusCategory: { key: "done" } },
    }),
  });
  assert.deepEqual([done.status, kindsOf(done)], ["completed", ["done"]]);
  const gone = await jiraWith().said({ issue: NOT_FOUND });
  assert.deepEqual(
    [gone.status, gone.snapshot.state, kindsOf(gone)],
    ["completed", "gone", ["gone"]]
  );
});

test("an issue Jira does not know, or Jira not answering, starts no watch", async () => {
  const answers = await Promise.all(
    [404, 503].map(
      async (status) => await jiraWith({ issue: { body: {}, status } }).result()
    )
  );
  for (const answer of answers) {
    assert.equal(
      Result.getOrThrow(Result.flip(answer))._tag,
      "WatchUnreadable"
    );
  }
});

test("comments Jira does not find are a failed look, not an issue that is gone", async () => {
  const answer = await jiraWith().result({
    comments: NOT_FOUND,
    issue: issue({ updated: LATER }),
  });
  assert.equal(Result.getOrThrow(Result.flip(answer))._tag, "WatchUnreadable");
});

test("a look that no longer reaches the site does not name the account's others", async () => {
  const look = lookAtIssue({ key: "PROJ-1", site: "cloud-2" }, undefined).pipe(
    Effect.provideService(EvlogLogger, createLogger()),
    Effect.provide(
      Layer.mergeAll(sitesLayer(service, "jira"), settings.of(SETTINGS))
    )
  );
  const failure = Result.getOrThrow(Result.flip(await jiraWith().run(look)));
  assert.equal(failure._tag, "SiteNotFound");
  assert.equal(failure.message.includes("private-site"), false);
});

test("an issue that is done starts nothing, however often it is watched", async () => {
  const done = issue({
    status: { id: "12", name: "Closed", statusCategory: { key: "done" } },
  });
  for (const end of [done, NOT_FOUND]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const again = await jiraWith().said({ issue: end }, {});
    assert.deepEqual(
      [again.status, again.stopped_because, again.untold],
      ["completed", "done", []]
    );
  }
});

// Last in this file: the worker keeps an account's wait for as long as its process runs.
test("while Jira wants to be left alone, a watch without an account does not even ask for the sites", async () => {
  // A site list that was refused is not kept: without the wait, each call would ask for it again.
  const { run, sent } = jiraWith({ sites: ASKS_FOR_TIME });
  const result = await run(
    Effect.gen(function* watchInTheWait() {
      yield* Effect.flip(watchOf({ account: "work", key: "PROJ-1" }));
      return yield* Effect.flip(watch);
    })
  );
  const refused = Result.getOrThrow(result);
  assert.ok(refused._tag === "WatchUnreadable", refused._tag);
  assert.match(refused.reason, /left alone/u);
  assert.equal(sent.length, 1);
});

test("a field the watch does not take is refused by its name", () => {
  const sent = {
    expires_at: "2026-12-30T12:00:00Z",
    thing: { key: "ABC-1" },
    watch_id: "w1",
  };
  const calls = {
    "jira::issues::unwatch": { watch_id: "w1" },
    "jira::issues::watch": sent,
    "jira::issues::watch-look": {},
  };
  const exported = Object.values(issueWatch);
  assert.deepEqual(droppedByWrites({ calls, exported }), []);
  const inside = { ...sent, thing: { ...sent.thing, project: "x" } };
  assert.throws(
    () => Schema.decodeUnknownSync(issueWatch.watch.input)(inside),
    /it takes no field thing\.project/u
  );
});
