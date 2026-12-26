// Merge requests and issues that changed, from GitLab's lists to the event: where a first look
// starts, what each kind is and carries, and what is left out. How a list is read on is in
// changed-since.test.ts; the loop around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  IssueChanged,
  MergeRequestChanged,
  onAccountRemoved,
} from "../src/contracts.ts";
import { mergeRequestEvents } from "../src/events.ts";
import { service } from "../src/service.ts";
import { NONE } from "../src/settings.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { person, WORDS } from "./fake-gitlab.ts";
import type { Thing } from "./fake-gitlab.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const mrIn = Schema.decodeUnknownSync(MergeRequestChanged);
const issueIn = Schema.decodeUnknownSync(IssueChanged);
const recordsOf = (account: string) =>
  [
    "gitlab::on-issue-changed",
    "gitlab::on-merge-request-changed",
    "gitlab::on-pipeline-finished",
  ].flatMap((id) => [`${id}/${account}`, `${id}/${account}#due`]);
const MINUTE = 60;
const HOUR = 3600;
const me = person(7);
const other = person(8);

test("the first look starts from now, then a merge request is an event for each thing that happens to it", async () => {
  const { add, look, sent, take } = world();
  const gitlab = add("work");
  gitlab.mergeRequest();
  gitlab.later(HOUR);
  const first = await look("mergeRequests");
  assert.equal(first.emitted, 0);

  gitlab.later(MINUTE);
  const mine = gitlab.mergeRequest();
  const created = gitlab.at();
  await look("mergeRequests");
  assert.deepEqual(take(), [
    {
      account: "work",
      at: created,
      by_account: true,
      event_id: `work/merge-request-${mine.id}/${created}`,
      iid: mine.iid,
      kind: "created",
      project: "42",
    },
  ]);

  gitlab.later(MINUTE);
  gitlab.touch(mine);
  await look("mergeRequests");
  gitlab.later(MINUTE);
  gitlab.merge(mine, other);
  await look("mergeRequests");
  // GitLab's own note after a merge: a change of something merged already.
  gitlab.later(MINUTE);
  gitlab.touch(mine);
  await look("mergeRequests");
  // Nothing happened: nothing again, though the last minutes are read twice.
  await look("mergeRequests");
  assert.deepEqual(
    take()
      .map((event) => mrIn(event))
      .map(({ by_account, kind }) => ({ by_account, kind })),
    [
      { by_account: undefined, kind: "changed" },
      { by_account: false, kind: "merged" },
      { by_account: undefined, kind: "changed" },
    ]
  );
  assert.deepEqual(
    sent.slice(-3).map(({ path, query }) => ({
      path,
      reviewer: query?.reviewer_id,
      scope: query?.scope,
    })),
    [
      {
        path: "/api/v4/merge_requests",
        reviewer: undefined,
        scope: "created_by_me",
      },
      {
        path: "/api/v4/merge_requests",
        reviewer: undefined,
        scope: "assigned_to_me",
      },
      { path: "/api/v4/merge_requests", reviewer: "7", scope: "all" },
    ]
  );
});

test("merge requests of others count when the account is assigned or reviews, once each, and no others", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = gitlab.mergeRequest({ author: other });
  gitlab.later(HOUR);
  await look("mergeRequests");
  gitlab.later(MINUTE);
  gitlab.mergeRequest({ author: other });
  const both = gitlab.mergeRequest({
    assignees: [me],
    author: other,
    reviewers: [me],
  });
  // Asked to review one from before: it is not new.
  gitlab.touch(old, { reviewers: [me] });
  await look("mergeRequests");
  const events = take().map((event) => mrIn(event));
  assert.deepEqual(
    events
      .map(({ by_account, iid, kind }) => ({ by_account, iid, kind }))
      .toSorted((a, b) => a.iid - b.iid),
    [
      { by_account: undefined, iid: old.iid, kind: "changed" },
      { by_account: false, iid: both.iid, kind: "created" },
    ]
  );
});

test("a merge request that reaches the account without its change time moving is not missed", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = gitlab.mergeRequest({ author: other });
  gitlab.later(HOUR);
  // GitLab touches nothing twice within a minute, so the assignment moves no time.
  gitlab.touch(old);
  gitlab.later(10);
  await look("mergeRequests");
  old.assignees.push(me);
  gitlab.later(MINUTE);
  await look("mergeRequests");
  assert.deepEqual(
    take()
      .map((event) => mrIn(event))
      .map(({ iid, kind }) => ({ iid, kind })),
    [{ iid: old.iid, kind: "changed" }]
  );
});

