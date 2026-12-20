// Patreon behind the watching layer: its operations served beside the layer itself
// (watching/testing), with connect standing in. What a caller of watching::… sees: subscriptions
// from the memberships, a problem with a sign-in link where the person must act, NotOffered for
// what needs another route, and NotPossible for what Patreon itself does not do.
import assert from "node:assert/strict";

import {
  getAccount,
  request as connectRequest,
  SignInRequired,
} from "connect/contracts";
import type { Answer } from "connect/testing";
import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { test } from "vitest";
import {
  getProgress,
  listLists,
  listReleases,
  listServices,
  listSubscriptions,
  NotOffered,
  NotPossible,
  OPERATIONS,
  setWatched,
} from "watching/contracts";
import { untilSettled, withWatching } from "watching/testing";

import { watching, watchingLive } from "../src/watching.ts";
import { identity, settled } from "./fixtures.ts";

/**
 * The layer with patreon's operations behind it, and connect answering every request as given.
 * `sent` counts the requests that reached connect.
 */
const behindLayer = (
  answer: Answer | SignInRequired,
  given: Parameters<typeof settled>[0] = {},
  // Seconds Patreon takes over the question with tiers, on the test's clock.
  slowTiers = 0
) => {
  const sent: string[] = [];
  const includes: string[] = [];
  const connect = implement(connectRequest, (input) => {
    sent.push(input.path);
    const include = input.query?.include ?? "";
    includes.push(include);
    const reply =
      answer instanceof SignInRequired
        ? Effect.fail(answer)
        : Effect.succeed({
            account: input.account ?? "work",
            body: answer.body,
            content_type: "application/json",
            headers: {},
            labels: [],
            status: answer.status,
          });
    return slowTiers > 0 && include.includes("currently_entitled_tiers")
      ? Effect.andThen(Effect.sleep(`${slowTiers} seconds`), reply)
      : reply;
  });
  // The default account, for a call that names none.
  const account = implement(getAccount, (input) =>
    Effect.succeed({
      account: input.account ?? "personal",
      connected_at: "2026-01-01T00:00:00.000Z",
      default: input.account === undefined,
      identity: { id: "u1", name: "A Patron" },
      labels: [],
      scopes: [],
      service: input.service,
      services: [input.service],
      sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
      status: "connected" as const,
    })
  );
  const { run, runOnTestClock } = withWatching(
    [...watchingLive, connect, account],
    {},
    settled(given)
  );
  return { includes, run, runOnTestClock, sent };
};

