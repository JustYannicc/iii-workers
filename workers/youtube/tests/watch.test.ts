// The poll behind youtube::on-upload and youtube::on-live, as changes() drives it, on connect's
// stand-in and the test layer's state: what YouTube's answers make of a look (starting points,
// streams going live, stand-ins, channels that cannot be read, the order of what goes out), and
// what a held cursor asks again. The loop's own guarantees are changes()'s, tested in
// iii-effect-adapters; here only enough of them to show the events go through it.
import assert from "node:assert/strict";

import { Clock, Context, Effect, Layer, Schema } from "effect";
import { call, CallFailed, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { PollFailed, RestartReason } from "iii-effect-adapters/changes";
import type { PollOutput } from "iii-effect-adapters/changes";
import { Owner } from "iii-effect-adapters/owner";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { Happened, onLive, onUpload, watching } from "../src/contracts.ts";
import { pollUploads, Recent, uploadEvents } from "../src/watch.ts";
import {
  entry,
  ok,
  page,
  resourceOf,
  standIn,
  subscription,
  success,
  video,
} from "./fixtures.ts";

/** What the channels have put out, newest first, what YouTube says of each, and the time. */
const world: {
  uploads: string[];
  live: Record<string, string>;
  missing: string[];
  /** Videos whose playlist entry is YouTube's stand-in, naming no channel ("Private video"). */
  hidden: string[];
  /** A second channel followed: its uploads, and whether they can be read (else it is skipped). */
  second:
    | {
        uploads: string[];
        readable: boolean;
        /** When each video came out, if not as the first channel's do. */
        published?: Record<string, string>;
        /** An answer missing its part: an empty page that says it holds some, or no channel. */
        partial?: "empty page" | "left out" | "no uploads";
      }
    | undefined;
  /** A third channel followed, as the second. */
  third: { uploads: string[]; readable: boolean } | undefined;
  /** When each stream or premiere started and ended, as YouTube says. */
  streams: Record<string, { started?: string; ended?: string }>;
  subscriptionsPartial: boolean;
  videosPartial: boolean;
  now: number;
} = {
  hidden: [],
  live: {},
  missing: [],
  now: Date.parse("2026-12-12T09:00:00Z"),
  second: undefined,
  streams: {},
  subscriptionsPartial: false,
  third: undefined,
  uploads: [],
  videosPartial: false,
};

/** A fresh world for one test. */
const reset = () => {
  world.uploads = ["v1"];
  world.live = {};
  world.missing = [];
  world.hidden = [];
  world.second = undefined;
  world.third = undefined;
  world.streams = {};
  world.subscriptionsPartial = false;
  world.videosPartial = false;
  world.now = Date.parse("2026-12-12T09:00:00Z");
};

/** The world's time; it never wakes a sleeper, so the poll's own clock never looks. */
const worldClock: Clock.Clock = {
  currentTimeMillis: Effect.sync(() => world.now),
  currentTimeMillisUnsafe: () => world.now,
  currentTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
  currentTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
  monotonicTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
  sleep: () => Effect.never,
};

/** When a stream or premiere started and ended, as YouTube says: one not yet come is left out. */
interface StreamTimes {
  actualStartTime?: string;
  actualEndTime?: string;
}

const timesOf = (stream: { started?: string; ended?: string }) => {
  const times: StreamTimes = {};
  if (stream.started !== undefined) {
    times.actualStartTime = stream.started;
  }
  if (stream.ended !== undefined) {
    times.actualEndTime = stream.ended;
  }
  return times;
};

/** A video's details as the world has them. */
const detailsOf = (id: string) => {
  const details = video(id, { live: world.live[id] ?? "none" });
  const stream = world.streams[id];
  return stream === undefined
    ? details
    : { ...details, liveStreamingDetails: timesOf(stream) };
};

/** When the video at `at` in a channel's list came out: an hour apart, newest first. */
const listedAt = (newest: string, at: number) =>
  new Date(Date.parse(newest) - at * 3_600_000).toISOString();

const backendError = {
  body: { error: { message: "backend error" } },
  status: 500,
};

/** A channel's uploads as the world has them: the first channel's, the second's or the third's. */
const uploadsAnswer = (playlist: string | undefined) => {
  if (playlist === "UUc") {
    return world.third?.readable === true
      ? ok(
          page(
            world.third.uploads.map((id, at) =>
              entry(`e-${id}`, id, listedAt("2026-11-20T09:00:00Z", at))
            )
          )
        )
      : backendError;
  }
  const second = playlist === "UUb";
  if (second && world.second?.readable !== true) {
    return backendError;
  }
  if (second && world.second?.partial === "empty page") {
    return ok({ items: [], pageInfo: { totalResults: 2 } });
  }
  if (second && world.second?.partial === "no uploads") {
    return {
      body: { error: { code: 404, errors: [{ reason: "playlistNotFound" }] } },
      status: 404,
    };
  }
  const uploads = second ? (world.second?.uploads ?? []) : world.uploads;
  return ok(
    page(
      uploads.map((id, at) => {
        const listed = entry(
          `e-${id}`,
          id,
          world.second?.published?.[id] ?? listedAt("2026-12-11T09:00:00Z", at)
        );
        if (!world.hidden.includes(id)) {
          return listed;
        }
        const { videoOwnerChannelId: _, ...rest } = listed.snippet;
        return { ...listed, snippet: { ...rest, title: "Private video" } };
      })
    )
  );
};

/** YouTube as the world has it, by the resource asked for. */
const answerOf = (request: Parameters<typeof resourceOf>[0]) => {
  switch (resourceOf(request)) {
    case "subscriptions": {
      if (world.subscriptionsPartial) {
        return ok({ items: [], pageInfo: { totalResults: 2 } });
      }
      const followed = [
        "UCa",
        ...(world.second ? ["UCb"] : []),
        ...(world.third ? ["UCc"] : []),
      ];
      return ok(page(followed.map((id) => subscription(id))));
    }
    case "channels": {
      const followed = [
        "a",
        ...(world.second && world.second.partial !== "left out" ? ["b"] : []),
        ...(world.third ? ["c"] : []),
      ];
      return ok(
        page(
          followed.map((at) => ({
            contentDetails: { relatedPlaylists: { uploads: `UU${at}` } },
            id: `UC${at}`,
          }))
        )
      );
    }
    case "playlistItems": {
      return uploadsAnswer(request.query?.playlistId);
    }
    default: {
      if (world.videosPartial) {
        return ok({ items: [], pageInfo: { totalResults: 1 } });
      }
      const asked = (request.query?.id ?? "")
        .split(",")
        .flatMap((id) => (id === "" || world.missing.includes(id) ? [] : [id]));
      return ok(page(asked.map((id) => detailsOf(id))));
    }
  }
};

/** What the worker's connection does: its service, as `IIIWorker` provides it. */
type Connection = (typeof IIIWorker)["Service"];

/** The worker's connection, by the key iii-effect gives it, so a test sees what it sends. */
const Worker = Context.Service<IIIWorker, Connection>()("iii-effect/IIIWorker");

/** The engine's answer to a raise it did not take. */
const failed = (code: string, functionId: string) =>
  Effect.fail(
    new CallFailed({ code, functionId, message: `the engine answered ${code}` })
  );

/** The engine the events are raised through, as a test sets it. */
interface Engine {
  /** Codes the engine answers raises with, in turn, before it takes them. */
  readonly answers: string[];
  /** Events the engine refuses (FORBIDDEN) every time, by event_id. */
  readonly refusing: string[];
  /** How each raise was sent. */
  readonly dispatches: (string | undefined)[];
  /** What observers were handed: `<kind> <video id>`, and the event_ids. */
  readonly raised: string[];
  readonly ids: string[];
  /** Raises of each event_id the engine was sent, taken or not. */
  readonly tries: Record<string, number>;
}

/**
 * The worker on connect's stand-in, with the two events and their poll as changes() serves them:
 * something always observes, and each raise goes through the engine as `engine` says.
 */
const harness = (tuned: Parameters<typeof standIn>[1] = {}) => {
  const engine: Engine = {
    answers: [],
    dispatches: [],
    ids: [],
    raised: [],
    refusing: [],
    tries: {},
  };
  const observed = Layer.effect(
    Worker,
    Effect.gen(function* standing() {
      const worker = yield* Worker;
      const invoke: Connection["invoke"] = (request) => {
        const { functionId } = request;
        if (functionId !== onUpload.id && functionId !== onLive.id) {
          return worker.invoke(request);
        }
        engine.dispatches.push(request.dispatch);
        const event = Schema.decodeUnknownSync(Happened)(request.payload);
        engine.tries[event.event_id] = (engine.tries[event.event_id] ?? 0) + 1;
        const answer = engine.refusing.includes(event.event_id)
          ? "FORBIDDEN"
          : engine.answers.shift();
        // A TIMEOUT may come after the raise landed; a refusal never reaches anyone.
        if (answer === "TIMEOUT") {
          return Effect.andThen(
            worker.invoke(request),
            failed(answer, functionId)
          );
        }
        if (answer !== undefined) {
          return failed(answer, functionId);
        }
        return Effect.tap(worker.invoke(request), () =>
          Effect.sync(() => {
            const kind = functionId === onLive.id ? "live" : "upload";
            engine.raised.push(`${kind} ${event.item.id}`);
            engine.ids.push(event.event_id);
          })
        );
      };
      const connection: Connection = {
        ...worker,
        invoke,
        isObserved: () => true,
      };
      return connection;
    })
  );
  const events = uploadEvents.layer.pipe(
    Layer.provide(observed),
    Layer.provide(Layer.succeed(Clock.Clock, worldClock)),
    Layer.provide(Layer.succeed(Recent, new Map()))
  );
  const stand = standIn(answerOf, tuned, { serve: events });
  return { engine, ...stand };
};

/** One look, as the poll's clock would make it, a minute after the last. */
const look = Effect.suspend(() => {
  world.now += 60_000;
  return call(uploadEvents.spec, {});
});

/** `n` looks, one after the other. */
const looksInTurn = (n: number) =>
  Effect.all(Array.from({ length: n }, () => look));

/** The one watched account's look, out of what the poll answered. */
const only = (out: PollOutput) => {
  const [one] = out.looks ?? [];
  assert.ok(one !== undefined, JSON.stringify(out));
  return one;
};

test("the first look raises nothing; later looks raise each upload and each channel going live once, through the engine", async () => {
  reset();
  const { engine, run } = harness();
  const looks = success(
    await run(
      Effect.gen(function* looking() {
        const first = yield* look;
        // A new video, and a stream waiting to start.
        world.uploads = ["v3", "v2", "v1"];
        world.live = { v3: "upcoming" };
        const second = yield* look;
        // The stream starts.
        world.live = { v3: "live" };
        const third = yield* look;
        // Nothing changed.
        const fourth = yield* look;
        return [first, second, third, fourth].map(only);
      })
    )
  );
  assert.equal(looks[0]?.skipped, "first poll: starting from now");
  assert.deepEqual(looks[0]?.codes, ["starting_point"]);
  assert.deepEqual(
    looks.map(({ emitted }) => emitted),
    [0, 1, 1, 0]
  );
  assert.deepEqual(engine.raised, ["upload v2", "live v3"]);
  assert.deepEqual(engine.ids, [
    "youtube:work:upload:v2",
    "youtube:work:live:v3",
  ]);
  // Every raise goes through the engine, so its refusals come back.
  assert.deepEqual(engine.dispatches, ["remote", "remote"]);
});

test("a look spends only its share of the day's units; past it the poll fails until the API's day turns, and calls still answer", async () => {
  // A look of one channel is 5 units: the channel check, a page of subscriptions, the channel,
  // its uploads, and the videos' details. With 10 units and half for looks, one look fits and the
  // second is refused before it sends anything; a call someone makes still answers.
  reset();
  const { run, sent } = harness({ daily_units: 10, look_share_percent: 50 });
  const said = success(
    await run(
      Effect.gen(function* sharing() {
        yield* look;
        const before = sent.length;
        const refused = yield* Effect.flip(look);
        const after = sent.length;
        const answered = yield* Effect.result(call(watching.subscriptions, {}));
        return { after, answered, before, refused };
      })
    )
  );
  assert.ok(said.refused instanceof PollFailed, JSON.stringify(said.refused));
  assert.match(said.refused.reason, /5 of 5 look_units/u);
  // 09:02 UTC is 01:02 in Pacific time: the day turns 22 hours and 58 minutes later.
  assert.equal(said.refused.retry_after_ms, (22 * 60 + 58) * 60_000);
  assert.equal(said.after, said.before);
  assert.equal(said.answered._tag, "Success");
});

test("a new video whose details YouTube leaves out is raised with what its playlist entry shows; a stand-in entry is counted, not raised", async () => {
  reset();
  const { engine, run } = harness();
  const said = success(
    await run(
      Effect.gen(function* missing() {
        yield* look;
        // v7 comes with its details, v5 without.
        world.uploads = ["v7", "v5", "v1"];
        world.missing = ["v5"];
        const fromEntry = only(yield* look).said;
        world.missing = [];
        yield* look;
        // A private video's stand-in entry names no channel: counted, not raised.
        world.uploads = ["v6", "v7", "v5", "v1"];
        world.missing = ["v6"];
        world.hidden = ["v6"];
        const hidden = only(yield* look).said;
        return { fromEntry, hidden };
      })
    )
  );
  assert.deepEqual(said, {
    fromEntry: ["missing_details:1"],
    hidden: ["not_raised:1"],
  });
  assert.deepEqual(engine.raised, ["upload v5", "upload v7"]);
  assert.deepEqual(engine.ids, [
    "youtube:work:upload:v5",
    "youtube:work:upload:v7",
  ]);
});

test("a video that was waiting to go live and is now a plain video is raised as an upload", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* premiering() {
        yield* look;
        // A premiere is announced, then plays and ends between two looks.
        world.uploads = ["v4", "v1"];
        world.live = { v4: "upcoming" };
        yield* look;
        world.live = {};
        yield* look;
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["upload v4"]);
});

