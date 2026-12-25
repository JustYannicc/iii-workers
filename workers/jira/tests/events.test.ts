// Issues that changed, from Jira's search to the event: where a first look starts, what each kind is
// and carries, and what is left out. How a site is read on is in changed-issues.test.ts; the loop
// around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { IssueChanged, onAccountRemoved } from "../src/contracts.ts";
import { issueEvents } from "../src/events.ts";
import { service } from "../src/service.ts";
import { eventsWorld, placeOf } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { WORDS } from "./fake-issues.ts";
import type { FakeIssue, FakeSite } from "./fake-issues.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(IssueChanged);
const kindsOf = (events: readonly unknown[]) =>
  events
    .map((event) => eventIn(event))
    .toSorted((a, b) => Number(a.issue_id) - Number(b.issue_id))
    .map(({ by_account, issue_id, kind }) => ({ by_account, issue_id, kind }));
const MINUTE = 60;
const HOUR = 3600;
const API = "/ex/jira/cloud-1/rest/api/3";
const recordsOf = (account: string) => [
  `jira::on-issue-changed/${account}`,
  `jira::on-issue-changed/${account}#due`,
];

test("the first look starts from now, then an issue is an event for each thing that happens to it", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  jira.issue();
  clock.later(HOUR);
  const started = await look();
  assert.equal(started.emitted, 0);

  clock.later(MINUTE);
  const mine = jira.issue();
  const created = clock.iso();
  await look();
  assert.deepEqual(take(), [
    {
      account: "work",
      at: created,
      by_account: true,
      event_id: `work/cloud-1/${mine.id}/${created}`,
      issue_id: mine.id,
      kind: "created",
      site: "cloud-1",
    },
  ]);

  const comments: string[] = [];
  const happenings: (() => void)[] = [
    () => {
      jira.move(mine, "indeterminate", "ada");
    },
    () => {
      comments.push(jira.comment(mine, "bob"));
    },
    () => {
      jira.touch(mine);
    },
    () => {
      jira.move(mine, "done", "bob");
    },
    () => {
      jira.touch(mine);
    },
    () => {
      jira.move(mine, "new", "bob");
    },
  ];
  for (const happens of happenings) {
    clock.later(MINUTE);
    happens();
    // oxlint-disable-next-line no-await-in-loop -- one thing after another, a look after each.
    await look();
    // Nothing happened: nothing again, though the last minutes are read twice.
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await look();
  }
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .map(({ by_account, comment_id, kind }) => [
        kind,
        by_account,
        comment_id,
      ]),
    [
      ["status_changed", true, undefined],
      ["commented", false, comments[0]],
      ["changed", undefined, undefined],
      ["done", false, undefined],
      ["changed", undefined, undefined],
      ["status_changed", false, undefined],
    ]
  );
});

test("an issue counts when the account reported it, is assigned or watches, once, and no other does", async () => {
  const { add, clock, look, sent, take } = world();
  const { first: jira } = add("work");
  const others = { creator: "bob", reporter: "bob" };
  await look();
  clock.later(MINUTE);
  jira.issue(others);
  const mine = [
    jira.issue({ ...others, reporter: "ada" }),
    jira.issue({ ...others, assignee: "ada" }),
    jira.issue({ ...others, watchers: ["bob", "ada"] }),
    jira.issue({ assignee: "ada", watchers: ["ada"] }),
  ];
  sent.splice(0);
  await look();
  assert.deepEqual(
    kindsOf(take()),
    mine.map(({ creator, id }) => ({
      by_account: creator === "ada",
      issue_id: id,
      kind: "created",
    }))
  );
  // One search for all three ways, one read of the status moves of what it found.
  assert.deepEqual(sent.map(wentTo), [
    `POST ${API}/search/jql`,
    `POST ${API}/changelog/bulkfetch`,
  ]);
});