test("patreon serves every operation the layer has", async () => {
  const { run } = behindLayer(identity());
  const result = await run(call(listServices, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.services, [
    {
      operations: [...OPERATIONS].toSorted(),
      service: "patreon",
      version: 1,
    },
  ]);
});

test("subscriptions are the memberships, without ended ones, by name", async () => {
  const { run } = behindLayer(identity());
  const result = await run(call(listSubscriptions, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.problems, []);
  assert.deepEqual(result.success.subscriptions, [
    {
      account: "personal",
      id: "101",
      kind: "membership",
      name: "Alpha",
      paid: true,
      service: "patreon",
      since: "2025-12-01T08:00:00.000+00:00",
      thumbnail: "https://c10.patreonusercontent.com/101/small.png",
      tier: "Supporter",
      url: "https://www.patreon.com/alpha",
    },
    {
      account: "personal",
      id: "102",
      kind: "membership",
      name: "Bravo",
      paid: false,
      service: "patreon",
      thumbnail: "https://c10.patreonusercontent.com/102/small.png",
      url: "https://www.patreon.com/bravo",
    },
  ]);
});

test("with the setting on, ended memberships count too", async () => {
  const { run } = behindLayer(identity(), { former_are_subscriptions: true });
  const result = await run(call(listSubscriptions, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.subscriptions.map(({ name }) => name),
    ["Alpha", "Bravo", "Charlie"]
  );
});

test("the provider says which account it read through: the one named, or the default's name", async () => {
  const { run } = behindLayer(identity());
  const named = await run(
    call(watching.subscriptions, { account: "work", limit: 1 })
  );
  assert.ok(named._tag === "Success");
  assert.equal(named.success.account, "work");
  const fallback = await run(call(watching.subscriptions, { limit: 1 }));
  assert.ok(fallback._tag === "Success");
  assert.equal(fallback.success.account, "personal");
});

test("the provider pages its subscriptions with a cursor", async () => {
  const { run } = behindLayer(identity(), { former_are_subscriptions: true });
  const first = await run(call(watching.subscriptions, { limit: 2 }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.next_cursor, "2");
  const second = await run(
    call(watching.subscriptions, { cursor: "2", limit: 2 })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.subscriptions.map(({ name }) => name),
    ["Charlie"]
  );
  assert.equal(second.success.next_cursor, null);
  const wrong = await run(call(watching.subscriptions, { cursor: "x" }));
  assert.ok(wrong._tag === "Failure");
  assert.equal(wrong.failure._tag, "ServiceFailed");
});

test("a sign-in that ended is a problem carrying the link to sign in again", async () => {
  const { run } = behindLayer(
    new SignInRequired({
      account: "work",
      reason: "Patreon refused the sign-in.",
      service: "patreon",
      sign_in_url: "http://127.0.0.1:3111/connect/start?service=patreon",
    })
  );
  const result = await run(call(listSubscriptions, {}));
  assert.ok(result._tag === "Success");
  const [problem] = result.success.problems;
  assert.equal(result.success.problems.length, 1);
  assert.equal(problem?.code, "sign_in_required");
  assert.equal(problem?.service, "patreon");
  assert.equal(
    problem?.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=patreon"
  );
  assert.match(problem?.message ?? "", /Patreon refused the sign-in/u);
});

test("what is new and the lists are problems naming the web sessions route", async () => {
  const { run, sent } = behindLayer(identity());
  const releases = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(releases._tag === "Success");
  assert.deepEqual(releases.success.items, []);
  assert.equal(releases.success.problems[0]?.code, "not_offered");
  assert.match(
    releases.success.problems[0]?.message ?? "",
    /signed-in web sessions route/u
  );
  const lists = await run(call(listLists, {}));
  assert.ok(lists._tag === "Success");
  assert.match(lists.success.problems[0]?.message ?? "", /Saved posts/u);
  assert.equal(sent.length, 0);
});

test("progress needs another route; a watched mark is not possible at all", async () => {
  const { run } = behindLayer(identity());
  const progress = await run(
    call(getProgress, { item_ids: ["p1"], service: "patreon" })
  );
  assert.ok(
    progress._tag === "Failure" && progress.failure instanceof NotOffered
  );
  assert.match(progress.failure.route, /signed-in web sessions route/u);
  const watched = await run(
    call(setWatched, { item_id: "p1", service: "patreon", watched: true })
  );
  assert.ok(
    watched._tag === "Failure" && watched.failure instanceof NotPossible
  );
  assert.match(watched.failure.reason, /no watched mark/u);
});

test("a question with tiers slower than tiers_seconds is given up and asked again without them", async () => {
  // Patreon takes three seconds over the tiers; the worker waits one, then asks without them.
  // Without that limit the late answer would be taken as it came: one request, not two.
  const { includes, runOnTestClock } = behindLayer(
    identity(false),
    { tiers_seconds: 1 },
    3
  );
  const result = await runOnTestClock(
    untilSettled(call(listSubscriptions, {}))
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.problems, []);
  assert.deepEqual(includes, [
    "memberships,memberships.campaign,memberships.currently_entitled_tiers",
    "memberships,memberships.campaign",
  ]);
  assert.ok(
    result.success.subscriptions.every(({ tier }) => tier === undefined)
  );
});