test("a waiting video with neither details nor a playlist entry left is counted, not raised", async () => {
  reset();
  const { engine, run } = harness();
  const said = success(
    await run(
      Effect.gen(function* vanishing() {
        yield* look;
        world.uploads = ["v5", "v1"];
        world.live = { v5: "upcoming" };
        yield* look;
        // It drops off the channel's newest uploads, and YouTube gives no details for it.
        world.uploads = ["v1"];
        world.missing = ["v5"];
        return only(yield* look).said;
      })
    )
  );
  assert.deepEqual(said, ["not_raised:1"]);
  assert.deepEqual(engine.raised, []);
});

test("a waiting video with no details this time keeps waiting, and goes live as live", async () => {
  reset();
  const { engine, run } = harness();
  const quiet = success(
    await run(
      Effect.gen(function* flickering() {
        yield* look;
        world.uploads = ["v9", "v1"];
        world.live = { v9: "upcoming" };
        yield* look;
        // YouTube leaves its details out for one look.
        world.missing = ["v9"];
        const { said } = only(yield* look);
        world.missing = [];
        world.live = { v9: "live" };
        yield* look;
        return said ?? [];
      })
    )
  );
  assert.deepEqual(quiet, []);
  assert.deepEqual(engine.raised, ["live v9"]);
});