test("what happened between two looks is one event, for the most of it", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const old = [jira.issue(), jira.issue(), jira.issue()] as const;
  clock.later(HOUR);
  await look();
  clock.later(10);
  const quick = jira.issue();
  jira.comment(quick, "bob");
  jira.move(quick, "done", "bob");
  const begun = jira.issue();
  jira.move(begun, "indeterminate", "ada");
  // Done and taken back; moved, then commented on; commented on, then its label changed.
  jira.move(old[0], "done", "ada");
  jira.move(old[1], "indeterminate", "bob");
  jira.comment(old[2], "bob");
  clock.later(10);
  jira.move(old[0], "new", "bob");
  jira.comment(old[1], "bob");
  jira.touch(old[2]);
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: false, issue_id: old[0].id, kind: "status_changed" },
    { by_account: false, issue_id: old[1].id, kind: "status_changed" },
    { by_account: false, issue_id: old[2].id, kind: "commented" },
    { by_account: false, issue_id: quick.id, kind: "done" },
    { by_account: true, issue_id: begun.id, kind: "created" },
  ]);
});

test("a move the search does not show yet is told by the look that finds it", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const old = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.touch(old);
  const fresh = jira.issue();
  jira.searchBehind(true);
  clock.later(5);
  jira.move(old, "done", "bob");
  jira.move(fresh, "done", "bob");
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: undefined, issue_id: old.id, kind: "changed" },
    { by_account: true, issue_id: fresh.id, kind: "created" },
  ]);
  jira.searchBehind(false);
  clock.later(MINUTE);
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: false, issue_id: old.id, kind: "done" },
    { by_account: false, issue_id: fresh.id, kind: "done" },
  ]);
});

test("a comment told before the search showed the one after it is not told again", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const issue = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.touch(issue);
  jira.searchBehind(true);
  clock.later(5);
  const theirs = jira.comment(issue, "bob");
  clock.later(5);
  jira.comment(issue, "ada");
  await look();
  jira.searchBehind(false);
  clock.later(MINUTE);
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .map(({ comment_id, kind }) => [kind, comment_id]),
    [
      ["commented", theirs],
      ["changed", undefined],
    ]
  );
});

test("a later comment counts whatever its id is", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const issue = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.comment(issue, "bob");
  await look();
  clock.later(MINUTE);
  jira.comment(issue, "bob", "5");
  await look();
  assert.deepEqual(
    take().map((event) => eventIn(event).kind),
    ["commented", "commented"]
  );
});

test("status moves Jira could not give once are asked for again, and an odd entry costs only itself", async () => {
  let failing = 1;
  const { add, clock, look, take } = world({
    instead: ({ path }) => {
      if (!path.endsWith("/bulkfetch") || failing === 0) {
        return;
      }
      failing -= 1;
      return { body: null, status: 503 };
    },
  });
  const { first: jira } = add("work");
  jira.oddChangelog();
  const issue = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.move(issue, "done", "bob");
  await look();
  assert.equal(failing, 0);
  assert.deepEqual(kindsOf(take()), [
    { by_account: false, issue_id: issue.id, kind: "done" },
  ]);
});

test("a slow Jira gives its status moves for a while, never past the look's time", async () => {
  let ahead = 0;
  const { add, clock, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      ahead += path.endsWith("/bulkfetch") ? 29_000 : 0;
    },
  });
  const { first: jira } = add("work");
  jira.shortChangelogs(1);
  const issue = jira.issue();
  for (const to of ["indeterminate", "new", "indeterminate"] as const) {
    clock.later(HOUR);
    jira.move(issue, to, "ada");
  }
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.touch(issue);
  await look();
  assert.equal(
    sent.filter(({ path }) => path.endsWith("/bulkfetch")).length,
    2
  );
  assert.equal(take().length, 1);
});

test("old moves and comments are not told as new, in whatever order Jira gives them", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const old = jira.issue();
  jira.move(old, "done", "bob");
  clock.later(HOUR);
  jira.move(old, "new", "bob");
  jira.comment(old, "bob");
  clock.later(24 * HOUR);
  const recent = jira.issue();
  clock.later(MINUTE);
  jira.comment(recent, "bob");
  jira.move(recent, "done", "bob");
  clock.later(MINUTE);
  await look();
  clock.later(MINUTE);
  jira.touch(old);
  jira.touch(recent);
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: undefined, issue_id: old.id, kind: "changed" },
    { by_account: undefined, issue_id: recent.id, kind: "changed" },
  ]);
});

