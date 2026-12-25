// Deployments that changed, from Vercel's list to the event: where a first look starts, what each
// kind is and carries, paging, long builds, several teams, limits, and what stays out. The loop
// around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { onAccountRemoved } from "../src/contracts.ts";
import type { DeploymentChanged } from "../src/contracts.ts";
import { deploymentEvents } from "../src/events.ts";
import { vercel as vercelService } from "../src/service.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { WORDS } from "./fake-vercel.ts";
import type { FakeVercel } from "./fake-vercel.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const range = (length: number) => Array.from({ length }, (_, n) => n);
const kindsOf = (events: readonly DeploymentChanged[]) =>
  events.map(({ deployment_id, kind }) => `${deployment_id} ${kind}`);
const ids = (events: readonly DeploymentChanged[]) =>
  new Set(events.map(({ event_id }) => event_id));
const lists = (sent: readonly Sent[]) =>
  sent.filter(({ path }) => path === "/v7/deployments");
const teamOf = ({ query }: Sent) => query?.teamId;
const asked = (some: readonly string[]) =>
  `GET /v7/deployments?${some.map((id) => `ids=${id}`).join("&")}&limit=${some.length}&teamId=team_a`;
const recordsOf = (account: string) => [
  `vercel::on-deployment-changed/${account}`,
  `vercel::on-deployment-changed/${account}#due`,
];
const buildSome = (vercel: FakeVercel, count: number) => {
  for (const _ of range(count)) {
    vercel.build();
  }
};
const HOUR = 3600;
const DAY = 24 * HOUR;

test("the first look starts from now, then a deployment is an event for each step it takes", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  vercel.finish(vercel.build());
  const started = await look();
  assert.equal(started.emitted, 0);

  await lookNext();
  const live = vercel.build({ target: "production" });
  const created = vercel.at();
  await lookNext();
  await lookNext();
  const both = {
    account: "work",
    deployment_id: live.uid,
    project_id: "prj_1",
    target: "production",
    team: "team_a",
  };
  assert.deepEqual(take(), [
    {
      ...both,
      at: created,
      by_account: true,
      event_id: `work/${live.uid}/1`,
      kind: "created",
    },
  ]);

  vercel.finish(live);
  const ready = vercel.at();
  await lookNext();
  await lookNext();
  assert.deepEqual(take(), [
    {
      ...both,
      at: ready,
      by_account: true,
      event_id: `work/${live.uid}/2`,
      kind: "ready",
    },
  ]);

  vercel.promote(live);
  await lookNext();
  await lookNext();
  assert.deepEqual(take(), [
    { ...both, event_id: `work/${live.uid}/3`, kind: "promoted" },
  ]);
});

test("one that failed or was canceled says so without a time, whoever started it", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  const bad = vercel.build({ creator: { type: "app", uid: "app_1" } });
  const off = vercel.build({ creator: {} });
  await lookNext();
  take();
  vercel.fail(bad);
  vercel.cancel(off);
  await lookNext();
  const common = {
    account: "work",
    project_id: "prj_1",
    target: "preview",
    team: "team_a",
  };
  assert.deepEqual(take(), [
    {
      ...common,
      by_account: false,
      deployment_id: bad.uid,
      event_id: `work/${bad.uid}/2`,
      kind: "failed",
    },
    {
      ...common,
      deployment_id: off.uid,
      event_id: `work/${off.uid}/2`,
      kind: "canceled",
    },
  ]);
});

test("one that went all the way between two looks is each of its steps, in their order", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  const live = vercel.build({ target: "production" });
  vercel.finish(live);
  vercel.promote(live);
  await lookNext();
  assert.deepEqual(kindsOf(take()), [
    `${live.uid} created`,
    `${live.uid} ready`,
    `${live.uid} promoted`,
  ]);
});

