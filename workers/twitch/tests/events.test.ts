// The poll behind twitch::on-live and twitch::on-past-broadcast, as changes() drives it, on the
// test layer's state with connect standing in for Twitch: starting points, broadcasts going live,
// past broadcasts once their stream is over, the kept walk, Twitch's limit, and what a held cursor
// asks again. The loop's own guarantees are changes()'s, tested in iii-effect-adapters; here only
// enough of them to show the events go through it.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { ownedIn } from "removed-accounts";
import { test } from "vitest";

import { followedEvents } from "../src/events.ts";
import { RELEASES_SCOPE } from "../src/releases.ts";
import { harness, liveAt, pastBroadcast } from "./events-harness.ts";
import { alpha, beta, video } from "./fixtures.ts";

const MINUTE = 60_000;

test("the first look raises nothing; a channel going live raises on-live once, and going live again raises it again, every raise through the engine", async () => {
  const { engine, look, run, world } = harness();
  const result = await run(
    Effect.gen(function* looking() {
      world.live = [liveAt("s0", beta, world.now - 30 * MINUTE)];
      const first = yield* look();
      world.live = [...world.live, liveAt("s1", alpha, world.now)];
      const second = yield* look();
      const third = yield* look();
      // The stream ends, and the channel goes live again: a new broadcast, a new stream id.
      world.live = [];
      const fourth = yield* look();
      world.live = [liveAt("s2", alpha, world.now)];
      const fifth = yield* look();
      return [first, second, third, fourth, fifth];
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const looks = result.success;
  assert.equal(looks[0]?.skipped, "first poll: starting from now");
  assert.deepEqual(looks[0]?.codes, ["starting_point"]);
  assert.deepEqual(
    looks.map(({ emitted }) => emitted),
    [0, 1, 0, 0, 1]
  );
  assert.deepEqual(engine.raised, ["twitch::on-live s1", "twitch::on-live s2"]);
  assert.deepEqual(
    engine.payloads.map(({ event_id }) => event_id),
    ["twitch:work:live:s1", "twitch:work:live:s2"]
  );
  // Every raise goes through the engine, so its refusals come back.
  assert.deepEqual(engine.dispatches, ["remote", "remote"]);
});

test("a past broadcast is raised once its stream is over and ten minutes have passed, never while it records, under the account's label in connect", async () => {
  const { engine, look, run, world } = harness();
  const started = world.now - 30 * MINUTE;
  const result = await run(
    Effect.gen(function* recording() {
      world.live = [liveAt("s1", alpha, started)];
      world.videos = [
        pastBroadcast("v1", alpha, started, 30, "s1"),
        // Over before the first look: part of the starting point, never raised.
        pastBroadcast("v0", beta, started - 3 * 60 * MINUTE, 60),
      ];
      const first = yield* look();
      const live = yield* look();
      // The stream ends at 12:05, its past broadcast 35 minutes long.
      world.live = [];
      world.videos = [
        pastBroadcast("v1", alpha, started, 35, "s1"),
        ...world.videos.slice(1),
        // An upload is no past broadcast.
        video("u1", beta, "2026-12-12T12:04:00Z", { type: "upload" }),
      ];
      const ended = yield* look(3 * MINUTE);
      const soon = yield* look(5 * MINUTE);
      const over = yield* look(5 * MINUTE);
      const after = yield* look();
      return [first, live, ended, soon, over, after];
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const looks = result.success;
  assert.deepEqual(
    looks.map(({ emitted }) => emitted),
    [0, 0, 0, 0, 1, 0]
  );
  assert.deepEqual(
    looks.map(({ said }) => said ?? []),
    [
      ["still_recording:1"],
      ["still_recording:1"],
      ["still_recording:1"],
      ["still_recording:1"],
      [],
      [],
    ]
  );
  assert.deepEqual(engine.raised, ["twitch::on-past-broadcast v1"]);
  const [raised] = engine.payloads;
  assert.ok(raised !== undefined);
  assert.equal(raised.event_id, "twitch:work:past-broadcast:v1");
  assert.equal(raised.account, "work");
  assert.equal(raised.item.kind, "video");
  assert.equal(raised.item.live, undefined);
  assert.equal(raised.item.published_at, "2026-12-12T12:05:00.000Z");
  assert.equal(raised.item.duration_seconds, 35 * 60);
  // The account's label in connect, never the person's Twitch login or user id.
  const said = JSON.stringify(engine.payloads);
  assert.ok(!said.includes('"viewer"'), said);
  assert.ok(!said.includes('"1000"'), said);
});

test("a walk kept younger than release_cache_seconds answers the look without asking Twitch", async () => {
  const { engine, look, run, sent, world } = harness({
    release_cache_seconds: 300,
  });
  const result = await run(
    Effect.gen(function* kept() {
      yield* look();
      const read = sent.length;
      world.live = [liveAt("s1", beta, world.now)];
      const cached = yield* look();
      const asked = sent.length;
      const fresh = yield* look(5 * MINUTE);
      // Whose the cursor and the kept walk are, so they go when the person removes that account.
      const owners = yield* Effect.all([
        followedEvents.kept.owners,
        ownedIn(RELEASES_SCOPE).owners,
      ]);
      assert.deepEqual(
        owners.flat().map(({ account }) => account),
        ["work", "work"]
      );
      return { asked, cached, fresh, read };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { asked, cached, fresh, read } = result.success;
  assert.ok(read > 0);
  assert.equal(asked, read);
  assert.equal(cached.emitted, 0);
  assert.equal(fresh.emitted, 1);
  assert.deepEqual(engine.raised, ["twitch::on-live s1"]);
});

test("at Twitch's limit the poll fails until Ratelimit-Reset, and while the account is held it asks Twitch nothing", async () => {
  const { look, run, sent, world } = harness();
  const result = await run(
    Effect.gen(function* limited() {
      yield* look();
      world.limitedUntil = world.now + 2 * MINUTE;
      const refused = yield* look().pipe(Effect.flip);
      const asked = sent.length;
      const held = yield* look(1000).pipe(Effect.flip);
      return { asked, held, refused, still: sent.length };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { asked, held, refused, still } = result.success;
  assert.equal(refused._tag, "PollFailed");
  assert.equal(held._tag, "PollFailed");
  assert.ok(refused._tag === "PollFailed" && held._tag === "PollFailed");
  assert.equal(refused.retry_after_ms, MINUTE);
  assert.equal(held.retry_after_ms, MINUTE - 1000);
  assert.equal(still, asked);
});

test("a Ratelimit-Reset years away holds the account for ten minutes", async () => {
  const { look, run, sent, world } = harness();
  const result = await run(
    Effect.gen(function* limited() {
      yield* look();
      // A time in microseconds: too far away to be written as a date.
      world.limitedUntil = world.now * 1_000_000;
      const refused = yield* look().pipe(Effect.flip);
      const asked = sent.length;
      world.limitedUntil = 0;
      yield* look(10 * MINUTE);
      return { again: sent.length - asked, refused };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { again, refused } = result.success;
  assert.ok(refused._tag === "PollFailed");
  assert.equal(refused.retry_after_ms, 10 * MINUTE);
  assert.ok(again > 0);
});

test("a Ratelimit-Reset that is no whole number of seconds is a refusal without a time", async () => {
  const { look, run, world } = harness();
  const result = await run(
    Effect.gen(function* limited() {
      yield* look();
      world.limitedUntil = world.now + 2 * MINUTE + 0.5;
      return yield* look().pipe(Effect.flip);
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.ok(result.success._tag === "PollFailed", String(result.success));
  assert.equal(result.success.retry_after_ms, undefined);
});

test("a held cursor asked again finds the same changes under the same ids, plus what happened since", async () => {
  const { engine, look, run, world } = harness();
  const result = await run(
    Effect.gen(function* holding() {
      yield* look();
      world.live = [liveAt("s1", alpha, world.now)];
      // Ends at 12:02; over by the next look.
      world.videos = [pastBroadcast("v1", beta, world.now - 30 * MINUTE, 31)];
      engine.refusing.push(
        "twitch:work:live:s1",
        "twitch:work:past-broadcast:v1"
      );
      const refused = [yield* look(15 * MINUTE), yield* look()];
      world.live = [...world.live, liveAt("s2", beta, world.now)];
      const held = yield* look();
      engine.refusing.length = 0;
      const taken = yield* look();
      const after = yield* look();
      return [...refused, held, taken, after];
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    result.success.map(({ codes, emitted }) => [codes ?? [], emitted]),
    [
      [["raise_refused"], 0],
      [["raise_refused"], 0],
      [["raise_refused"], 1],
      [[], 2],
      [[], 0],
    ]
  );
  assert.deepEqual(engine.raised, [
    "twitch::on-live s2",
    "twitch::on-live s1",
    "twitch::on-past-broadcast v1",
  ]);
  assert.deepEqual(engine.tries, {
    "twitch:work:live:s1": 4,
    "twitch:work:live:s2": 1,
    "twitch:work:past-broadcast:v1": 4,
  });
});

test("a held look asked again within half a minute gets the same answer without reading Twitch", async () => {
  const { engine, look, run, sent, world } = harness();
  const result = await run(
    Effect.gen(function* soon() {
      yield* look();
      world.live = [liveAt("s1", alpha, world.now)];
      engine.refusing.push("twitch:work:live:s1");
      yield* look();
      const asked = sent.length;
      yield* look(1000);
      return { asked, still: sent.length };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.still, result.success.asked);
  assert.equal(engine.tries["twitch:work:live:s1"], 2);
});

test("a raise that may have landed is raised again under the same id, and given up after event_attempts, said with its id", async () => {
  const { engine, look, run, world } = harness({ event_attempts: 2 });
  const result = await run(
    Effect.gen(function* timingOut() {
      yield* look();
      world.live = [liveAt("s1", alpha, world.now)];
      engine.answers.push("TIMEOUT", "TIMEOUT");
      return [yield* look(), yield* look(), yield* look(), yield* look()];
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    result.success.map(({ codes, gave_up }) => [codes ?? [], gave_up ?? []]),
    [
      [["raise_failed"], []],
      [["raise_failed"], []],
      [["gave_up"], ["twitch:work:live:s1"]],
      [[], []],
    ]
  );
  assert.equal(engine.tries["twitch:work:live:s1"], 2);
  assert.deepEqual(engine.raised, []);
});

test("while nothing observes, nothing is looked at; the first subscriber back gets what went live meanwhile", async () => {
  const { engine, look, run, sent, world } = harness();
  const result = await run(
    Effect.gen(function* away() {
      yield* look();
      engine.observed = false;
      const asked = sent.length;
      world.live = [liveAt("s1", alpha, world.now)];
      const unobserved = yield* look();
      const still = sent.length;
      engine.observed = true;
      const back = yield* look();
      return { asked, back, still, unobserved };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { asked, back, still, unobserved } = result.success;
  assert.equal(unobserved.skipped, "nobody observes");
  assert.equal(still, asked);
  assert.equal(back.emitted, 1);
  assert.deepEqual(engine.raised, ["twitch::on-live s1"]);
});