test("a move or a comment Jira dates a moment after the change it made is told once", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const moved = jira.issue();
  const said = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  const early = { updated: clock.time() };
  clock.later(1);
  jira.move(moved, "done", "bob");
  jira.comment(said, "bob");
  Object.assign(moved, early);
  Object.assign(said, early);
  jira.searchBehind(false);
  await look();
  for (const _ of ["a label", "another"]) {
    clock.later(MINUTE);
    jira.touch(moved);
    jira.touch(said);
    // oxlint-disable-next-line no-await-in-loop -- a look after each change.
    await look();
  }
  assert.deepEqual(
    take().map((event) => eventIn(event).kind),
    ["done", "commented", "changed", "changed", "changed", "changed"]
  );
});

test("a comment by somebody else is not hidden by the account's own after it", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const both = jira.issue();
  const own = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  const theirs = jira.comment(both, "bob");
  clock.later(1);
  jira.comment(both, "ada");
  const mine = jira.comment(own, "ada");
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .map(({ by_account, comment_id }) => ({ by_account, comment_id })),
    [
      { by_account: false, comment_id: theirs },
      { by_account: true, comment_id: mine },
    ]
  );
});

test("an issue Jira always fails on is changed and holds up no other, and its words stay out", async () => {
  let broken = "";
  let noMoves = false;
  const { add, clock, kept, look, take } = world({
    instead: ({ path }) => {
      const { rest } = placeOf(path);
      return (rest === `/issue/${broken}/comment` && broken !== "") ||
        (noMoves && rest === "/changelog/bulkfetch")
        ? { body: { errorMessages: [WORDS] }, status: 500 }
        : undefined;
    },
  });
  const { first: jira } = add("work");
  const bad = jira.issue();
  const good = jira.issue();
  clock.later(HOUR);
  await look();
  broken = bad.id;
  clock.later(MINUTE);
  jira.comment(bad, "bob");
  jira.comment(good, "bob");
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: undefined, issue_id: bad.id, kind: "changed" },
    { by_account: false, issue_id: good.id, kind: "commented" },
  ]);
  // Without the moves, a creation and a comment can still be told.
  noMoves = true;
  clock.later(MINUTE);
  const fresh = jira.issue();
  jira.move(good, "done", "bob");
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: undefined, issue_id: good.id, kind: "changed" },
    { by_account: true, issue_id: fresh.id, kind: "created" },
  ]);
  assert.ok(!kept().includes(WORDS));
});

test("a slow Jira is asked about comments for a while, and the rest is changed", async () => {
  let ahead = 0;
  // Jira's own answers, late.
  const comments: undefined[] = [];
  const { add, clock, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      if (!path.endsWith("/comment")) {
        return;
      }
      ahead += 25_000;
      comments.shift();
    },
  });
  const { first: jira } = add("work");
  const issues = Array.from({ length: 6 }, () => jira.issue());
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  for (const issue of issues) {
    jira.comment(issue, "bob");
  }
  await look();
  assert.equal(sent.filter(({ path }) => path.endsWith("/comment")).length, 2);
  assert.deepEqual(
    take().map((event) => eventIn(event).kind),
    ["commented", "commented", "changed", "changed", "changed", "changed"]
  );
});

test("status moves over several pages are read to the newest", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  jira.shortChangelogs(2);
  const issue = jira.issue();
  for (const to of ["indeterminate", "new", "indeterminate"] as const) {
    clock.later(HOUR);
    jira.move(issue, to, "ada");
  }
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.move(issue, "done", "bob");
  await look();
  assert.deepEqual(kindsOf(take()), [
    { by_account: false, issue_id: issue.id, kind: "done" },
  ]);
});

test("an odd record is said and passed over, and an odd field costs only itself", async () => {
  let odd = false;
  const { add, look, take } = world({
    instead: ({ path }) =>
      odd && path.endsWith("/search/jql")
        ? {
            body: {
              isLast: true,
              issues: [
                { fields: { updated: "2026-12-20T10:01:00.000+0000" }, id: 7 },
                { fields: { updated: "soon" }, id: "8" },
                "nothing",
                {
                  fields: {
                    created: {},
                    creator: "gone",
                    status: null,
                    // A person whose time zone is two hours ahead.
                    updated: "2026-12-20T12:01:00.123+0200",
                  },
                  id: "9",
                },
              ],
            },
            status: 200,
          }
        : undefined,
  });
  add("work");
  await look();
  odd = true;
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.codes, ["unreadable"]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: "2026-12-20T10:01:00.123Z",
      event_id: "work/cloud-1/9/2026-12-20T10:01:00.123Z",
      issue_id: "9",
      kind: "changed",
      site: "cloud-1",
    },
  ]);
});