test("a build that ends long after it began is followed by its id, also from before the first look", async () => {
  const { add, later, look, lookNext, sent, take } = world();
  const vercel = add("work");
  const old = vercel.build();
  await look();
  const long = vercel.build({ readyState: "QUEUED" });
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${long.uid} created`]);
  for (const _ of range(5)) {
    later(HOUR);
    vercel.finish(vercel.build());
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
  }
  take();
  sent.splice(0);
  vercel.finish(long);
  vercel.fail(old);
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${old.uid} failed`, `${long.uid} ready`]);
  assert.match(
    sent.map(wentTo).at(-1) ?? "",
    /^GET \/v7\/deployments\?ids=dpl_ada000[12]&ids=dpl_ada000[12]&limit=2&teamId=team_a$/u
  );
  // Over, so nobody asks for them again.
  sent.splice(0);
  later(HOUR);
  await look();
  assert.equal(sent.filter(({ path }) => path.includes("ids=")).length, 0);
});

test("a staged build is told of when it is promoted weeks later, and a rollback to it is not", async () => {
  const { add, later, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  const staged = vercel.build({ target: "production" });
  vercel.finish(staged);
  await lookNext();
  take();
  later(20 * DAY);
  await look();
  assert.deepEqual(take(), []);
  vercel.promote(staged);
  await lookNext();
  // Vercel leaves PROMOTED on it when another takes over and when it is rolled back to.
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${staged.uid} promoted`]);
});

test("more than a page is read down to where the last look was, each once, while new ones come", async () => {
  const { add, look, lookNext, lookOn, sent, take } = world();
  const vercel = add("work");
  vercel.finish(vercel.build());
  await look();
  await lookNext();
  take();
  const away = range(230).map(() => {
    vercel.later(30);
    const one = vercel.build();
    vercel.finish(one);
    return one;
  });
  sent.splice(0);
  const during: string[] = [];
  const looks = await lookOn(() => {
    during.push(vercel.build().uid);
  });
  assert.ok(looks < 8, `${looks} looks`);
  await lookNext();
  const events = take();
  assert.equal(ids(events).size, events.length);
  for (const { uid } of away) {
    assert.equal(events.filter((each) => each.deployment_id === uid).length, 2);
  }
  for (const uid of during) {
    assert.equal(events.filter((each) => each.deployment_id === uid).length, 1);
  }
  assert.ok(lists(sent).every(({ query }) => query?.limit === "50"));
});

test("those created in the same moment across the end of a page are all told, once", async () => {
  const { add, later, look, lookOn, take } = world();
  const vercel = add("work");
  await look();
  later(HOUR);
  buildSome(vercel, 30);
  vercel.later(1);
  buildSome(vercel, 49);
  await lookOn();
  later(1);
  await lookOn();
  const events = take();
  assert.equal(events.length, 79);
  assert.equal(ids(events).size, 79);
});

test("more of one moment than a page holds never keeps a look going without end", async () => {
  const { add, later, look, lookOn, take } = world();
  const vercel = add("work");
  await look();
  later(HOUR);
  buildSome(vercel, 120);
  assert.ok((await lookOn()) < 5);
  assert.ok(take().length >= 50);
});

test("one that turns up in the list a minute late is still told, an old one that comes back is not", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  await lookNext();
  vercel.build({ created: Date.parse(vercel.at()) - 50_000 });
  vercel.build({
    created: Date.parse("2026-12-01T00:00:00.000Z"),
    readyState: "READY",
  });
  await lookNext();
  assert.deepEqual(
    take().map(({ kind }) => kind),
    ["created"]
  );
});

test("one Vercel leaves out for a moment is still followed, one that is gone for a day is not", async () => {
  const { add, later, look, lookNext, lookOn, sent, take } = world();
  const vercel = add("work");
  await look();
  const back = vercel.build();
  const gone = vercel.build();
  await lookNext();
  take();
  later(HOUR);
  await look();
  vercel.remove(gone);
  vercel.remove(back);
  // Looks a second apart, as while another account has much to read.
  for (const _ of range(5)) {
    later(1);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
  }
  vercel.putBack(back);
  vercel.fail(back);
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${back.uid} failed`]);
  later(24 * HOUR);
  await lookOn();
  sent.splice(0);
  await lookNext();
  assert.ok(!sent.some(({ path }) => path.includes("ids=")));
  assert.deepEqual(take(), []);
});