test("closed and merged between two looks come once each, whoever did it, and one merged long ago is only changed", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = gitlab.mergeRequest();
  gitlab.merge(old, me);
  const closing = gitlab.mergeRequest();
  gitlab.later(24 * HOUR);
  await look("mergeRequests");
  gitlab.later(MINUTE);
  gitlab.touch(old);
  gitlab.close(closing, me);
  const quick = gitlab.mergeRequest();
  gitlab.merge(quick, me);
  // Merged, and GitLab never wrote down when: its own record says.
  const bare = gitlab.mergeRequest();
  gitlab.touch(bare, { state: "merged" });
  gitlab.record(bare, "merged", other);
  // One GitLab has no record of either is new at least.
  const silent = gitlab.mergeRequest({ state: "merged" });
  gitlab.later(20);
  await look("mergeRequests");
  assert.deepEqual(
    take()
      .map((event) => mrIn(event))
      .map(({ by_account, iid, kind }) => ({ by_account, iid, kind }))
      .toSorted((a, b) => a.iid - b.iid),
    [
      { by_account: undefined, iid: old.iid, kind: "changed" },
      { by_account: true, iid: closing.iid, kind: "closed" },
      { by_account: true, iid: quick.iid, kind: "merged" },
      { by_account: false, iid: bare.iid, kind: "merged" },
      { by_account: true, iid: silent.iid, kind: "created" },
    ]
  );
});

test("an issue created, changed, closed and reopened is an event each, and says when it is confidential", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = gitlab.issue();
  gitlab.close(old, me);
  // Closed and reopened long ago: a comment today is no reopening.
  const quiet = gitlab.issue();
  gitlab.close(quiet, me);
  gitlab.reopen(quiet, me);
  gitlab.later(24 * HOUR);
  await look("issues");

  gitlab.later(MINUTE);
  const secret = gitlab.issue({ confidential: true });
  gitlab.reopen(old, other);
  gitlab.touch(quiet);
  await look("issues");
  const [reopened, changed, created] = take()
    .map((event) => issueIn(event))
    .toSorted((a, b) => a.iid - b.iid);
  assert.deepEqual(reopened, {
    account: "work",
    at: gitlab.at(),
    by_account: false,
    confidential: false,
    event_id: `work/issue-${old.id}/${gitlab.at()}`,
    iid: old.iid,
    kind: "reopened",
    project: "42",
  });
  assert.equal(changed?.kind, "changed");
  assert.equal(created?.iid, secret.iid);
  assert.equal(created.kind, "created");
  assert.equal(created.confidential, true);

  // Closed, reopened and commented on, each seen on its own.
  for (const happens of [
    () => {
      gitlab.close(secret, me);
    },
    () => {
      gitlab.reopen(secret, me);
    },
    () => {
      gitlab.touch(secret);
    },
  ]) {
    gitlab.later(MINUTE);
    happens();
    // oxlint-disable-next-line no-await-in-loop -- one thing after another, a look after each.
    await look("issues");
  }
  assert.deepEqual(
    take()
      .map((event) => issueIn(event))
      .map(({ by_account, kind }) => ({ by_account, kind })),
    [
      { by_account: true, kind: "closed" },
      { by_account: true, kind: "reopened" },
      { by_account: undefined, kind: "changed" },
    ]
  );
});

test("only an open issue that changed takes a request of its own, and one GitLab will not answer is changed", async () => {
  let refusing = false;
  const { add, look, sent, take } = world({
    instead: ({ path }) =>
      refusing && path.endsWith("/resource_state_events")
        ? { body: { message: "404 Not found" }, status: 404 }
        : undefined,
  });
  const gitlab = add("work");
  const old = gitlab.issue();
  gitlab.later(HOUR);
  await look("issues");
  gitlab.later(MINUTE);
  gitlab.issue();
  await look("issues");
  const asked = () =>
    sent.filter(({ path }) => path.endsWith("/resource_state_events"));
  assert.equal(asked().length, 0);

  refusing = true;
  gitlab.touch(old);
  await look("issues");
  assert.equal(
    asked().at(-1)?.path,
    `/api/v4/projects/42/issues/${old.iid}/resource_state_events`
  );
  assert.equal(issueIn(take().at(-1)).kind, "changed");
});