test("a waiting video with nothing left to raise it with waits three looks for a skipped channel, then is counted", async () => {
  reset();
  const { engine, run } = harness();
  const said = success(
    await run(
      Effect.gen(function* waitingLong() {
        yield* look;
        world.uploads = ["v5", "v1"];
        world.live = { v5: "upcoming" };
        yield* look;
        // v5 leaves the channel's newest and YouTube gives no details; another channel stays unread.
        world.uploads = ["v1"];
        world.missing = ["v5"];
        world.second = { readable: false, uploads: ["w1"] };
        return (yield* looksInTurn(4)).map((out) => only(out).said ?? []);
      })
    )
  );
  assert.deepEqual(said, [[], [], [], ["not_raised:1"]]);
  assert.deepEqual(engine.raised, []);
});

test("a channel the walk could not read is said as unreadable, and what it put out meanwhile is raised once it is read", async () => {
  reset();
  const { engine, run } = harness();
  const codes = success(
    await run(
      Effect.gen(function* skippedTwice() {
        // The first look cannot read the second channel; it puts out c2; the next look cannot
        // either; then it is read.
        world.second = { readable: false, uploads: ["c1"] };
        yield* look;
        world.second = {
          published: { c2: "2026-12-12T09:01:30Z" },
          readable: false,
          uploads: ["c2", "c1"],
        };
        const skipped = only(yield* look).codes;
        world.second = { ...world.second, readable: true };
        yield* look;
        return skipped;
      })
    )
  );
  assert.deepEqual(codes, ["unreadable"]);
  assert.deepEqual(engine.raised, ["upload c2"]);
});