test("one that Vercel always fails on keeps no other's end from being told", async () => {
  let bad = "";
  const { add, later, look, lookNext, lookOn, sent, take } = world({
    instead: ({ params, path }) =>
      bad !== "" &&
      (path.includes(bad) || Object.values(params ?? {}).includes(bad))
        ? { body: null, status: 500 }
        : undefined,
  });
  const vercel = add("work");
  await look();
  const many = range(31).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  await lookOn();
  later(HOUR);
  await look();
  take();
  // The newest is in the first request.
  bad = many.at(-1)?.uid ?? "";
  for (const one of many) {
    vercel.fail(one);
  }
  for (const _ of range(4)) {
    sent.splice(0);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
    assert.ok(sent.length <= 12, `${sent.length} requests`);
  }
  assert.equal(ids(take()).size, 30);
  bad = "";
  await lookNext();
  assert.equal(ids(take()).size, 1);
});

test("those left out for a moment before a quiet day are each asked for again", async () => {
  let isLeftOut = false;
  const { add, later, look, lookNext, lookOn, take } = world({
    instead: ({ path }) =>
      isLeftOut && path.includes("ids=")
        ? { body: { deployments: [], pagination: { next: null } }, status: 200 }
        : undefined,
  });
  const vercel = add("work");
  await look();
  const many = range(90).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  await lookOn();
  later(HOUR);
  await look();
  take();
  isLeftOut = true;
  await lookNext();
  await lookNext();
  await lookNext();
  isLeftOut = false;
  for (const one of many) {
    vercel.fail(one);
  }
  later(25 * HOUR);
  for (const _ of range(4)) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
  }
  assert.equal(ids(take()).size, 90);
});

test("one look that gets no answer is caught up on quickly", async () => {
  let down = false;
  const { add, later, look, lookNext, lookOn, take } = world({
    instead: ({ path }) =>
      down && path.includes("ids=") ? { body: null, status: 503 } : undefined,
  });
  const vercel = add("work");
  await look();
  const many = range(40).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  await lookOn();
  later(HOUR);
  await look();
  take();
  for (const one of many) {
    vercel.fail(one);
  }
  down = true;
  await lookNext();
  down = false;
  await lookNext();
  await lookNext();
  assert.equal(ids(take()).size, 40);
});

test("Vercel's limit on whose the account is stops no look at teams that are known", async () => {
  let limited = false;
  const { add, later, look, take } = world({
    instead: ({ path }) =>
      limited && path === "/v2/user" ? { body: null, status: 429 } : undefined,
  });
  const vercel = add("work");
  await look();
  limited = true;
  later(HOUR);
  const one = vercel.build();
  await look();
  assert.deepEqual(kindsOf(take()), [`${one.uid} created`]);
});

test("of many staged ones the newest are asked for at every look, the others in turn", async () => {
  const { add, later, look, lookNext, lookOn, take } = world();
  const vercel = add("work");
  await look();
  const many = range(60).map(() => {
    vercel.later(1);
    return vercel.build({ target: "production" });
  });
  for (const one of many) {
    vercel.finish(one);
  }
  await lookOn();
  later(HOUR);
  await look();
  await lookNext();
  take();
  const [oldest] = many;
  assert.ok(oldest !== undefined);
  for (const newest of many.slice(-3)) {
    vercel.promote(newest);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
    assert.deepEqual(kindsOf(take()), [`${newest.uid} promoted`]);
  }
  vercel.promote(oldest);
  for (const _ of range(6)) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
  }
  assert.deepEqual(kindsOf(take()), [`${oldest.uid} promoted`]);
});

