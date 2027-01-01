// The router against stand-in services: a call to several asks each named account of each service
// on the layer's contract version, answers what each gave, where each with more stopped, and a
// problem for each that failed, was too slow, speaks another version or was cut short; a call to
// one passes its failures through typed.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { test } from "vitest";

import {
  addToList,
  getProgress,
  listListItems,
  listLists,
  listReleases,
  listServices,
  listSubscriptions,
  NotOffered,
  providerContracts,
  ServiceFailed,
  setWatched,
  versionLive,
} from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import { untilSettled, withWatching } from "../src/testing.ts";

const plex = providerContracts("plex");
const alpha = providerContracts("alpha");
const beta = providerContracts("beta");
const SIGN_IN = "http://127.0.0.1:3111/connect/start?service=alpha";

const video = (service: string, id: string, published_at: string): Item => ({
  id,
  kind: "video",
  plays_in: service,
  published_at,
  service,
  title: id,
  url: `https://example.com/${id}`,
});

const providers = [
  versionLive("plex"),
  versionLive("alpha"),
  versionLive("beta"),
  implement(plex.lists, () =>
    Effect.succeed({
      lists: [
        {
          editable: false,
          id: "on-deck",
          kind: "continue" as const,
          name: "On Deck",
          service: "plex",
        },
      ],
      account: "default",
      next_cursor: null,
    })
  ),
  implement(alpha.lists, ({ account }) =>
    account === "personal"
      ? Effect.fail(
          new ServiceFailed({
            code: "sign_in_required",
            reason: "the sign-in ended",
            service: "alpha",
            sign_in_url: SIGN_IN,
          })
        )
      : Effect.succeed({
          lists: [
            {
              editable: true,
              id: "later",
              kind: "watch_later" as const,
              name: "Watch later",
              service: "alpha",
            },
          ],
          account: "default",
          next_cursor: null,
        })
  ),
  implement(alpha.releases, () =>
    Effect.succeed({
      items: [
        video("alpha", "a1", "2026-12-10T10:00:00Z"),
        video("alpha", "a2", "2026-12-11T10:00:00Z"),
      ],
      account: "default",
      next_cursor: null,
    })
  ),
  implement(beta.releases, () =>
    Effect.succeed({
      items: [video("beta", "b1", "2026-12-10T12:00:00Z")],
      account: "default",
      next_cursor: null,
    })
  ),
  // Two pages of subscriptions, so a reader has to read on.
  implement(alpha.subscriptions, ({ cursor }) =>
    Effect.succeed({
      account: "default",
      next_cursor: cursor === undefined ? "page-2" : null,
      subscriptions: [
        {
          id: cursor === undefined ? "s1" : "s2",
          kind: "channel" as const,
          name: cursor === undefined ? "First" : "Second",
          service: "alpha",
          url: "https://example.com/s",
        },
      ],
    })
  ),
  implement(alpha.addToList, () =>
    Effect.fail(
      new NotOffered({
        capability: "adding to Watch Later",
        reason: "the service's API does not change it.",
        route: "the signed-in web session",
        service: "alpha",
      })
    )
  ),
];

test("lists every account asked for on every service, and says which one needs the person", async () => {
  const { run } = withWatching(providers);
  const result = await run(
    call(listLists, { accounts: { alpha: ["personal", "work"] } })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.lists.map(
      ({ account, id }) => `${id}@${account ?? "default"}`
    ),
    ["on-deck@default", "later@work"]
  );
  assert.deepEqual(result.success.problems, [
    {
      account: "personal",
      code: "sign_in_required",
      message: `alpha (sign_in_required): the sign-in ended Sign in at ${SIGN_IN}`,
      service: "alpha",
      sign_in_url: SIGN_IN,
    },
  ]);
});