test("a channel's first read is its starting point: one the first look skipped, or followed since, raises nothing old", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* starting() {
        // The first look cannot read the second channel.
        world.second = { readable: false, uploads: ["w2", "w1"] };
        yield* look;
        // Read now: what it shows is its starting point; what it puts out after is raised.
        world.second = { readable: true, uploads: ["w2", "w1"] };
        yield* look;
        world.second = { readable: true, uploads: ["w3", "w2", "w1"] };
        yield* look;
        // A third channel followed since, with what it had put out before.
        world.third = { readable: true, uploads: ["k2", "k1"] };
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["upload w3"]);
});

test("a channel read for the first time raises what it put out since the last look, and nothing older", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* entering() {
        yield* look;
        // It only now ranks among the channels walked, with an upload from after the last look.
        world.now += 60 * 60_000;
        world.second = {
          published: { y3: "2026-12-12T09:30:00Z" },
          readable: true,
          uploads: ["y3", "y2", "y1"],
        };
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["upload y3"]);
});

test("a channel whose first read answers no uploads keeps no starting point: what came after it was first tried is raised", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* passingNone() {
        // The first look cannot read the second channel; the next one is told it has no uploads.
        world.second = { readable: false, uploads: [] };
        yield* look;
        world.second = { partial: "no uploads", readable: true, uploads: [] };
        yield* look;
        // Read: o1 from before the first look, o2 from between the first two.
        world.second = {
          published: { o2: "2026-12-12T09:01:30Z" },
          readable: true,
          uploads: ["o2", "o1"],
        };
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["upload o2"]);
});