test("a deployment from before the last look in the middle of a page does not end the reading", async () => {
  const { add, later, look, lookOn, take } = world();
  const vercel = add("work");
  const old = vercel.build();
  later(HOUR);
  await look();
  later(HOUR);
  const many = range(120).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  vercel.odd.push({ ...old, uid: "dpl_old" });
  await lookOn();
  assert.deepEqual(
    take()
      .map(({ deployment_id }) => deployment_id)
      .toSorted(),
    many.map(({ uid }) => uid).toSorted()
  );
});

test("many that build at once are asked for in turns, all of them", async () => {
  const { add, later, look, lookNext, lookOn, sent, take } = world();
  const vercel = add("work");
  await look();
  const many = range(90).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  await lookOn();
  later(HOUR);
  await look();
  take();
  for (const one of many) {
    vercel.finish(one);
  }
  for (const _ of range(3)) {
    sent.splice(0);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
    assert.ok(sent.length <= 6, `${sent.length} requests`);
  }
  assert.equal(ids(take()).size, 90);
});

test("those that go on building do not keep the end of another from being seen", async () => {
  const { add, later, look, lookNext, lookOn, take } = world();
  const vercel = add("work");
  await look();
  const many = range(90).map(() => {
    vercel.later(1);
    return vercel.build();
  });
  await lookOn();
  later(HOUR);
  await look();
  take();
  const over = many.filter((_, index) => index % 44 === 0);
  for (const one of over) {
    vercel.finish(one);
  }
  await lookNext();
  await lookNext();
  await lookNext();
  assert.deepEqual(
    take()
      .map(({ deployment_id }) => deployment_id)
      .toSorted(),
    over.map(({ uid }) => uid)
  );
});

test("one from long before that the list gives all the same is not told as new", async () => {
  const vercels: FakeVercel[] = [];
  const { add, look, lookNext, take } = world({
    instead: ({ path, query }) =>
      path === "/v7/deployments"
        ? vercels[0]?.answer(path, { teamId: query?.teamId ?? "" })
        : undefined,
  });
  const vercel = add("work");
  vercels.push(vercel);
  await look();
  vercel.build({ created: Date.parse("2026-12-01T00:00:00.000Z") });
  const fresh = vercel.build();
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${fresh.uid} created`]);
});

test("those followed are asked for ten at a time, each id once", async () => {
  const { add, later, look, lookNext, sent } = world();
  const vercel = add("work");
  const many = range(13).map(() => {
    vercel.later(1);
    return vercel.build().uid;
  });
  await look();
  // Once more by the list, which goes back to the last look; then by their ids.
  later(HOUR);
  await look();
  sent.splice(0);
  await lookNext();
  const newestFirst = many.toReversed();
  assert.deepEqual(
    sent.filter(({ path }) => path.includes("ids=")).map(wentTo),
    [asked(newestFirst.slice(0, 10)), asked(newestFirst.slice(10))]
  );
});

test("the environment is production, preview or one of the project's own, whose name stays out", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  vercel.build({ target: "production" });
  vercel.build({ customEnvironment: { id: "env_1", slug: WORDS } });
  vercel.build({ target: "staging" });
  vercel.build();
  await lookNext();
  assert.deepEqual(
    take()
      .toSorted((a, b) => (a.deployment_id < b.deployment_id ? -1 : 1))
      .map(({ target }) => target),
    ["production", "custom", "custom", "preview"]
  );
});

test("a personal account that is no team is asked about too, one that is a team only once", async () => {
  const { add, look, lookNext, sent, take } = world();
  const vercel = add("work", { defaultTeam: null });
  add("home", { user: "bob" });
  await look();
  const own = vercel.build({ ownerId: "ada" });
  sent.splice(0);
  await lookNext();
  const [event] = take();
  assert.equal(event?.deployment_id, own.uid);
  assert.equal(event?.team, undefined);
  assert.deepEqual(
    lists(sent)
      .map((each) => `${each.account} ${teamOf(each)}`)
      .toSorted(),
    ["home team_a", "work team_a", "work undefined"]
  );
});

test("a token that may not list teams reports what it reaches without naming one", async () => {
  const { add, look, lookNext, take } = world({
    instead: ({ path }) =>
      path === "/v2/teams" ? { body: null, status: 403 } : undefined,
  });
  const vercel = add("work");
  await look();
  const one = vercel.build();
  await lookNext();
  assert.deepEqual(
    take().map(({ deployment_id, team }) => [deployment_id, team]),
    [[one.uid, "team_a"]]
  );
});

test("the teams are listed every ten minutes: one joined starts from now, one left is no longer asked", async () => {
  const { add, later, look, lookNext, sent, take } = world();
  const vercel = add("work", { teams: ["team_a", "team_b"] });
  await look();
  vercel.join("team_c");
  vercel.leave("team_b");
  vercel.build({ ownerId: "team_c" });
  sent.splice(0);
  await lookNext();
  assert.ok(!sent.some(({ path }) => path === "/v2/teams"));
  take();
  later(600);
  await look();
  assert.deepEqual(take(), []);
  const next = vercel.build({ ownerId: "team_c" });
  sent.splice(0);
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${next.uid} created`]);
  assert.ok(!sent.some((each) => teamOf(each) === "team_b"));
});