test("an issue GitLab always fails on is changed, and holds up no other", async () => {
  let broken = "";
  const { add, look, take } = world({
    instead: ({ path }) =>
      path.endsWith(broken) && broken !== ""
        ? { body: { message: "500 Internal Server Error" }, status: 500 }
        : undefined,
  });
  const gitlab = add("work");
  const bad = gitlab.issue();
  const good = gitlab.issue();
  gitlab.later(HOUR);
  await look("issues");
  broken = `/issues/${bad.iid}/resource_state_events`;
  gitlab.later(MINUTE);
  gitlab.touch(bad);
  gitlab.close(good, me);
  await look("issues");
  assert.deepEqual(
    take()
      .map((event) => issueIn(event))
      .map(({ iid, kind }) => ({ iid, kind }))
      .toSorted((a, b) => a.iid - b.iid),
    [
      { iid: bad.iid, kind: "changed" },
      { iid: good.iid, kind: "closed" },
    ]
  );
});

test("merge requests merged before GitLab kept when are changed by a comment, and asked about once", async () => {
  const { add, look, sent, take } = world();
  const gitlab = add("work");
  const old = Array.from({ length: 15 }, () =>
    gitlab.mergeRequest({ state: "merged" })
  );
  gitlab.later(HOUR);
  await look("mergeRequests");
  for (const _ of ["first", "second"]) {
    gitlab.later(HOUR);
    for (const each of old) {
      gitlab.touch(each);
    }
    gitlab.later(20);
    // oxlint-disable-next-line no-await-in-loop -- one look after each comment.
    await look("mergeRequests");
    const kinds = take().map((event) => mrIn(event).kind);
    assert.equal(kinds.length, 15);
    assert.deepEqual([...new Set(kinds)], ["changed"]);
  }
  // At the first comment alone: at the second they are known to be merged.
  assert.equal(
    sent.filter(({ path }) => path.endsWith("/resource_state_events")).length,
    15
  );
});

test("a merge GitLab has not dated yet comes with the next look, as a merge and once", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const known = gitlab.mergeRequest();
  gitlab.later(HOUR);
  await look("mergeRequests");
  gitlab.later(MINUTE);
  gitlab.touch(known, { state: "merged" });
  const quick = gitlab.mergeRequest({ state: "merged" });
  await look("mergeRequests");
  assert.deepEqual(take(), []);
  for (const each of [known, quick]) {
    Object.assign(each, { merge_user: other, merged_at: gitlab.at() });
  }
  gitlab.later(MINUTE);
  await look("mergeRequests");
  await look("mergeRequests");
  assert.deepEqual(
    take()
      .map((event) => mrIn(event))
      .map(({ by_account, iid, kind }) => ({ by_account, iid, kind }))
      .toSorted((a, b) => a.iid - b.iid),
    [
      { by_account: false, iid: known.iid, kind: "merged" },
      { by_account: false, iid: quick.iid, kind: "merged" },
    ]
  );
});

test("an undated merge at the end of a long catch-up is not left behind", async () => {
  const { add, look, lookOn, take } = world();
  const gitlab = add("work");
  gitlab.later(HOUR);
  await look("mergeRequests");
  gitlab.later(HOUR);
  // More than two pages of the account's own; the other lists are read to their end at once.
  for (let made = 0; made < 60; made += 1) {
    gitlab.mergeRequest();
    gitlab.later(1);
  }
  await look("mergeRequests");
  gitlab.later(5);
  const last = gitlab.mergeRequest({ state: "merged" });
  gitlab.later(200);
  await lookOn("mergeRequests");
  gitlab.later(MINUTE);
  await lookOn("mergeRequests");
  const told = take().map((event) => mrIn(event));
  assert.equal(told.length, 61);
  assert.equal(told.filter(({ iid }) => iid === last.iid).length, 1);
});