test("a stream in a channel's starting point raises on-live when it starts; one that started since goes live, and one that started and ended since is an upload", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* startedSince() {
        // The first look cannot read the second channel: one stream waits, two are scheduled.
        world.second = { readable: false, uploads: ["s3", "s2", "s1"] };
        world.live = { s3: "upcoming" };
        yield* look;
        // s1 and s2 start after the first look; s2 also ends. Then the channel is read.
        world.live = { s1: "live", s3: "upcoming" };
        world.streams = {
          s1: { started: "2026-12-12T09:01:20Z" },
          s2: {
            ended: "2026-12-12T09:01:40Z",
            started: "2026-12-12T09:01:10Z",
          },
        };
        world.second = { readable: true, uploads: ["s3", "s2", "s1"] };
        yield* look;
        world.live = { s1: "live", s3: "live" };
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["live s1", "upload s2", "live s3"]);
});

const partly = async (partial: "empty page" | "left out") => {
  reset();
  const { engine, run } = harness();
  const codes = success(
    await run(
      Effect.gen(function* partlyRead() {
        yield* look;
        world.second = { readable: true, uploads: ["p2", "p1"] };
        world.live = { p2: "upcoming" };
        yield* look;
        // p2 goes live; then p3 comes out while the channel's answer is partial.
        world.live = { p2: "live" };
        yield* look;
        world.second = { partial, readable: true, uploads: ["p3", "p2", "p1"] };
        const skipped = only(yield* look).codes;
        world.second = { readable: true, uploads: ["p3", "p2", "p1"] };
        yield* look;
        return skipped;
      })
    )
  );
  assert.deepEqual(codes, ["unreadable"]);
  assert.deepEqual(engine.raised, ["live p2", "upload p3"]);
};