test("a team that fails holds up no other, is asked ever less often, and loses nothing", async () => {
  let down = true;
  const { add, look, lookNext, sent, take } = world({
    instead: (sent_) =>
      down && teamOf(sent_) === "team_a"
        ? { body: { error: { message: WORDS } }, status: 500 }
        : undefined,
  });
  const vercel = add("work", { teams: ["team_a", "team_b"] });
  down = false;
  await look();
  down = true;
  const first = vercel.build({ ownerId: "team_a" });
  sent.splice(0);
  for (const _ of range(16)) {
    const other = vercel.build({ ownerId: "team_b" });
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    const { looks } = await lookNext();
    assert.equal(looks?.[0]?.failed, undefined);
    assert.deepEqual(kindsOf(take()), [`${other.uid} created`]);
  }
  const tries = sent.filter((each) => teamOf(each) === "team_a").length;
  assert.ok(tries >= 3 && tries <= 6, `${tries} requests`);
  vercel.finish(first);
  down = false;
  for (const _ of range(20)) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await lookNext();
  }
  assert.deepEqual(kindsOf(take()), [
    `${first.uid} created`,
    `${first.uid} ready`,
  ]);
});

test("a team Vercel hangs on does not come first again, so every team gets its turn", async () => {
  const isSlow = (each: Sent) =>
    ["team_a", "team_b"].includes(teamOf(each) ?? "");
  const { add, later, look, sent, take } = world({
    instead: (each) => (isSlow(each) ? { body: null, status: 504 } : undefined),
    takes: (each) => (isSlow(each) ? 30 : 0),
  });
  const vercel = add("work", { teams: ["team_a", "team_b", "team_c"] });
  const first = await look();
  assert.deepEqual(lists(sent).map(teamOf), ["team_a", "team_b"]);
  assert.equal(first.more, true);
  sent.splice(0);
  later(1);
  await look();
  // The one left out, before the others have their next turn.
  assert.equal(lists(sent).map(teamOf)[0], "team_c");
  const one = vercel.build({ ownerId: "team_c" });
  later(60);
  const told: DeploymentChanged[] = [];
  for (const _ of range(4)) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
    told.push(...take());
    later(20);
  }
  assert.deepEqual(kindsOf(told), [`${one.uid} created`]);
});

