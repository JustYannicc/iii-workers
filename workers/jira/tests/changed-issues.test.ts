// How a site is read on (src/changed-issues.ts), through the event: long lists, many changes in one
// minute, a list that changes while it is read, and a search that is behind the issues. Every change
// comes, and none for ever.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { IssueChanged } from "../src/contracts.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(IssueChanged);
const idsOf = (events: readonly unknown[]) =>
  events
    .map((event) => eventIn(event).issue_id)
    .toSorted((a, b) => Number(a) - Number(b));
const Search = Schema.Struct({
  jql: Schema.String,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const searchesIn = (sent: ReturnType<typeof eventsWorld>["sent"]) =>
  sent.flatMap(({ body, path }) =>
    path.endsWith("/search/jql") ? [Schema.decodeUnknownSync(Search)(body)] : []
  );
const range = (length: number) => Array.from({ length }, (_, n) => n);
const MINUTE = 60;
const HOUR = 3600;

test("the query names the time as a number, ten minutes before Jira last answered", async () => {
  const { add, clock, look, sent } = world();
  add("work");
  await look();
  const from = clock.time() - 10 * MINUTE * 1000;
  clock.later(HOUR);
  await look();
  assert.deepEqual(
    searchesIn(sent).map(({ jql }) => jql),
    [
      "(reporter = currentUser() OR assignee = currentUser() OR watcher = currentUser()) ORDER BY updated DESC",
      `(reporter = currentUser() OR assignee = currentUser() OR watcher = currentUser()) AND updated >= ${from} ORDER BY updated ASC, key ASC`,
    ]
  );
});

test("more changes than a page holds are read on by their time, one search a look, each once", async () => {
  const { add, clock, look, lookOn, sent, take } = world();
  const { first: jira } = add("work");
  await look();
  const made = range(170).map(() => {
    clock.later(MINUTE);
    return jira.issue();
  });
  sent.splice(0);
  await lookOn();
  assert.deepEqual(
    idsOf(take()),
    made.map(({ id }) => id)
  );
  // By page only once it reaches the last minutes, where an issue's time says little of its place.
  assert.ok(
    searchesIn(sent)
      .slice(0, 6)
      .every(({ nextPageToken }) => nextPageToken === undefined)
  );
  await look();
  assert.deepEqual(take(), []);
});

test("changes of one minute, more than a page holds, all come, once", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: jira } = add("work");
  await look();
  clock.later(MINUTE);
  const made = range(130).map(() => {
    clock.later(0.4);
    return jira.issue();
  });
  clock.later(MINUTE);
  made.push(jira.issue());
  await lookOn();
  assert.deepEqual(
    idsOf(take()),
    made.map(({ id }) => id)
  );
  await lookOn();
  assert.deepEqual(take(), []);
});

test("one changing while pages of one minute are read moves no other past them", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  await look();
  clock.later(MINUTE);
  const made = range(130).map(() => jira.issue());
  clock.later(MINUTE);
  let more = true;
  for (let looks = 0; more && looks < 90; looks += 1) {
    // One of the first page's leaves the others a place further up, each time.
    const moving = made[looks];
    if (moving !== undefined && looks < 6) {
      jira.touch(moving);
    }
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    ({ more } = await look());
  }
  assert.equal(more, false);
  assert.deepEqual(
    [...new Set(idsOf(take()))],
    made.map(({ id }) => id)
  );
});

test("a change the search shows minutes late, after a later one, is not missed", async () => {
  const { add, clock, look, take } = world();
  const { first: jira } = add("work");
  const old = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.searchBehind(true);
  const late = jira.issue();
  jira.move(old, "done", "bob");
  await look();
  assert.deepEqual(take(), []);
  // Another issue's change is there at once: the index holds no order.
  clock.later(MINUTE);
  const first = jira.issue();
  jira.showsAlready(first);
  for (const _ of range(8)) {
    clock.later(MINUTE);
    // oxlint-disable-next-line no-await-in-loop -- one look a minute.
    await look();
  }
  jira.searchBehind(false);
  await look();
  const events = take().map((event) => eventIn(event));
  assert.deepEqual(
    events.map(({ issue_id, kind }) => ({ issue_id, kind })),
    [
      { issue_id: old.id, kind: "done" },
      { issue_id: late.id, kind: "created" },
      { issue_id: first.id, kind: "created" },
    ].toSorted((a, b) => Number(a.issue_id) - Number(b.issue_id))
  );
});

test("an issue the search shows newer than where it stands skips none after it", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: jira } = add("work");
  await look();
  const made = range(120).map(() => {
    clock.later(MINUTE);
    return jira.issue();
  });
  // The last of the first page changed this moment; the search still has it at its old place.
  const last = made.at(24);
  assert.ok(last !== undefined);
  jira.searchBehind(true);
  clock.later(MINUTE);
  jira.touch(last);
  jira.showsAlready(last);
  await lookOn();
  assert.deepEqual(
    [...new Set(idsOf(take()))],
    made.map(({ id }) => id)
  );
});