test("a channel whose page is empty though it says it holds some is skipped and said: nothing of it is seen or ends", async () => {
  await partly("empty page");
});

test("a channel the answer leaves out is skipped and said: nothing of it is seen or ends", async () => {
  await partly("left out");
});

const failsTheLook = async (
  breakIt: () => void,
  mendIt: () => void
): Promise<void> => {
  reset();
  const { engine, run } = harness();
  const refusal = success(
    await run(
      Effect.gen(function* emptyButNot() {
        yield* look;
        world.uploads = ["v4", "v1"];
        breakIt();
        const refused = yield* Effect.flip(look);
        mendIt();
        yield* look;
        return refused;
      })
    )
  );
  assert.ok(refusal instanceof PollFailed, JSON.stringify(refusal));
  assert.match(refusal.reason, /empty though it said it held some/u);
  assert.deepEqual(engine.raised, ["upload v4"]);
};

test("a subscriptions answer with no items though it says there are some fails the poll, and the cursor stays", async () => {
  await failsTheLook(
    () => {
      world.subscriptionsPartial = true;
    },
    () => {
      world.subscriptionsPartial = false;
    }
  );
});

test("a details answer with no items though it says it holds some fails the poll, and the cursor stays", async () => {
  await failsTheLook(
    () => {
      world.videosPartial = true;
    },
    () => {
      world.videosPartial = false;
    }
  );
});

test("a known channel whose whole read is new is said as beyond_newest: older ones may have gone unread", async () => {
  reset();
  const { engine, run } = harness();
  const said = success(
    await run(
      Effect.gen(function* busy() {
        yield* look;
        world.uploads = Array.from({ length: 10 }, (_, n) => `n${10 - n}`);
        return only(yield* look).said;
      })
    )
  );
  assert.deepEqual(said, ["beyond_newest:1"]);
  assert.equal(engine.raised.length, 10);
  assert.deepEqual(engine.raised.slice(0, 2), ["upload n1", "upload n2"]);
});

test("each channel's changes go out oldest first, and channels take turns by when their next video came out", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* interleaved() {
        world.second = {
          published: { w1: "2026-12-10T00:00:00Z" },
          readable: true,
          uploads: ["w1"],
        };
        yield* look;
        // The first channel's: v3 at 09:00, v2 at 08:00 the day before; the second's in between.
        world.uploads = ["v3", "v2", "v1"];
        world.second = {
          published: {
            w1: "2026-12-10T00:00:00Z",
            w2: "2026-12-11T07:30:00Z",
            w3: "2026-12-11T08:30:00Z",
          },
          readable: true,
          uploads: ["w3", "w2", "w1"],
        };
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, [
    "upload w2",
    "upload v2",
    "upload w3",
    "upload v3",
  ]);
});