test("a busy team that is read page by page does not keep the others waiting", async () => {
  const { add, later, look, lookOn, take } = world();
  const vercel = add("work", { teams: ["team_a", "team_b"] });
  await look();
  for (const _ of range(900)) {
    vercel.later(10);
    vercel.build({ ownerId: "team_a", readyState: "CANCELED" });
  }
  later(60);
  const quiet = vercel.build({ ownerId: "team_b" });
  await look();
  await look();
  assert.ok(kindsOf(take()).includes(`${quiet.uid} created`));
  // Reading on takes more than a minute here: what happens meanwhile is told before it is over.
  let looks = 0;
  let told = 0;
  const during = { uid: "" };
  await lookOn(() => {
    looks += 1;
    later(10);
    if (looks === 2) {
      during.uid = vercel.build({ ownerId: "team_b" }).uid;
    }
    if (told === 0 && kindsOf(take()).includes(`${during.uid} created`)) {
      told = looks;
    }
  });
  assert.ok(told > 0 && told < looks, `told at ${told} of ${looks}`);
});

test("Vercel's limit at the start fails the look with the wait it asked for", async () => {
  const { add, run } = world({
    instead: () => ({
      body: { error: { message: WORDS } },
      headers: { "retry-after": "120" },
      status: 429,
    }),
  });
  add("work");
  const failure = await run(Effect.flip(call(deploymentEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);
  assert.ok(!failure.reason.includes(WORDS));
});

test("Vercel's limit in the middle of a look keeps what was read, and nothing is asked before its wait is over", async () => {
  let limited: "by id" | "none" | "team_b" = "none";
  let wait = "600";
  const { add, later, look, lookNext, sent, take } = world({
    instead: (each) =>
      (limited === "by id" && each.path.includes("ids=")) ||
      (limited === "team_b" && teamOf(each) === "team_b")
        ? {
            body: null,
            headers: wait === "" ? {} : { "retry-after": wait },
            status: 429,
          }
        : undefined,
  });
  const vercel = add("work", { teams: ["team_a", "team_b"] });
  await look();
  const long = vercel.build({ ownerId: "team_a" });
  await lookNext();
  take();
  later(HOUR);
  await look();

  /** Whether Vercel is asked anything so many seconds after it refused. */
  const isAskedAfter = async (seconds: number, what: "by id" | "team_b") => {
    limited = what;
    const { looks, more } = await lookNext();
    assert.equal(more, false);
    assert.ok(looks?.[0]?.said?.includes("stopped_early") === true);
    limited = "none";
    sent.splice(0);
    later(seconds);
    await look();
    const isAsked = sent.length > 0;
    later(2 * HOUR);
    await look();
    return isAsked;
  };
  const one = vercel.build({ ownerId: "team_a" });
  const two = vercel.build({ ownerId: "team_b" });
  assert.equal(await isAskedAfter(599, "team_b"), false);
  assert.deepEqual(
    kindsOf(take()).toSorted(),
    [`${one.uid} created`, `${two.uid} created`].toSorted()
  );
  assert.equal(await isAskedAfter(599, "by id"), false);
  assert.equal(await isAskedAfter(601, "by id"), true);
  wait = "";
  assert.equal(await isAskedAfter(59, "by id"), false);
  wait = "999999999";
  assert.equal(await isAskedAfter(HOUR + 1, "by id"), true);
  vercel.finish(long);
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${long.uid} ready`]);
});

test("a personal account that is no team is read from the second look when Vercel would not say at the first", async () => {
  let down = true;
  const { add, look, lookNext, take } = world({
    instead: ({ path }) =>
      down && path === "/v2/user" ? { body: null, status: 500 } : undefined,
  });
  const vercel = add("work", { defaultTeam: null });
  const { looks } = await look();
  assert.ok(looks?.[0]?.said?.includes("default_team_unknown") === true);
  down = false;
  await lookNext();
  const own = vercel.build({ ownerId: "ada" });
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${own.uid} created`]);
});

