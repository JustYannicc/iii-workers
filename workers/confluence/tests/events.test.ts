// Pages and blog posts that changed, from Confluence's lists to the events: where a first look starts,
// what each kind is and carries, what is left out, and how several sites share a look. How one list is
// read on is in changed-content.test.ts; the loop around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { wentTo } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { onAccountRemoved, PageChanged } from "../src/contracts.ts";
import { pageEvents } from "../src/events.ts";
import { eventsWorld, placeOf } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { WORDS } from "./fake-content.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(PageChanged);
const idsOf = (events: readonly unknown[]) =>
  events.map((event) => eventIn(event).page_id);
const sitesOf = (events: readonly unknown[]) =>
  events.map((event) => eventIn(event).site);
const MINUTE = 60;
const HOUR = 3600;
const API = "/ex/confluence/cloud-1/wiki/api/v2";
const FEW = `GET ${API}/pages?limit=10&sort=-modified-date`;
const recordsOf = (account: string) =>
  ["blogpost", "page"].flatMap((content) => [
    `confluence::on-${content}-changed/${account}`,
    `confluence::on-${content}-changed/${account}#due`,
  ]);

test("the first look starts from now, then a page is an event for each version it gets", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  pages.add();
  clock.later(HOUR);
  const recent = pages.add();
  clock.later(5);
  const started = await look();
  assert.equal(started.emitted, 0);

  clock.later(MINUTE);
  const mine = pages.add();
  const created = clock.iso();
  await look();
  await look();
  assert.deepEqual(take(), [
    {
      account: "work",
      at: created,
      by_account: true,
      event_id: `work/cloud-1/${mine.id}/${created}`,
      kind: "created",
      page_id: mine.id,
      site: "cloud-1",
      space_id: "7",
      version: 1,
    },
  ]);

  clock.later(5);
  pages.edit(mine, "bob");
  pages.edit(recent, "ada");
  await look();
  await look();
  clock.later(HOUR);
  pages.edit(mine, "ada");
  await look();
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .map(
        ({ by_account, kind, page_id, version }) =>
          `${page_id} ${kind} ${by_account} ${version}`
      )
      .toSorted(),
    [
      `${recent.id} changed true 2`,
      `${mine.id} changed false 2`,
      `${mine.id} changed true 3`,
    ].toSorted()
  );
});

test("a blog post is an event of its own, and only the list somebody asks for is read", async () => {
  const { add, clock, look, lookAtPosts, sent, take } = world();
  const { pages, posts } = add("work").first;
  await look();
  await lookAtPosts();
  clock.later(MINUTE);
  pages.add();
  const post = posts.add({ author: "bob" });
  sent.splice(0);
  await lookAtPosts();
  assert.deepEqual(sent.map(wentTo), [
    `GET ${API}/blogposts?limit=10&sort=-modified-date`,
  ]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: clock.iso(),
      blogpost_id: post.id,
      by_account: false,
      event_id: `work/cloud-1/${post.id}/${clock.iso()}`,
      kind: "created",
      site: "cloud-1",
      space_id: "7",
      version: 1,
    },
  ]);
  sent.splice(0);
  await look();
  assert.deepEqual(sent.map(wentTo), [FEW]);
});

test("created is what was published since the last look, an old draft and one edited at once included", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  const draft = pages.add({ status: "draft" });
  const old = pages.add();
  const binned = pages.add();
  const archived = pages.add();
  clock.later(24 * HOUR);
  await look();
  clock.later(MINUTE);
  const quick = pages.add();
  clock.later(1);
  pages.edit(quick);
  draft.status = "current";
  draft.version.at = clock.time();
  pages.edit(old);
  // One that is gone before the look is not seen; an archived one is still listed.
  pages.edit(binned);
  binned.status = "trashed";
  pages.edit(archived);
  archived.status = "archived";
  pages.add({ status: "draft" });
  await look();
  assert.deepEqual(
    Object.fromEntries(
      take()
        .map((event) => eventIn(event))
        .map(({ kind, page_id }) => [page_id, kind])
    ),
    {
      [archived.id]: "changed",
      [draft.id]: "created",
      [old.id]: "changed",
      [quick.id]: "created",
    }
  );
});