test("a raise the engine refuses stays due past event_attempts under the same id, while the held look still raises what is new", async () => {
  reset();
  const { engine, run } = harness();
  const looks = success(
    await run(
      Effect.gen(function* refusing() {
        yield* look;
        world.uploads = ["v2", "v1"];
        engine.refusing.push("youtube:work:upload:v2");
        const refused = yield* looksInTurn(3);
        // Something new while v2 waits: the held look asks again from the same cursor.
        world.uploads = ["v3", "v2", "v1"];
        const held = yield* look;
        engine.refusing.length = 0;
        const taken = yield* look;
        const after = yield* look;
        return [...refused, held, taken, after].map(only);
      })
    )
  );
  assert.deepEqual(
    looks.map(({ codes, emitted }) => [codes ?? [], emitted]),
    [
      [["raise_refused"], 0],
      [["raise_refused"], 0],
      [["raise_refused"], 0],
      [["raise_refused"], 1],
      [[], 1],
      [[], 0],
    ]
  );
  assert.deepEqual(engine.raised, ["upload v3", "upload v2"]);
  assert.equal(engine.tries["youtube:work:upload:v2"], 5);
});

test("a raise that may have landed is raised again at the next look under the same id, and given up after event_attempts, said with its id", async () => {
  reset();
  const { engine, run } = harness({ event_attempts: 2 });
  const looks = success(
    await run(
      Effect.gen(function* timingOut() {
        yield* look;
        world.uploads = ["v2", "v1"];
        engine.answers.push("TIMEOUT", "TIMEOUT");
        return (yield* looksInTurn(4)).map((out) => only(out));
      })
    )
  );
  assert.deepEqual(
    looks.map(({ codes, gave_up }) => [codes ?? [], gave_up ?? []]),
    [
      [["raise_failed"], []],
      [["raise_failed"], []],
      [["gave_up"], ["youtube:work:upload:v2"]],
      [[], []],
    ]
  );
  assert.equal(engine.tries["youtube:work:upload:v2"], 2);
  assert.deepEqual(engine.raised, []);
});

test("a stream whose on-live timed out is raised again as live at the next look, once taken", async () => {
  reset();
  const { engine, run } = harness();
  success(
    await run(
      Effect.gen(function* going() {
        yield* look;
        world.uploads = ["v7", "v1"];
        world.live = { v7: "upcoming" };
        yield* look;
        world.live = { v7: "live" };
        engine.answers.push("TIMEOUT");
        yield* look;
        yield* look;
        yield* look;
      })
    )
  );
  assert.deepEqual(engine.raised, ["live v7"]);
  assert.equal(engine.tries["youtube:work:live:v7"], 2);
});

test("a first look says when the look before changes() left its records, and raises nothing", async () => {
  reset();
  const { engine, run } = harness();
  const said = success(
    await run(
      Effect.gen(function* leftOver() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: "youtube.watch",
          value: { checked_at: "", live: [], seen: ["v1"], upcoming: [] },
        });
        world.uploads = ["v2", "v1"];
        const first = only(yield* look);
        const second = only(yield* look);
        return [first.said, second.said ?? []];
      })
    )
  );
  assert.deepEqual(said, [
    ["old_look_records: delete cursor/work and due/work in youtube.watch"],
    [],
  ]);
  assert.deepEqual(engine.raised, []);
});

test("check_every_minutes 0 stops the looks: no account is looked at, YouTube is asked nothing, and nothing is raised", async () => {
  reset();
  const { engine, run, sent } = harness({ check_every_minutes: 0 });
  const looked = success(
    await run(
      Effect.gen(function* stopped() {
        const first = yield* look;
        world.uploads = ["v2", "v1"];
        const second = yield* look;
        return [first.looks, second.looks];
      })
    )
  );
  assert.deepEqual(looked, [[], []]);
  assert.deepEqual(sent, []);
  assert.deepEqual(engine.raised, []);
});