test("when those that build cannot be asked for, what the list shows is told all the same", async () => {
  let down = false;
  const { add, later, look, lookNext, take } = world({
    instead: ({ path }) =>
      down && path.includes("ids=") ? { body: null, status: 500 } : undefined,
  });
  const vercel = add("work");
  await look();
  const long = vercel.build();
  await lookNext();
  take();
  later(HOUR);
  await look();
  down = true;
  vercel.finish(long);
  const fresh = vercel.build();
  const { looks } = await lookNext();
  assert.deepEqual(looks?.[0]?.said, ["follow_failed"]);
  assert.deepEqual(kindsOf(take()), [`${fresh.uid} created`]);
  down = false;
  await lookNext();
  assert.deepEqual(kindsOf(take()), [`${long.uid} ready`]);
  // Vercel's clock, not this machine's, says what is new.
  assert.deepEqual(vercelService.service.api.pass_headers, ["date"]);
});

test("an odd deployment is named and passed over, an odd field left out", async () => {
  const { add, look, lookNext, take } = world();
  const vercel = add("work");
  await look();
  vercel.odd.push({ created: "soon", uid: "dpl_odd" }, null);
  const one = vercel.build({
    creator: { uid: 7 },
    projectId: 9,
  });
  const { looks } = await lookNext();
  assert.deepEqual(looks?.[0]?.codes, ["unreadable"]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: new Date(one.created).toISOString(),
      deployment_id: one.uid,
      event_id: `work/${one.uid}/1`,
      kind: "created",
      target: "preview",
      team: "team_a",
    },
  ]);
});

test("each account is looked at by itself, or only those the settings name", async () => {
  const { add, look, lookNext, take } = world();
  const work = add("work");
  const home = add("home", { user: "bob" });
  await look();
  work.build();
  home.build();
  await lookNext();
  assert.deepEqual(
    take()
      .map(({ account, by_account }) => `${account} ${by_account}`)
      .toSorted(),
    ["home true", "work true"]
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

test("an account name that means another person, or a cursor that cannot be read, starts from now", async () => {
  const { add, connected, look, lookNext, state, take } = world();
  const vercel = add("work");
  await look();
  vercel.build();
  connected.change("work", { identity: { id: "bob", name: "bob" } });
  const { looks } = await lookNext();
  assert.equal(looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(take(), []);

  const slot = { key: "vercel::on-deployment-changed/work", scope: "changes" };
  const kept = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(state("state::get", slot)?.value);
  state("state::set", { ...slot, value: { ...kept, cursor: "nonsense" } });
  vercel.build();
  const again = await lookNext();
  assert.equal(again.looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(take(), []);
});

test("no address, name, branch, commit or person is in an event, a log line or what is kept", async () => {
  const { add, kept, look, lookNext, raised, state } = world();
  const vercel = add("work");
  vercel.build();
  await look();
  vercel.fail(vercel.build());
  vercel.build({ customEnvironment: { id: "env_1", slug: WORDS } });
  await lookNext();
  assert.equal(raised.length, 3);
  const cursor = state("state::get", {
    key: "vercel::on-deployment-changed/work",
    scope: "changes",
  })?.value;
  const written = `${JSON.stringify([raised, cursor])}${kept()}`;
  assert.ok(JSON.stringify(cursor).includes("known"));
  assert.ok(!written.includes(WORDS));
  assert.ok(!written.includes("vercel.app"));
  assert.ok(!written.includes("ada@example.com"));
});

test("what is kept of an account goes when the person removes it, another account's stays", async () => {
  const { add, connected, look, run, state } = world();
  add("work");
  add("home", { user: "bob" });
  await look();
  // Whose they are is said by every look, not by the first alone.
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
      input: { account: "work", service: "vercel", status: "removed" },
    })
  );
  assert.deepEqual(keys(), recordsOf("home"));
});