test("a version's number given a second time, after one was deleted, is another change", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  const page = pages.add();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  pages.edit(page);
  await look();
  // Version 1 is deleted: version 2 is now 1, stored when it was.
  page.version.number = 1;
  clock.later(MINUTE);
  await look();
  const first = take();
  assert.equal(first.length, 1);
  clock.later(HOUR);
  pages.edit(page);
  await look();
  const events = [...first, ...take()].map((event) => eventIn(event));
  assert.deepEqual(
    events.map(({ version }) => version),
    [2, 2]
  );
  assert.equal(new Set(events.map(({ event_id }) => event_id)).size, 2);
});

test("an odd record is said and passed over, and an odd field costs only itself", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  pages.add({ odd: { id: "8", version: { createdAt: "soon", number: 2 } } });
  pages.add({ odd: "nothing" });
  pages.add({
    odd: {
      createdAt: {},
      id: "9",
      spaceId: null,
      // Another way to write a time.
      version: { createdAt: "2026-12-20T11:01:00.123+01:00", number: 4 },
    },
  });
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.codes, ["unreadable"]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: "2026-12-20T10:01:00.123Z",
      event_id: "work/cloud-1/9/2026-12-20T10:01:00.123Z",
      kind: "changed",
      page_id: "9",
      site: "cloud-1",
      version: 4,
    },
  ]);
});