test("a held look asked again within half a minute of its answer gets the same answer without reading YouTube again", async () => {
  reset();
  const { engine, run, sent } = harness({ raises_per_look: 1 });
  const said = success(
    await run(
      Effect.gen(function* drained() {
        yield* look;
        world.uploads = ["v3", "v2", "v1"];
        const first = only(yield* look);
        const before = sent.length;
        // changes() asks again a second later, as after more_due.
        world.now += 1000;
        const again = only(yield* call(uploadEvents.spec, {}));
        return { again, asked: sent.length - before, first };
      })
    )
  );
  assert.deepEqual(said.first.codes, ["more_due"]);
  assert.equal(said.again.emitted, 1);
  assert.equal(said.asked, 0);
  assert.deepEqual(engine.raised, ["upload v2", "upload v3"]);
});

// The poll alone, as changes() asks it, from a cursor the test gives.
const pollOnce = defineFunction({
  description: "Test: one poll of the default account from a cursor.",
  error: PollFailed,
  id: "youtube::test-poll",
  input: Schema.Struct({ cursor: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    changes: Schema.Array(Happened),
    cursor: Schema.String,
    owner: Schema.optional(Owner),
    restarted: Schema.optionalKey(Schema.UndefinedOr(RestartReason)),
    said: Schema.optionalKey(Schema.UndefinedOr(Schema.Array(Schema.String))),
  }),
});

const polling = (recent = new Map()) =>
  standIn(
    answerOf,
    {},
    {
      serve: serve(
        implement(pollOnce, ({ cursor }) =>
          pollUploads(cursor, "").pipe(
            Effect.map(({ changes, owner, restarted, said, ...rest }) => ({
              changes,
              cursor: rest.cursor,
              owner,
              restarted,
              said,
            })),
            Effect.provideService(Clock.Clock, worldClock),
            Effect.provideService(Recent, recent)
          )
        )
      ),
    }
  );

test("asked again from a held cursor, the poll finds the same changes under the same ids, whatever the time", async () => {
  reset();
  const { run } = polling();
  const answers = success(
    await run(
      Effect.gen(function* holding() {
        const start = yield* call(pollOnce, {});
        // Whose the cursor is, so it goes when the person removes that account.
        assert.equal(start.owner?.account, "work");
        world.uploads = ["v3", "v2", "v1"];
        world.live = { v3: "live" };
        world.streams = { v3: { started: "2026-12-12T09:00:30Z" } };
        world.now += 60_000;
        const once = yield* call(pollOnce, { cursor: start.cursor });
        world.now += 60 * 60_000;
        const again = yield* call(pollOnce, { cursor: start.cursor });
        return [once, again].map(({ changes }) =>
          changes.map(({ event_id }) => event_id)
        );
      })
    )
  );
  assert.deepEqual(answers, [
    ["youtube:work:upload:v2", "youtube:work:live:v3"],
    ["youtube:work:upload:v2", "youtube:work:live:v3"],
  ]);
});

test("another account's cursor starts again from now; one this version cannot read fails the poll, naming the reset", async () => {
  reset();
  const { run } = polling();
  const said = success(
    await run(
      Effect.gen(function* restarting() {
        const start = yield* call(pollOnce, {});
        world.uploads = ["v2", "v1"];
        const elsewhere = yield* call(pollOnce, {
          cursor: start.cursor.replace('"account":"work"', '"account":"home"'),
        });
        const unreadable = yield* Effect.flip(
          call(pollOnce, { cursor: "{ not a cursor" })
        );
        return { elsewhere, unreadable };
      })
    )
  );
  assert.equal(said.elsewhere.restarted, "account_changed");
  assert.deepEqual(said.elsewhere.changes, []);
  assert.ok(said.unreadable instanceof PollFailed);
  assert.match(said.unreadable.reason, /youtube::on-upload::poll::reset/u);
});