test("every site of an account is looked at, and one that fails holds up no other and loses nothing", async () => {
  let down = false;
  const { add, clock, look, take } = world({
    instead: ({ path }) =>
      down && placeOf(path).site === "cloud-1"
        ? { body: { message: WORDS }, status: 503 }
        : undefined,
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  clock.later(MINUTE);
  down = true;
  // The same id at both sites: two issues.
  const made = [...sites.values()].map((site) => site.issue());
  assert.equal(made[0]?.id, made[1]?.id);
  const { looks, more } = await look();
  assert.deepEqual(looks?.[0]?.said, ["site_failed"]);
  assert.equal(more, false);
  assert.deepEqual(
    take().map((event) => eventIn(event).site),
    ["cloud-2"]
  );
  down = false;
  clock.later(HOUR);
  await look();
  assert.deepEqual(
    take().map((event) => eventIn(event).site),
    ["cloud-1"]
  );
});

test("sites that never answer keep no other from its turn", async () => {
  let ahead = 0;
  let hanging = false;
  const { add, clock, look, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      const { rest, site } = placeOf(path);
      if (!hanging || site === "cloud-3" || rest !== "/search/jql") {
        return;
      }
      ahead += 30_000;
      return { body: null, status: 504 };
    },
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2", "cloud-3"]);
  await look();
  hanging = true;
  clock.later(MINUTE);
  const made = sites.get("cloud-3")?.issue();
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["site_failed", "sites_left"]);
  await look();
  assert.deepEqual(
    take().map((event) => eventIn(event).issue_id),
    [made?.id]
  );
});

test("sites with much to tell are asked once for it", async () => {
  const { add, clock, look, sent, take } = world();
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  clock.later(MINUTE);
  for (const site of sites.values()) {
    for (let made = 0; made < 24; made += 1) {
      site.issue();
    }
  }
  sent.splice(0);
  await look();
  assert.equal(take().length, 48);
  await look();
  assert.deepEqual(take(), []);
  // A search each and the moves, then a search each.
  assert.equal(
    sent.filter(({ path }) => path.startsWith("/ex/jira/")).length,
    6
  );
});

test("a list of sites that cannot be had fails the look in words of its own", async () => {
  const { add, run } = world({
    instead: ({ path }) =>
      path === "/oauth/token/accessible-resources"
        ? { body: { message: WORDS }, status: 503 }
        : undefined,
  });
  add("work");
  const failure = await run(Effect.flip(call(issueEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.match(
    failure.reason,
    /^the account's Jira sites could not be listed \([A-Za-z]+\)$/u
  );
});

test("a site that fails while it has more to read is not asked without end", async () => {
  let down = false;
  const { add, clock, look, lookOn, take } = world({
    instead: ({ path }) =>
      down && placeOf(path).site === "cloud-1"
        ? { body: null, status: 500 }
        : undefined,
  });
  const { first, sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  clock.later(MINUTE);
  for (let made = 0; made < 120; made += 1) {
    clock.later(MINUTE);
    first.issue();
  }
  const started = await look();
  assert.equal(started.more, true);
  const before = take().length;
  down = true;
  sites.get("cloud-2")?.issue();
  const failed = await look();
  assert.equal(failed.more, false);
  assert.deepEqual(failed.looks?.[0]?.said, ["site_failed"]);
  take();
  await look();
  assert.deepEqual(
    take().map((event) => eventIn(event).site),
    ["cloud-2"]
  );
  down = false;
  await lookOn();
  assert.equal(
    before + new Set(take().map((event) => eventIn(event).event_id)).size,
    120
  );
});

test("a site the account comes to reach starts from now", async () => {
  // Atlassian's list of sites is kept for a minute.
  let ahead = 0;
  const { add, clock, look, take } = world({ ahead: () => ahead });
  const { sites } = add("work");
  await look();
  clock.later(MINUTE);
  const there = add("other", "ada", ["cloud-2"]).first;
  there.issue();
  sites.set("cloud-2", there);
  ahead = 61_000;
  await look();
  assert.deepEqual(take(), []);
  clock.later(MINUTE);
  const next = there.issue();
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .flatMap((event) => (event.account === "work" ? [event.issue_id] : [])),
    [next.id]
  );
});

test("a site that takes no question about watched issues still reports the others", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  jira.watchingOff();
  await look();
  clock.later(MINUTE);
  const mine = jira.issue();
  jira.issue({ creator: "bob", reporter: "bob", watchers: ["ada"] });
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["watched_left_out"]);
  assert.deepEqual(
    take().map((event) => eventIn(event).issue_id),
    [mine.id]
  );
});

test("each account is looked at by itself, or only those the settings name, and a limit holds one alone", async () => {
  let limited = false;
  const { add, clock, look, take } = world({
    instead: ({ account, path }) =>
      limited && account === "work" && path.endsWith("/bulkfetch")
        ? { body: null, headers: { "retry-after": "120" }, status: 429 }
        : undefined,
  });
  const { first: work } = add("work");
  const { first: home } = add("home", "bob");
  await look();
  limited = true;
  clock.later(MINUTE);
  work.issue();
  home.issue({ creator: "bob", reporter: "bob" });
  const { looks } = await look();
  assert.ok(looks?.find(({ key }) => key === "work")?.failed !== undefined);
  assert.deepEqual(
    take().map((event) => eventIn(event).account),
    ["home"]
  );
  // What waited goes out once Jira answers again.
  limited = false;
  await look();
  assert.deepEqual(
    take().map((event) => eventIn(event).account),
    ["work"]
  );

  const named = world({ eventAccounts: ["home"] });
  named.add("work");
  named.add("home");
  await named.look();
  assert.deepEqual(
    [...new Set(named.sent.map(({ account }) => account))],
    ["home"]
  );
});

test("Jira's limit fails the poll with the wait it asked for", async () => {
  const { add, run } = world({
    instead: ({ path }) =>
      path.endsWith("/search/jql")
        ? { body: null, headers: { "retry-after": "120" }, status: 429 }
        : undefined,
  });
  add("work", "ada", ["cloud-1", "cloud-2"]);
  const failure = await run(Effect.flip(call(issueEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);
});

test("an account name that means another person starts from now", async () => {
  const { add, clock, connected, look, take } = world();
  const { first: jira } = add("work");
  await look();
  clock.later(MINUTE);
  jira.issue();
  connected.change("work", { identity: { id: "bob", name: "bob" } });
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(take(), []);
});

test("a cursor that cannot be read starts from now, and says so", async () => {
  const { add, clock, look, state, take } = world();
  const { first: jira } = add("work");
  await look();
  const slot = { key: "jira::on-issue-changed/work", scope: "changes" };
  const kept = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(state("state::get", slot)?.value);
  state("state::set", { ...slot, value: { ...kept, cursor: "nonsense" } });
  clock.later(MINUTE);
  jira.issue();
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(take(), []);
});

const everything = (jira: FakeSite, issue: FakeIssue) => {
  jira.comment(issue, "bob");
  jira.move(jira.issue(), "done", "bob");
  jira.issue();
};

test("no summary, comment, status or name is in an event, a log line or what is kept", async () => {
  const { add, clock, kept, look, raised, state } = world();
  const { first: jira } = add("work");
  const old = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  everything(jira, old);
  await look();
  assert.equal(raised.length, 3);
  const cursor = state("state::get", {
    key: "jira::on-issue-changed/work",
    scope: "changes",
  })?.value;
  const written = `${JSON.stringify([raised, cursor])}${kept()}`;
  assert.ok(JSON.stringify(cursor).includes("seen"));
  assert.ok(!written.includes(WORDS));
  // The key names the project, which can be a customer.
  assert.ok(!written.includes("PROJ-"));
});

test("what is kept of an account goes when the person removes it, another account's stays", async () => {
  const { add, connected, look, run, state } = world();
  add("work");
  add("home", "bob");
  await look();
  const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
  const keys = () =>
    Schema.decodeUnknownSync(Listed)(
      state("state::list_keys", { scope: "changes" })?.value
    ).keys.toSorted();
  assert.deepEqual(keys(), [...recordsOf("home"), ...recordsOf("work")]);
  connected.remove("work");
  await run(
    call(onAccountRemoved, {
      input: { account: "work", service: "atlassian", status: "removed" },
    })
  );
  assert.deepEqual(keys(), recordsOf("home"));
});

test("connect passes on when Jira answered, which the events go on from", () => {
  assert.equal(service.service.api.pass_headers?.includes("date"), true);
});