test("an undated merge in two lists, changed between them, is one merge at the next look", async () => {
  let both: Thing | undefined;
  const { add, look, take } = world({
    // Changed again between the first list and the second.
    instead: ({ query }) => {
      if (query?.scope !== "assigned_to_me" || both === undefined) {
        return;
      }
      gitlab.later(1);
      gitlab.touch(both);
      return gitlab.answer(7, "/api/v4/merge_requests", query);
    },
  });
  const gitlab = add("work");
  gitlab.later(HOUR);
  await look("mergeRequests");
  gitlab.later(MINUTE);
  const merging = gitlab.mergeRequest({ assignees: [me], state: "merged" });
  both = merging;
  await look("mergeRequests");
  assert.deepEqual(take(), []);
  both = undefined;
  Object.assign(merging, { merge_user: other, merged_at: gitlab.at() });
  gitlab.later(MINUTE);
  await look("mergeRequests");
  assert.deepEqual(
    take().map((event) => mrIn(event).kind),
    ["merged"]
  );
});

test("a slow GitLab is asked about single things for a minute, and the rest is changed", async () => {
  let ahead = 0;
  const { add, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      if (!path.endsWith("/resource_state_events")) {
        return;
      }
      ahead += 25_000;
      return { body: [], status: 200 };
    },
  });
  const gitlab = add("work");
  const issues = Array.from({ length: 6 }, () => gitlab.issue());
  const merged = issues.map(() => gitlab.mergeRequest({ state: "merged" }));
  gitlab.later(HOUR);
  await look("issues");
  await look("mergeRequests");
  gitlab.later(MINUTE);
  for (const each of [...issues, ...merged]) {
    gitlab.touch(each);
  }
  gitlab.later(20);
  for (const event of ["issues", "mergeRequests"] as const) {
    sent.splice(0);
    // oxlint-disable-next-line no-await-in-loop -- one look at a time.
    await look(event);
    assert.equal(take().length, 6);
    assert.equal(
      sent.filter(({ path }) => path.endsWith("/resource_state_events")).length,
      3
    );
  }
});

test("an odd record is said and passed over, and an odd field costs only itself", async () => {
  const { add, look, take } = world({
    instead: ({ path, query }) =>
      path === "/api/v4/merge_requests" &&
      query?.scope === "created_by_me" &&
      query.sort === "asc"
        ? {
            body: [
              {
                id: 1,
                iid: "x",
                project_id: 42,
                state: "opened",
                updated_at: "2026-12-20T10:01:00Z",
              },
              "nothing",
              {
                author: "gone",
                created_at: 12,
                id: 2,
                iid: 5,
                merged_at: {},
                project_id: 42,
                state: "opened",
                // An instance in another time zone.
                updated_at: "2026-12-20T12:01:00.000+02:00",
              },
            ],
            status: 200,
          }
        : undefined,
  });
  add("work");
  await look("mergeRequests");
  const { looks } = await look("mergeRequests");
  assert.deepEqual(looks?.[0]?.codes, ["unreadable"]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: "2026-12-20T10:01:00.000Z",
      event_id: "work/merge-request-2/2026-12-20T10:01:00.000Z",
      iid: 5,
      kind: "changed",
      project: "42",
    },
  ]);
});

test("each account is looked at by itself, or only those the settings name, and a limit holds one alone", async () => {
  let limited = false;
  const { add, look, sent, take } = world({
    instead: ({ account }) =>
      limited && account === "work"
        ? {
            body: { message: "429 Too Many Requests" },
            headers: { "retry-after": "120" },
            status: 429,
          }
        : undefined,
  });
  const work = add("work");
  const home = add("home", 9, "gitlab.com");
  await look("mergeRequests");
  limited = true;
  work.later(MINUTE);
  work.mergeRequest();
  home.later(MINUTE);
  home.mergeRequest({ author: person(9) });
  const { looks } = await look("mergeRequests");
  assert.ok(looks?.find(({ key }) => key === "work")?.failed !== undefined);
  assert.deepEqual(
    take().map((event) => mrIn(event).account),
    ["home"]
  );
  // What waited goes out once GitLab answers again.
  limited = false;
  await look("mergeRequests");
  assert.deepEqual(
    take().map((event) => mrIn(event).account),
    ["work"]
  );
  assert.ok(sent.some(({ query }) => query?.reviewer_id === "9"));

  const named = world({ eventAccounts: ["home"] });
  named.add("work");
  named.add("home");
  await named.look("issues");
  assert.deepEqual(
    [...new Set(named.sent.map(({ account }) => account))],
    ["home"]
  );

  // What stands in the list when it cannot be read is nobody's name.
  const unread = world({ eventAccounts: NONE });
  unread.add("work");
  await unread.look("issues");
  assert.deepEqual(unread.sent, []);
});

