// The walk behind releases, against a stand-in connect: read once for several pages and calls
// while it is kept, requests for one account a pace apart across calls, and Twitch's limit kept.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Clock, Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, CallFailed } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";
import { listReleases } from "watching/contracts";
import { untilSettled } from "watching/testing";

import { watching } from "../src/contracts.ts";
import { cameOutSince, RECORDING_MS, RELEASES_SCOPE } from "../src/releases.ts";
import type { Walk } from "../src/releases.ts";
import { toVideo } from "../src/shapes.ts";
import {
  alpha,
  behindRouter,
  beta,
  followed,
  ok,
  twitch,
  video,
} from "./fixtures.ts";

/** Twitch: the followed channels, nobody live, and each channel's videos as the test sets them. */
const channelsWith =
  (videos: { now: ReturnType<typeof video>[] }) => (sent: Sent) => {
    if (sent.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta] });
    }
    if (sent.path === "/helix/streams/followed") {
      return ok({ data: [] });
    }
    return ok({
      data: videos.now.filter(({ user_id }) => user_id === sent.query?.user_id),
    });
  };

test("a walk is read once and kept in state: further pages and calls within release_cache_seconds, from the same since or a later one, ask Twitch nothing", async () => {
  const many = [0, 1, 2].map((index) =>
    video(`u${index}`, alpha, `2026-12-0${index + 2}T10:00:00Z`, {
      type: "upload",
    })
  );
  const { run, sent } = twitch(channelsWith({ now: many }), {
    settings: { release_cache_seconds: 300 },
  });
  const since = "2026-12-01T00:00:00Z";
  const result = await run(
    Effect.gen(function* pages() {
      const first = yield* call(watching.releases, { limit: 2, since });
      const second = yield* call(watching.releases, {
        cursor: first.next_cursor ?? "",
        limit: 2,
        since,
      });
      const again = yield* call(watching.releases, { limit: 2, since });
      // A later since is read from the same walk too: it holds everything since the earlier one.
      const later = yield* call(watching.releases, {
        since: "2026-12-03T12:00:00Z",
      });
      const kept = yield* call(stateGet, {
        key: "work",
        scope: RELEASES_SCOPE,
      });
      return {
        counts: [
          first.items.length,
          second.items.length,
          again.items.length,
          later.items.length,
        ],
        kept,
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.counts, [2, 1, 2, 1]);
  // Kept in the engine's state, where every copy of the worker reads it.
  assert.ok(result.success.kept !== null);
  // One walk: the followed channels, who is live, and each of the two channels' videos, past
  // broadcasts asked on their own.
  assert.equal(
    sent.filter(({ path }) => path === "/helix/videos").length,
    (followed.length - 1) * 2
  );
  assert.equal(
    sent.filter(({ path }) => path === "/helix/channels/followed").length,
    1
  );
});

test("requests for one account go pace_ms apart, across calls", async () => {
  const sent: Sent[] = [];
  const { runOnTestClock } = behindRouter(
    channelsWith({ now: [] }),
    { pace_ms: 200 },
    sent
  );
  const since = "2026-12-01T00:00:00Z";
  const result = await runOnTestClock(
    untilSettled(
      Effect.gen(function* paced() {
        const start = yield* Clock.currentTimeMillis;
        // Two callers of the layer at once, each walking the account's followed channels.
        const answers = yield* Effect.all(
          [
            call(listReleases, { services: ["twitch"], since }),
            call(listReleases, { services: ["twitch"], since }),
          ],
          { concurrency: 2 }
        );
        return {
          elapsed: (yield* Clock.currentTimeMillis) - start,
          problems: answers.flatMap(({ problems }) => problems),
        };
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.problems, []);
  // Two walks: followed channels, who is live, and two channels' videos each, past broadcasts
  // asked on their own.
  assert.equal(sent.length, 12);
  assert.ok(
    result.success.elapsed >= (sent.length - 1) * 200,
    `${sent.length} requests in ${result.success.elapsed} ms of test time`
  );
});

test("at Twitch's limit the account's next request waits until Ratelimit-Reset, and the answer says when", async () => {
  const sent: Sent[] = [];
  const listed = channelsWith({ now: [] });
  // The first request meets Twitch's limit, which resets three seconds after the test clock's start,
  // within the layer's wait for a provider.
  const limited = (asked: Sent) =>
    sent.length === 1
      ? {
          body: {
            error: "Too Many Requests",
            message: "Too Many Requests",
            status: 429,
          },
          headers: { "Ratelimit-Reset": "3" },
          status: 429,
        }
      : listed(asked);
  const { runOnTestClock } = behindRouter(limited, {}, sent);
  const since = "2026-12-01T00:00:00Z";
  const result = await runOnTestClock(
    untilSettled(
      Effect.gen(function* limit() {
        const first = yield* call(listReleases, {
          services: ["twitch"],
          since,
        });
        const before = yield* Clock.currentTimeMillis;
        const second = yield* call(listReleases, {
          services: ["twitch"],
          since,
        });
        return {
          after: yield* Clock.currentTimeMillis,
          before,
          first: first.problems,
          second: second.problems,
        };
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.first.length, 1);
  assert.match(
    JSON.stringify(result.success.first),
    /resets at 1970-01-01T00:00:03\.000Z/u
  );
  assert.deepEqual(result.success.second, []);
  assert.ok(result.success.before < 3000);
  assert.ok(
    result.success.after >= 3000,
    `the second walk ended at ${result.success.after} ms of test time`
  );
});

test("a kept walk is read again once release_cache_seconds pass", async () => {
  const sent: Sent[] = [];
  const { runOnTestClock } = behindRouter(
    channelsWith({ now: [] }),
    { release_cache_seconds: 300 },
    sent
  );
  const since = "2026-12-01T00:00:00Z";
  const followedReads = () =>
    sent.filter(({ path }) => path === "/helix/channels/followed").length;
  const result = await runOnTestClock(
    untilSettled(
      Effect.gen(function* expiring() {
        yield* call(listReleases, { services: ["twitch"], since });
        yield* call(listReleases, { services: ["twitch"], since });
        const kept = followedReads();
        yield* TestClock.adjust(Duration.seconds(301));
        yield* call(listReleases, { services: ["twitch"], since });
        return { kept, expired: followedReads() };
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { expired: 2, kept: 1 });
});

test("with release_cache_seconds at 0, a walk left in state is deleted", async () => {
  const { run } = twitch(channelsWith({ now: [] }));
  const left: Walk = {
    at: 0,
    channels: 0,
    from: 0,
    live: [],
    next: null,
    page: null,
    requests: 0,
    skipped: 0,
    streams: [],
    under: "[]",
    user: "1000",
    videos: [],
  };
  const result = await run(
    Effect.gen(function* forgetting() {
      yield* call(stateSet, {
        key: "work",
        scope: RELEASES_SCOPE,
        value: left,
      });
      yield* call(watching.releases, { since: "2026-12-01T00:00:00Z" });
      return yield* call(stateGet, { key: "work", scope: RELEASES_SCOPE });
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, null);
});

test("state not answering costs only the cache, and is said once when it starts and once when it works again", async () => {
  let stateUp = false;
  const events: WideEvent[] = [];
  const { run, sent } = twitch(channelsWith({ now: [] }), {
    intercept: (made, proceed) =>
      made.functionId === stateGet.id && !stateUp
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "state did not answer",
            })
          )
        : proceed,
    onEvent: (event) => {
      events.push(event);
    },
    settings: { release_cache_seconds: 300 },
  });
  const since = "2026-12-01T00:00:00Z";
  const result = await run(
    Effect.gen(function* stateAway() {
      // Three calls that cannot read the kept walk each read Twitch again.
      for (const _ of [1, 2, 3]) {
        yield* call(watching.releases, { since });
      }
      stateUp = true;
      yield* call(watching.releases, { since });
      yield* call(watching.releases, { since });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // Each walk asks the followed channels once; the fourth found the third's walk kept.
  assert.equal(
    sent.filter(({ path }) => path === "/helix/channels/followed").length,
    3
  );
  const logs = JSON.stringify(events.map((event) => event.requestLogs ?? []));
  const count = (text: string) => logs.split(text).length - 1;
  assert.equal(
    count(
      "reading the kept releases walk of work from state failed: state did not answer"
    ),
    1
  );
  assert.equal(
    count("reading the kept releases walk of work from state works again"),
    1
  );
});

test("a kept walk knows only what it read: a broadcast live or just ended then waits for a later walk", () => {
  const read = Date.parse("2026-12-10T12:00:00Z");
  // An hour's broadcast that ended this many minutes before the walk was read.
  const broadcast = (id: string, endedBefore: number, streamId: string) =>
    toVideo(
      video(
        id,
        alpha,
        new Date(read - (endedBefore + 60) * 60_000).toISOString(),
        {
          duration: "1h0m0s",
          stream_id: streamId,
        }
      )
    );
  const walk: Walk = {
    at: read,
    channels: 1,
    from: 0,
    live: ["live-1"],
    next: null,
    page: "p2",
    requests: 0,
    skipped: 0,
    streams: [],
    under: "[]",
    user: "1000",
    videos: [
      // Live when the walk was read, on a later channel page whose streams it does not give,
      // its length as Twitch last counted it, twenty minutes behind.
      broadcast("still-live", 20, "live-1"),
      // Ended five minutes before the walk was read: it may still have been recording.
      broadcast("just-ended", 5, "s-2"),
      // Ended fifteen minutes before: done.
      broadcast("done", 15, "s-3"),
    ],
  };
  // Asked half an hour after the walk was read, as a kept walk may be.
  const given = cameOutSince(
    walk,
    read - RECORDING_MS * 6,
    new Set(["archive"]),
    3_600_000
  );
  assert.deepEqual(
    given.map(({ id }) => id),
    ["done"]
  );
});