test("one suggested account's sign-in link comes back beside the other's list", async () => {
  const { run } = withWatching([
    ...providers,
    implement(alpha.accounts, () =>
      Effect.succeed({ accounts: ["work", "personal"] })
    ),
  ]);
  const result = await run(call(listLists, { services: ["alpha"] }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.lists.map(({ account }) => account),
    ["work"]
  );
  assert.deepEqual(
    result.success.problems.map(({ account, sign_in_url }) => [
      account,
      sign_in_url,
    ]),
    [["personal", SIGN_IN]]
  );
});

test("a list cut short says so, and its cursor reads on from where it stopped", async () => {
  const { run } = withWatching(providers);
  const first = await run(call(listSubscriptions, { services: ["alpha"] }));
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.deepEqual(first.success.next_cursors, { alpha: "page-2" });
  assert.deepEqual(
    first.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["alpha:cut_short"]
  );
  const second = await run(
    call(listSubscriptions, {
      cursors: first.success.next_cursors,
      services: ["alpha"],
    })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.subscriptions.map(({ id }) => id),
    ["s2"]
  );
  assert.deepEqual(second.success.next_cursors, {});
  assert.deepEqual(second.success.problems, []);
});

test("what is new comes newest first across services; a service asked for and absent is a problem", async () => {
  const { run } = withWatching(providers);
  const result = await run(
    call(listReleases, {
      services: ["alpha", "beta", "gamma"],
      since: "2026-12-01T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["a2", "b1", "a1"]
  );
  assert.deepEqual(
    result.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["gamma:not_offered"]
  );
});

test("a service on another contract version is not asked, and says so", async () => {
  const old = providerContracts("old");
  let asked = 0;
  const { run } = withWatching([
    implement(old.version, () => Effect.succeed({ version: 0 })),
    implement(old.accounts, () =>
      Effect.sync(() => {
        asked += 1;
        return { accounts: ["a"] };
      })
    ),
    implement(old.releases, () =>
      Effect.sync(() => {
        asked += 1;
        return { items: [], account: "default", next_cursor: null };
      })
    ),
  ]);
  const result = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(asked, 0);
  assert.deepEqual(
    result.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["old:backend_outdated"]
  );
});

test("one service's refusal reaches the caller typed, and a missing service is NoProvider", async () => {
  const { run } = withWatching(providers);
  const refused = await run(
    call(addToList, { item_id: "abc", list: "later", service: "alpha" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NotOffered
  );
  const missing = await run(
    call(addToList, { item_id: "abc", list: "x", service: "gamma" })
  );
  assert.ok(missing._tag === "Failure");
  assert.equal(missing.failure._tag, "NoProvider");
});

test("the services list says what each service offers and which contract version it speaks", async () => {
  const { run } = withWatching(providers);
  const result = await run(call(listServices, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.services, [
    {
      operations: [
        "list-items::add",
        "lists::list",
        "releases::list",
        "subscriptions::list",
      ],
      service: "alpha",
      version: 1,
    },
    { operations: ["releases::list"], service: "beta", version: 1 },
    { operations: ["lists::list"], service: "plex", version: 1 },
  ]);
});

test("a change is never sent to a service on another contract version", async () => {
  const older = providerContracts("older");
  let changed = 0;
  const { run } = withWatching([
    implement(older.version, () => Effect.succeed({ version: 0 })),
    implement(older.setWatched, () =>
      Effect.sync(() => {
        changed += 1;
        return {};
      })
    ),
  ]);
  const result = await run(
    call(setWatched, { item_id: "1", service: "older", watched: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "backend_outdated");
  assert.equal(changed, 0);
});

test("reading on asks only the sources the cursors name, so none starts over", async () => {
  const asked: string[] = [];
  const { run } = withWatching([
    versionLive("alpha"),
    versionLive("beta"),
    implement(alpha.releases, ({ cursor }) =>
      Effect.sync(() => {
        asked.push(`alpha:${cursor ?? "first"}`);
        return {
          items: [
            video(
              "alpha",
              cursor === undefined ? "a1" : "a2",
              "2026-12-10T10:00:00Z"
            ),
          ],
          account: "default",
          next_cursor: cursor === undefined ? "p2" : null,
        };
      })
    ),
    implement(beta.releases, () =>
      Effect.sync(() => {
        asked.push("beta:first");
        return {
          items: [video("beta", "b1", "2026-12-10T12:00:00Z")],
          account: "default",
          next_cursor: null,
        };
      })
    ),
  ]);
  const first = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(first._tag === "Success");
  const second = await run(
    call(listReleases, {
      cursors: first.success.next_cursors,
      since: "2026-12-01T00:00:00Z",
    })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.items.map(({ id }) => id),
    ["a2"]
  );
  assert.deepEqual(asked.toSorted(), ["alpha:first", "alpha:p2", "beta:first"]);
});

test("a service sending one of the layer's own codes is read as unexpected", async () => {
  const odd = providerContracts("odd");
  const { run } = withWatching([
    versionLive("odd"),
    implement(odd.releases, () =>
      Effect.fail(
        new ServiceFailed({ code: "cut_short", reason: "?", service: "odd" })
      )
    ),
  ]);
  const result = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.problems.map(({ code }) => code),
    ["unexpected"]
  );
});

test("a releases answer that left sources out gives one skipped problem; none or 0 gives none", async () => {
  const many = providerContracts("many");
  const none = providerContracts("none");
  const zero = providerContracts("zero");
  const { run } = withWatching([
    versionLive("many"),
    versionLive("none"),
    versionLive("zero"),
    implement(many.releases, () =>
      Effect.succeed({
        account: "default",
        items: [video("many", "m1", "2026-12-03T10:00:00Z")],
        next_cursor: null,
        skipped: 2,
      })
    ),
    implement(none.releases, () =>
      Effect.succeed({ account: "default", items: [], next_cursor: null })
    ),
    implement(zero.releases, () =>
      Effect.succeed({
        account: "default",
        items: [],
        next_cursor: null,
        skipped: 0,
      })
    ),
  ]);
  const result = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["m1"]
  );
  assert.deepEqual(result.success.problems, [
    {
      code: "skipped",
      message: "2 sources were not shown by the service",
      service: "many",
    },
  ]);
});

test("releases pass on both skipped and incomplete for the account and protect reserved codes", async () => {
  const many = providerContracts("many");
  const { run } = withWatching([
    versionLive("many"),
    implement(many.releases, ({ account }) =>
      Effect.succeed({
        account: account ?? "default",
        incomplete: {
          code: account === "home" ? "too_many" : "cut_short",
          reason: "Older releases may be missing.",
        },
        items: [],
        next_cursor: null,
        skipped: account === "home" ? 3 : 0,
      })
    ),
  ]);
  const result = await run(
    call(listReleases, {
      accounts: { many: ["home", "work"] },
      since: "2026-12-01T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.problems, [
    {
      account: "home",
      code: "skipped",
      message: "3 sources were not shown by the service",
      service: "many",
    },
    {
      account: "home",
      code: "too_many",
      message: "many (too_many): Older releases may be missing.",
      service: "many",
    },
    {
      account: "work",
      code: "unexpected",
      message: "many (cut_short): Older releases may be missing.",
      service: "many",
    },
  ]);
});

test("a service sending skipped as its own code is read as unexpected", async () => {
  const odd = providerContracts("odd");
  const { run } = withWatching([
    versionLive("odd"),
    implement(odd.releases, () =>
      Effect.fail(
        new ServiceFailed({ code: "skipped", reason: "?", service: "odd" })
      )
    ),
  ]);
  const result = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.problems.map(({ code }) => code),
    ["unexpected"]
  );
});

test("a source that fails while reading on keeps its place for the next call", async () => {
  const flaky = providerContracts("flaky");
  let failing = false;
  const { run } = withWatching([
    versionLive("flaky"),
    implement(flaky.releases, ({ cursor }) =>
      failing
        ? Effect.fail(
            new ServiceFailed({
              code: "unavailable",
              reason: "busy",
              service: "flaky",
            })
          )
        : Effect.succeed({
            items: [
              video("flaky", `f-${cursor ?? "1"}`, "2026-12-10T10:00:00Z"),
            ],
            account: "default",
            next_cursor: cursor === undefined ? "2" : null,
          })
    ),
  ]);
  const first = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(first._tag === "Success");
  failing = true;
  const failed = await run(
    call(listReleases, {
      cursors: first.success.next_cursors,
      since: "2026-12-01T00:00:00Z",
    })
  );
  assert.ok(failed._tag === "Success");
  assert.deepEqual(failed.success.next_cursors, { flaky: "2" });
});

test("a service sending a layer code to a single call is read as unexpected", async () => {
  const odd = providerContracts("odd2");
  const { run } = withWatching([
    versionLive("odd2"),
    implement(odd.setWatched, () =>
      Effect.fail(
        new ServiceFailed({
          code: "backend_outdated",
          reason: "?",
          service: "odd2",
        })
      )
    ),
  ]);
  const result = await run(
    call(setWatched, { item_id: "1", service: "odd2", watched: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "unexpected");
});

test("a service slower than service_timeout_seconds is reported timed out, the rest answer", async () => {
  const slow = providerContracts("slow");
  const { runOnTestClock } = withWatching(
    [
      versionLive("slow"),
      versionLive("beta"),
      implement(slow.releases, () =>
        Effect.as(Effect.sleep("30 seconds"), {
          account: "default",
          items: [],
          next_cursor: null,
        })
      ),
      implement(beta.releases, () =>
        Effect.succeed({
          account: "default",
          items: [video("beta", "b1", "2026-12-10T12:00:00Z")],
          next_cursor: null,
        })
      ),
    ],
    { service_timeout_seconds: 1 }
  );
  const result = await runOnTestClock(
    untilSettled(call(listReleases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["b1"]
  );
  assert.deepEqual(
    result.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["slow:timed_out"]
  );
});

test("a service that never says its version holds up only calls that ask it", async () => {
  const hung = providerContracts("hung");
  const { run, runOnTestClock } = withWatching(
    [
      implement(hung.version, () =>
        Effect.as(Effect.sleep("30 seconds"), { version: 1 })
      ),
      implement(hung.releases, () =>
        Effect.succeed({ account: "default", items: [], next_cursor: null })
      ),
      versionLive("beta"),
      implement(beta.releases, () =>
        Effect.succeed({
          account: "default",
          items: [video("beta", "b1", "2026-12-10T12:00:00Z")],
          next_cursor: null,
        })
      ),
    ],
    { service_timeout_seconds: 4 }
  );
  const onlyBeta = await run(
    call(listReleases, { services: ["beta"], since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(onlyBeta._tag === "Success");
  assert.deepEqual(onlyBeta.success.problems, []);
  // Asking a version may take a quarter of the deadline: 1 of 4 seconds.
  const both = await runOnTestClock(
    untilSettled(call(listReleases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(both._tag === "Success", JSON.stringify(both));
  assert.deepEqual(
    both.success.items.map(({ id }) => id),
    ["b1"]
  );
  assert.deepEqual(
    both.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["hung:timed_out"]
  );
});

test("a call gets what is left of the deadline, all of it when the version is known at once", async () => {
  const steady = providerContracts("steady");
  const { runOnTestClock } = withWatching(
    [
      versionLive("steady"),
      implement(steady.releases, () =>
        Effect.as(Effect.sleep("1800 millis"), {
          account: "default",
          items: [],
          next_cursor: null,
        })
      ),
    ],
    { service_timeout_seconds: 2 }
  );
  // 1.8 of 2 seconds: more than three quarters, still within the deadline.
  const result = await runOnTestClock(
    untilSettled(call(listReleases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.problems, []);
});

test("asking the version and the call share one deadline", async () => {
  const late = providerContracts("late");
  const { runOnTestClock } = withWatching(
    [
      implement(late.version, () =>
        Effect.as(Effect.sleep("400 millis"), { version: 1 })
      ),
      implement(late.releases, () =>
        Effect.as(Effect.sleep("1700 millis"), {
          account: "default",
          items: [],
          next_cursor: null,
        })
      ),
    ],
    { service_timeout_seconds: 2 }
  );
  // 0.4 seconds for the version leaves 1.6 for the call, which needs 1.7.
  const result = await runOnTestClock(
    untilSettled(call(listReleases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.problems.map(({ code }) => code),
    ["timed_out"]
  );
});

test("the services list waits for a version the way a call does, not a moment", async () => {
  const measured = providerContracts("measured");
  const { runOnTestClock } = withWatching([
    implement(measured.version, () =>
      Effect.as(Effect.sleep("3 seconds"), { version: 1 })
    ),
    implement(measured.lists, () =>
      Effect.succeed({ account: "default", lists: [], next_cursor: null })
    ),
  ]);
  const result = await runOnTestClock(untilSettled(call(listServices, {})));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.services, [
    { operations: ["lists::list"], service: "measured", version: 1 },
  ]);
});

test("a code of the service's own reaches the caller as it is, in a call to several and to one", async () => {
  const own = providerContracts("own");
  const quota = new ServiceFailed({
    code: "quota_exceeded",
    reason: "the day's quota is spent",
    service: "own",
  });
  const { run } = withWatching([
    versionLive("own"),
    implement(own.releases, () => Effect.fail(quota)),
    implement(own.setWatched, () => Effect.fail(quota)),
  ]);
  const many = await run(call(listReleases, { since: "2026-12-01T00:00:00Z" }));
  assert.ok(many._tag === "Success");
  assert.deepEqual(
    many.success.problems.map(({ code }) => code),
    ["quota_exceeded"]
  );
  const single = await run(
    call(setWatched, { item_id: "1", service: "own", watched: true })
  );
  assert.ok(
    single._tag === "Failure" && single.failure instanceof ServiceFailed
  );
  assert.equal(single.failure.code, "quota_exceeded");
});

test("a service on a newer contract version says the layer is behind, not the service", async () => {
  const newer = providerContracts("newer");
  const { run } = withWatching([
    implement(newer.version, () => Effect.succeed({ version: 2 })),
    implement(newer.releases, () =>
      Effect.succeed({ account: "default", items: [], next_cursor: null })
    ),
  ]);
  const result = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.problems.map(({ code }) => code),
    ["layer_outdated"]
  );
});

test("what a default account answers carries its name: lists, list items and progress", async () => {
  const named = providerContracts("named");
  const { run } = withWatching([
    versionLive("named"),
    implement(named.lists, () =>
      Effect.succeed({
        account: "home",
        lists: [
          {
            editable: true,
            id: "later",
            kind: "watch_later" as const,
            name: "Later",
            service: "named",
          },
        ],
        next_cursor: null,
      })
    ),
    implement(named.listItems, () =>
      Effect.succeed({
        account: "home",
        entries: [{ item: video("named", "n1", "2026-12-10T10:00:00Z") }],
        next_cursor: null,
      })
    ),
    implement(named.progress, () =>
      Effect.succeed({
        account: "home",
        progress: [
          {
            finished: false,
            item_id: "n1",
            position_seconds: 10,
            service: "named",
          },
        ],
      })
    ),
  ]);
  const lists = await run(call(listLists, { services: ["named"] }));
  assert.ok(lists._tag === "Success");
  assert.deepEqual(
    lists.success.lists.map(({ account }) => account),
    ["home"]
  );
  const items = await run(
    call(listListItems, { list: "later", service: "named" })
  );
  assert.ok(items._tag === "Success");
  assert.deepEqual(
    items.success.entries.map(({ item }) => item.account),
    ["home"]
  );
  const progress = await run(
    call(getProgress, { item_ids: ["n1"], service: "named" })
  );
  assert.ok(progress._tag === "Success");
  assert.deepEqual(
    progress.success.progress.map(({ account }) => account),
    ["home"]
  );
});

test("in a call to several, one service's slow version does not eat another's deadline", async () => {
  const sluggish = providerContracts("sluggish");
  const patient = providerContracts("patient");
  const { runOnTestClock } = withWatching(
    [
      implement(sluggish.version, () =>
        Effect.as(Effect.sleep("900 millis"), { version: 1 })
      ),
      implement(sluggish.releases, () =>
        Effect.succeed({ account: "default", items: [], next_cursor: null })
      ),
      versionLive("patient"),
      implement(patient.releases, () =>
        Effect.as(Effect.sleep("3500 millis"), {
          account: "default",
          items: [],
          next_cursor: null,
        })
      ),
    ],
    { service_timeout_seconds: 4 }
  );
  const result = await runOnTestClock(
    untilSettled(call(listReleases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.problems, []);
});