test("every site is looked at, and one that fails holds up no other and loses nothing", async () => {
  let down = false;
  const { add, clock, kept, look, take } = world({
    instead: ({ path }) =>
      down && placeOf(path).site === "cloud-1"
        ? { body: { message: WORDS }, status: 503 }
        : undefined,
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  clock.later(MINUTE);
  down = true;
  // The same id at both sites: two pages.
  const made = [...sites.values()].map(({ pages }) => pages.add());
  assert.equal(made[0]?.id, made[1]?.id);
  const { looks, more } = await look();
  assert.deepEqual(looks?.[0]?.said, ["site_failed"]);
  assert.equal(more, false);
  assert.deepEqual(sitesOf(take()), ["cloud-2"]);
  down = false;
  clock.later(HOUR);
  await look();
  assert.deepEqual(sitesOf(take()), ["cloud-1"]);
  assert.ok(!kept().includes(WORDS));
});

test("sites that never answer keep no other from its turn", async () => {
  let ahead = 0;
  let hanging = false;
  const { add, clock, look, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      const { rest, site } = placeOf(path);
      if (!hanging || site === "cloud-3" || rest !== "/pages") {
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
  const made = sites.get("cloud-3")?.pages.add();
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["site_failed", "sites_left"]);
  await look();
  assert.deepEqual(idsOf(take()), [made?.id]);
});

test("a site's limit is waited for there alone, for as long as it asked and an hour at most", async () => {
  let ahead = 0;
  let wait = "300";
  let limited = true;
  const { add, clock, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) =>
      limited && placeOf(path).site === "cloud-1"
        ? { body: null, headers: { "retry-after": wait }, status: 429 }
        : undefined,
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  const askedFirst = () =>
    sent.splice(0).filter(({ path }) => placeOf(path).site === "cloud-1")
      .length;
  limited = false;
  await look();
  limited = true;
  clock.later(MINUTE);
  for (const { pages } of sites.values()) {
    pages.add();
  }
  askedFirst();
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["site_limited"]);
  assert.deepEqual(sitesOf(take()), ["cloud-2"]);
  assert.equal(askedFirst(), 1);
  ahead += 290_000;
  await look();
  assert.equal(askedFirst(), 0);
  // An odd wait of days, or a clock set back meanwhile, is no more than an hour.
  ahead += 11_000;
  wait = "900000";
  await look();
  assert.equal(askedFirst(), 1);
  limited = false;
  ahead += 3_590_000;
  await look();
  assert.equal(askedFirst(), 0);
  ahead += 11_000;
  await look();
  assert.deepEqual(sitesOf(take()), ["cloud-1"]);
});

test("a limit every site answers with is not asked of each, and the account waits for the shortest", async () => {
  let ahead = 0;
  let limited = false;
  const { add, look, run, sent } = world({
    ahead: () => ahead,
    instead: ({ path }) =>
      limited && placeOf(path).rest === "/pages"
        ? { body: null, headers: { "retry-after": "200" }, status: 429 }
        : undefined,
  });
  add("work", "ada", ["cloud-1", "cloud-2", "cloud-3"]);
  await look();
  limited = true;
  sent.splice(0);
  const first = await look();
  assert.deepEqual(first.looks?.[0]?.said, ["site_limited", "sites_left"]);
  assert.equal(sent.length, 2);
  ahead += 50_000;
  await look();
  assert.equal(sent.length, 3);
  const failure = await run(Effect.flip(call(pageEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  const { retry_after_ms = 0 } = failure;
  assert.ok(retry_after_ms > 140_000 && retry_after_ms <= 150_000);
});

test("the limit of an account's only site, or of its list of sites, is waited for, an hour at most", async () => {
  for (const [asked, reason] of [
    ["/pages", "a Confluence site did not answer (ServiceRefused 429)"],
    ["", "the account's Confluence sites could not be listed (ServiceRefused)"],
  ] as const) {
    let wait = "120";
    const { add, run } = world({
      instead: ({ path }) =>
        placeOf(path).rest === asked
          ? { body: null, headers: { "retry-after": wait }, status: 429 }
          : undefined,
    });
    add("work");
    const failure = async () =>
      await run(Effect.flip(call(pageEvents.spec, {})));
    // oxlint-disable-next-line no-await-in-loop -- one world after another.
    const first = await failure();
    assert.ok(first._tag === "PollFailed");
    assert.equal(first.reason, reason);
    assert.equal(first.retry_after_ms, 120_000);
    // Almost three years.
    wait = "90000000";
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const odd = await failure();
    assert.ok(odd._tag === "PollFailed");
    assert.equal(odd.retry_after_ms, 3_600_000);
  }
});

test("a wait that is kept ends within the hour, though this machine's clock is set back", async () => {
  let ahead = 86_400_000;
  let limited = false;
  const { add, clock, look, take } = world({
    ahead: () => ahead,
    instead: ({ path }) =>
      limited && placeOf(path).site === "cloud-1"
        ? { body: null, headers: { "retry-after": "300" }, status: 429 }
        : undefined,
  });
  const { first } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  limited = true;
  clock.later(MINUTE);
  const one = first.pages.add();
  await look();
  limited = false;
  ahead = 0;
  await look();
  assert.deepEqual(idsOf(take()), [one.id]);
});

test("a sign-in that ended fails the account, and is no single site's failure", async () => {
  let ended = false;
  const { add, clock, look, run, take } = world({
    failing: ({ path }) =>
      ended && placeOf(path).site === "cloud-1"
        ? new SignInRequired({
            account: "work",
            reason: "Atlassian ended it.",
            service: "confluence",
            sign_in_url: "https://engine.example.com/connect/start",
          })
        : undefined,
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  ended = true;
  clock.later(MINUTE);
  for (const { pages } of sites.values()) {
    pages.add();
  }
  const failure = await run(Effect.flip(call(pageEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.deepEqual(take(), []);
  ended = false;
  await look();
  assert.deepEqual(sitesOf(take()).toSorted(), ["cloud-1", "cloud-2"]);
});

test("a site that is gone is read on where it stood if it is back within a day, else from now", async () => {
  let ahead = 0;
  const hours = (many: number) => {
    ahead += many * 3_600_000;
  };
  const { add, clock, look, state, take } = world({ ahead: () => ahead });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  const there = sites.get("cloud-2");
  assert.ok(there !== undefined);
  // Nothing observed for a week: that is no absence of the site.
  await look();
  hours(24 * 7);
  clock.later(24 * 7 * HOUR);
  const week = there.pages.add();
  await look();
  assert.deepEqual(idsOf(take()), [week.id]);

  hours(1);
  sites.delete("cloud-2");
  await look();
  hours(23);
  clock.later(24 * HOUR);
  await look();
  const missed = there.pages.add();
  sites.set("cloud-2", there);
  hours(0.5);
  await look();
  assert.deepEqual(idsOf(take()), [missed.id]);

  sites.delete("cloud-2");
  // Counted from when it went, not from the last look without it.
  for (const many of [1, 13, 13]) {
    hours(many);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
  }
  clock.later(24 * HOUR);
  there.pages.add();
  const kept = state("state::get", {
    key: "confluence::on-page-changed/work",
    scope: "changes",
  })?.value;
  assert.ok(!JSON.stringify(kept).includes("cloud-2"));
  sites.set("cloud-2", there);
  hours(1);
  await look();
  assert.deepEqual(take(), []);
});

test("a site that is read on for long keeps no other from its own time", async () => {
  let ahead = 0;
  const { add, clock, look, sent, take } = world({ ahead: () => ahead });
  const { first, sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  for (let made = 0; made < 500; made += 1) {
    clock.later(MINUTE);
    first.pages.add();
  }
  const started = await look();
  assert.equal(started.more, true);
  take();
  const quiet = sites.get("cloud-2")?.pages.add();
  sent.splice(0);
  await look();
  assert.deepEqual(
    [...new Set(sent.map(({ path }) => placeOf(path).site))],
    ["cloud-1"]
  );
  assert.equal(new Set(sitesOf(take())).size, 1);
  ahead += 61_000;
  const { more } = await look();
  assert.equal(more, true);
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .filter(({ site }) => site === "cloud-2")
      .map(({ page_id }) => page_id),
    [quiet?.id]
  );
});

test("a site that fails while it has more to read is not asked without end, and is read on after", async () => {
  let down = false;
  const { add, clock, look, lookOn, take } = world({
    instead: ({ path }) =>
      down && placeOf(path).site === "cloud-1"
        ? { body: null, status: 500 }
        : undefined,
  });
  const { first } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  for (let made = 0; made < 120; made += 1) {
    clock.later(MINUTE);
    first.pages.add();
  }
  const begun = await look();
  assert.equal(begun.more, true);
  down = true;
  const failed = await look();
  assert.equal(failed.more, false);
  down = false;
  await lookOn();
  const ids = idsOf(take());
  assert.equal(ids.length, 120);
  assert.equal(new Set(ids).size, 120);
});

test("a site that goes while it has more to read does not keep the looks going", async () => {
  let ahead = 0;
  const { add, clock, look } = world({ ahead: () => ahead });
  const { first, sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await look();
  for (let made = 0; made < 120; made += 1) {
    clock.later(MINUTE);
    first.pages.add();
  }
  const begun = await look();
  assert.equal(begun.more, true);
  sites.delete("cloud-1");
  ahead += 61_000;
  const { more } = await look();
  assert.equal(more, false);
});

test("many sites with much to tell share the looks, and each is told once", async () => {
  const { add, clock, look, take } = world();
  const ids = Array.from({ length: 8 }, (_, at) => `cloud-${at + 1}`);
  const { sites } = add("work", "ada", ids);
  await look();
  clock.later(MINUTE);
  for (const { pages } of sites.values()) {
    for (let made = 0; made < 45; made += 1) {
      pages.add();
    }
  }
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["sites_left"]);
  const first = take();
  assert.equal(first.length, 270);
  await look();
  const both = [...first, ...take()].map((event) => eventIn(event).event_id);
  assert.equal(both.length, 360);
  assert.equal(new Set(both).size, 360);
  await look();
  assert.deepEqual(take(), []);
});

test("sites asked in what is now the future, a clock having been set back, keep their turns", async () => {
  let ahead = 86_400_000;
  const { add, clock, look, take } = world({ ahead: () => ahead });
  const ids = Array.from({ length: 8 }, (_, at) => `cloud-${at + 1}`);
  const { sites } = add("work", "ada", ids);
  await look();
  ahead = 0;
  // More than one look finds, each time.
  for (let ticks = 0; ticks < 4; ticks += 1) {
    clock.later(MINUTE);
    ahead += 60_000;
    for (const { pages } of sites.values()) {
      for (let made = 0; made < 45; made += 1) {
        pages.add();
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one tick after another.
    await look();
  }
  assert.deepEqual(new Set(sitesOf(take())), new Set(ids));
});

test("a wait that a site asked for is kept, though what another told does not go out", async () => {
  let limited = false;
  const { add, clock, poll, sent, take } = world({
    instead: ({ path }) =>
      limited && placeOf(path).site === "cloud-1"
        ? { body: null, headers: { "retry-after": "300" }, status: 429 }
        : undefined,
    raiseFails: () => (limited ? "TIMEOUT" : undefined),
  });
  const { sites } = add("work", "ada", ["cloud-1", "cloud-2"]);
  await poll();
  limited = true;
  clock.later(MINUTE);
  sites.get("cloud-2")?.pages.add();
  await poll();
  sent.splice(0);
  await poll();
  await poll();
  assert.deepEqual(sent, []);
  assert.deepEqual(take(), []);
});

test("a site the account comes to reach starts from now", async () => {
  // Atlassian's list of sites is kept for a minute.
  let ahead = 0;
  const { add, clock, look, take } = world({ ahead: () => ahead });
  const { sites } = add("work");
  await look();
  clock.later(MINUTE);
  const there = add("other", "ada", ["cloud-2"]).first;
  there.pages.add();
  sites.set("cloud-2", there);
  ahead = 61_000;
  await look();
  assert.deepEqual(take(), []);
  clock.later(MINUTE);
  const next = there.pages.add();
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .filter(({ account }) => account === "work")
      .map(({ page_id }) => page_id),
    [next.id]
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
  const failure = await run(Effect.flip(call(pageEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.match(
    failure.reason,
    /^the account's Confluence sites could not be listed \([A-Za-z]+\)$/u
  );
});

test("each account is looked at by itself, or only those the settings name", async () => {
  const { add, clock, look, take } = world();
  const work = add("work").first;
  const home = add("home", "eve").first;
  await look();
  clock.later(MINUTE);
  work.pages.add({ author: "eve" });
  home.pages.add({ author: "eve" });
  await look();
  assert.deepEqual(
    take()
      .map((event) => eventIn(event))
      .map(({ account, by_account }) => `${account} ${by_account}`)
      .toSorted(),
    ["home true", "work false"]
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

test("an account name that means another person starts from now", async () => {
  const { add, clock, connected, look, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  pages.add();
  connected.change("work", { identity: { id: "bob", name: "bob" } });
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(take(), []);
});

test("a cursor that cannot be read starts from now, and says so", async () => {
  const { add, clock, look, state, take } = world();
  const { pages } = add("work").first;
  await look();
  const slot = { key: "confluence::on-page-changed/work", scope: "changes" };
  const kept = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(state("state::get", slot)?.value);
  state("state::set", { ...slot, value: { ...kept, cursor: "nonsense" } });
  clock.later(MINUTE);
  pages.add();
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(take(), []);
});

test("no title, message, address or person is in an event, a log line or what is kept", async () => {
  const { add, clock, kept, look, raised, state } = world();
  const { pages } = add("work", "person-ada").first;
  const old = pages.add();
  await look();
  clock.later(MINUTE);
  pages.edit(old, "person-bob");
  for (let made = 0; made < 60; made += 1) {
    pages.add({ author: "person-ada" });
  }
  await look();
  assert.equal(raised.length, 50);
  const cursor = state("state::get", {
    key: "confluence::on-page-changed/work",
    scope: "changes",
  })?.value;
  assert.ok(JSON.stringify(cursor).includes("next"));
  const written = `${JSON.stringify([raised, cursor])}${kept()}`;
  assert.ok(!written.includes(WORDS));
  assert.ok(!written.includes("person-"));
});

test("what is kept of an account goes when the person removes it, another account's stays", async () => {
  const { add, clock, connected, look, lookAtPosts, run, state } = world();
  add("work");
  add("home", "eve");
  // Twice: an ordinary look says whose it is too.
  for (const _ of ["first", "ordinary"]) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await lookAtPosts();
    clock.later(MINUTE);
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
      input: { account: "work", service: "atlassian", status: "removed" },
    })
  );
  assert.deepEqual(keys(), recordsOf("home").toSorted());
});