test("GitLab's limit fails the poll with the wait it asked for", async () => {
  const { add, run } = world({
    instead: () => ({
      body: { message: "429 Too Many Requests" },
      headers: { "retry-after": "120" },
      status: 429,
    }),
  });
  add("work");
  const failure = await run(Effect.flip(call(mergeRequestEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);
});

test("a look that GitLab sends on fails, and the next one has what changed meanwhile", async () => {
  let isSentOn = false;
  const { add, look, run, take } = world({
    instead: () =>
      isSentOn
        ? {
            body: null,
            headers: { location: "https://other.example.com/" },
            status: 302,
          }
        : undefined,
  });
  const gitlab = add("work");
  await look("mergeRequests");
  gitlab.later(MINUTE);
  const { iid } = gitlab.mergeRequest();
  isSentOn = true;
  const failure = await run(Effect.flip(call(mergeRequestEvents.spec, {})));
  assert.equal(failure._tag, "PollFailed");
  assert.deepEqual(take(), []);
  isSentOn = false;
  await look("mergeRequests");
  assert.deepEqual(
    take().map((event) => mrIn(event).iid),
    [iid]
  );
});

test("no look follows a redirect", async () => {
  const { add, look, sent } = world();
  const gitlab = add("work");
  gitlab.mergeRequest();
  for (const event of ["mergeRequests", "issues", "pipelines"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- the looks take turns, as they do in the worker.
    await look(event);
  }
  assert.ok(sent.length > 3);
  assert.deepEqual(
    [...new Set(sent.map(({ redirects }) => redirects))],
    ["none"]
  );
});

test("an account name that means another person, or another GitLab, starts from now", async () => {
  const { add, connected, look, take } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  gitlab.later(MINUTE);
  gitlab.mergeRequest();
  // The same user id at another GitLab is somebody else.
  connected.change("work", { site: "gitlab.com" });
  const { looks } = await look("mergeRequests");
  assert.equal(looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(take(), []);
});

test("a cursor that cannot be read starts from now, and says so", async () => {
  const { add, look, state, take } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  const slot = {
    key: "gitlab::on-merge-request-changed/work",
    scope: "changes",
  };
  const kept = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(state("state::get", slot)?.value);
  state("state::set", { ...slot, value: { ...kept, cursor: "nonsense" } });
  gitlab.later(MINUTE);
  gitlab.mergeRequest();
  const { looks } = await look("mergeRequests");
  assert.equal(looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(take(), []);
});

test("no title, text or name is in an event, a log line or what is kept", async () => {
  const { add, kept, look, raised, state } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  await look("issues");
  gitlab.later(MINUTE);
  gitlab.merge(gitlab.mergeRequest(), other);
  gitlab.close(gitlab.issue(), other);
  await look("mergeRequests");
  await look("issues");
  assert.equal(raised.length, 2);
  const cursor = state("state::get", {
    key: "gitlab::on-issue-changed/work",
    scope: "changes",
  })?.value;
  const written = `${JSON.stringify([raised, cursor])}${kept()}`;
  assert.ok(JSON.stringify(cursor).includes("seen"));
  assert.ok(!written.includes(WORDS));
});

test("what is kept of an account goes when the person removes it, another account's stays", async () => {
  const { add, connected, look, run, state } = world();
  add("work");
  add("home");
  for (const event of ["mergeRequests", "issues", "pipelines"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one look at a time.
    await look(event);
  }
  const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
  const keys = () =>
    Schema.decodeUnknownSync(Listed)(
      state("state::list_keys", { scope: "changes" })?.value
    ).keys.toSorted();
  assert.deepEqual(
    keys(),
    [...recordsOf("home"), ...recordsOf("work")].toSorted()
  );
  connected.remove("work");
  await run(
    call(onAccountRemoved, {
      input: { account: "work", service: "gitlab", status: "removed" },
    })
  );
  assert.deepEqual(keys(), recordsOf("home").toSorted());
});

test("connect passes on when GitLab answered, which the events go on from", () => {
  assert.equal(service.service.api.pass_headers?.includes("date"), true);
});