test("a page whose last issues all changed just now skips none after them", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: jira } = add("work");
  await look();
  const made = range(120).map(() => {
    clock.later(MINUTE);
    return jira.issue();
  });
  clock.later(HOUR);
  jira.searchBehind(true);
  for (const each of made.slice(18, 25)) {
    jira.touch(each);
    jira.showsAlready(each);
  }
  await lookOn();
  assert.deepEqual(
    [...new Set(idsOf(take()))],
    made.map(({ id }) => id)
  );
});

test("nor does one near the end of reading on after an absence", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: jira } = add("work");
  await look();
  clock.later(HOUR);
  // From nineteen minutes ago to nine: the first page is honest and leads into the last twenty.
  const made = range(120).map(() => {
    clock.later(5);
    return jira.issue();
  });
  clock.later(9 * MINUTE);
  jira.searchBehind(true);
  for (const each of made.slice(32, 50)) {
    jira.touch(each);
    jira.showsAlready(each);
  }
  await lookOn();
  assert.deepEqual(
    [...new Set(idsOf(take()))],
    made.map(({ id }) => id)
  );
});

test("a site where something always changes is read to its end, and the others have their turn", async () => {
  let isBusy = false;
  let turn = 0;
  const { add, clock, look, lookOn, take } = world({
    instead: ({ path }) => {
      if (isBusy && path === "/ex/jira/cloud-1/rest/api/3/search/jql") {
        change();
      }
    },
  });
  const { first: busy, sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  const issues = range(100).map(() => busy.issue());
  const change = () => {
    clock.later(3);
    for (const next of issues.slice(turn % 100, (turn % 100) + 1)) {
      busy.touch(next);
    }
    turn += 1;
  };
  clock.later(HOUR);
  await look();
  for (const _ of range(100)) {
    change();
  }
  // From here on, one more changes at every search.
  isBusy = true;
  await lookOn();
  take();
  sites.get("cloud-2")?.issue();
  assert.ok((await lookOn()) <= 12);
  assert.ok(take().some((event) => eventIn(event).site === "cloud-2"));
  // Many of one minute, which only the page's token leads through.
  clock.later(MINUTE);
  for (const each of issues) {
    busy.touch(each);
  }
  assert.ok((await lookOn()) <= 25);
});

test("what was told while a long absence is read on is not told again", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: jira } = add("work");
  const old = jira.issue();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  jira.move(old, "done", "bob");
  const early = jira.issue();
  for (const _ of range(120)) {
    clock.later(MINUTE);
    jira.issue();
  }
  await look();
  await look();
  jira.touch(old);
  jira.touch(early);
  await lookOn();
  const kindsOf = (id: string) =>
    told.filter(({ issue_id }) => issue_id === id).map(({ kind }) => kind);
  const told = take().map((event) => eventIn(event));
  assert.deepEqual(kindsOf(old.id), ["done", "changed"]);
  assert.deepEqual(kindsOf(early.id), ["created", "changed"]);
});

test("a page token Jira no longer takes, or that leads to itself, starts the walk again at the next tick", async () => {
  let answering: "itself" | "refused" | undefined;
  const { add, clock, look, lookOn, take } = world({
    instead: ({ body, path }) => {
      if (!path.endsWith("/search/jql") || answering === undefined) {
        return;
      }
      const { nextPageToken } = Schema.decodeUnknownSync(Search)(body);
      if (nextPageToken === undefined) {
        return;
      }
      return answering === "refused"
        ? { body: null, status: 400 }
        : { body: { issues: [], nextPageToken }, status: 200 };
    },
  });
  const { first: jira } = add("work");
  await look();
  clock.later(MINUTE);
  const made = range(70).map(() => jira.issue());
  // On to their minute, then its first page.
  await look();
  const started = await look();
  assert.equal(started.more, true);
  for (const [how, code] of [
    ["refused", "page_token_dropped"],
    ["itself", "page_leads_nowhere"],
  ] as const) {
    answering = how;
    // oxlint-disable-next-line no-await-in-loop -- one way after the other.
    const { looks, more } = await look();
    assert.deepEqual(looks?.[0]?.said, [code]);
    assert.equal(more, false);
    answering = undefined;
    // The first page again, up to its token.
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await look();
  }
  await lookOn();
  assert.deepEqual(
    idsOf(take()),
    made.map(({ id }) => id)
  );
});

test("what was read stays small once its minutes are over", async () => {
  const { add, clock, look, lookOn, state } = world();
  const { first: jira } = add("work");
  await look();
  clock.later(MINUTE);
  for (const _ of range(60)) {
    jira.issue();
  }
  await lookOn();
  clock.later(HOUR);
  await lookOn();
  const Kept = Schema.Struct({
    cursor: Schema.fromJsonString(
      Schema.Struct({
        sites: Schema.Record(
          Schema.String,
          Schema.Struct({ place: Schema.Struct({ seen: Schema.Json }) })
        ),
      })
    ),
  });
  const { cursor } = Schema.decodeUnknownSync(Kept)(
    state("state::get", {
      key: "jira::on-issue-changed/work",
      scope: "changes",
    })?.value
  );
  assert.deepEqual(cursor.sites["cloud-1"]?.place.seen, {});
});
