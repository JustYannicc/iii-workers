// The look behind youtube::on-upload and youtube::on-live, on connect's stand-in and the test
// layer's state: the first look records and raises nothing; later ones raise a new upload and a
// channel going live; two copies looking at once against one state raise each change at least
// once, every raise of it under the same event_id. The events are served by handlers that record
// what they were raised with.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Context, Effect, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  call,
  CallFailed,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import { onLive, onUpload, watching } from "../src/contracts.ts";
import { Copy, newCopy } from "../src/cursor.ts";
import type { CopyMemory } from "../src/cursor.ts";
import { Raiser } from "../src/raise.ts";
import {
  checkAccount,
  Cursors,
  MOST_TRIES,
  WATCH_SCOPE,
} from "../src/watch.ts";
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

/**
 * What the channel has put out, newest first, whether each is live, the videos whose details
 * YouTube leaves out, whether the poll's cursor records, and the time of the next look.
 */
const world: {
  uploads: string[];
  live: Record<string, string>;
  missing: string[];
  /**
   * A look's write that fails, by its number in the look: landing first, or refused outright; or,
   * `stops`, landing and then stopping the look, as its call's timeout would.
   */
  fault: { write: number; lands: boolean; stops?: boolean } | undefined;
  /** Something that happens before a look's write is sent, such as another copy looking. */
  stall:
    | { write: number; happens: Effect.Effect<void, never, IIIWorker> }
    | undefined;
  /** Something that happens right after a look's read of a record (1, the cursor; 2, the due list). */
  stallRead:
    | { read: number; happens: Effect.Effect<void, never, IIIWorker> }
    | undefined;
  /** How many records the current look has read. */
  reads: number;
  /** The keys the current look wrote, in order. */
  written: string[];
  /**
   * yes; lost (every compare-and-set loses, the records unmoved); fails (the state worker refuses
   * every write); final-fails (a look's first write holds, the ones after it are refused);
   * landed-lost (a look's later writes land, and their answers are lost); or first-landed-lost
   * (a look's first write lands, and its answer is lost).
   */
  records:
    | "yes"
    | "lost"
    | "fails"
    | "final-fails"
    | "landed-lost"
    | "first-landed-lost";
  /** How many writes the current look has made. */
  writes: number;
  /** How many raises of on-upload fail before they are taken. */
  raiseFails: number;
  /** How many raises of on-live fail before they are taken. */
  liveFails: number;
  /** Videos whose playlist entry is YouTube's stand-in, naming no channel ("Private video"). */
  hidden: string[];
  /** A second channel followed: its uploads, and whether they can be read (else it is skipped). */
  second:
    | {
        uploads: string[];
        readable: boolean;
        /** When each video came out, if not days before the first look. */
        published?: Record<string, string>;
        /** An answer missing its part: an empty page that says it holds some, or no channel. */
        partial?: "empty page" | "left out" | "no uploads";
      }
    | undefined;
  /** A third channel followed, as the second. */
  third: { uploads: string[]; readable: boolean } | undefined;
  /** When each stream or premiere started and ended, as YouTube says. */
  streams: Record<string, { started?: string; ended?: string }>;
  /** Videos whose details do not say whether they are live. */
  noState: string[];
  /** Whether the subscriptions answer has no items though it says the person follows some. */
  subscriptionsPartial: boolean;
  /** Whether the videos' details answer has no items though it says it holds some. */
  videosPartial: boolean;
  now: number;
} = {
  live: {},
  missing: [],
  now: Date.parse("2026-12-12T09:00:00Z"),
  hidden: [],
  liveFails: 0,
  noState: [],
  streams: {},
  subscriptionsPartial: false,
  third: undefined,
  videosPartial: false,
  raiseFails: 0,
  fault: undefined,
  stall: undefined,
  stallRead: undefined,
  reads: 0,
  written: [],
  records: "yes",
  writes: 0,
  second: undefined,
  uploads: [],
};

/** The poll's records in the test layer's state, or a store that never records when told so. */
const cursorsAsWorld = Effect.gen(function* standing() {
  const cursors = yield* Cursors;
  const swap = (
    ...[key, expected, value]: Parameters<typeof cursors.swap>
  ): ReturnType<typeof cursors.swap> => {
    world.writes += 1;
    world.written.push(key);
    const { stall } = world;
    if (stall?.write === world.writes) {
      const at = world.writes;
      world.stall = undefined;
      return Effect.andThen(stall.happens, () => {
        world.writes = at - 1;
        return swap(key, expected, value);
      });
    }
    const refused = Effect.fail(
      new CallFailed({
        code: "FORBIDDEN",
        functionId: "state::compare-and-set",
        message: "the state worker refused the write",
      })
    );
    const later = world.writes > 1;
    if (world.fault?.write === world.writes && world.fault.stops === true) {
      return Effect.andThen(
        cursors.swap(key, expected, value),
        Effect.interrupt
      );
    }
    if (world.fault?.write === world.writes) {
      return world.fault.lands
        ? Effect.andThen(cursors.swap(key, expected, value), refused)
        : refused;
    }
    if (
      world.records === "fails" ||
      (world.records === "final-fails" && later)
    ) {
      return refused;
    }
    if (
      (world.records === "landed-lost" && later) ||
      (world.records === "first-landed-lost" && !later)
    ) {
      return Effect.andThen(cursors.swap(key, expected, value), refused);
    }
    return world.records === "lost"
      ? Effect.succeed(false)
      : cursors.swap(key, expected, value);
  };
  const get = (key: string) =>
    Effect.tap(cursors.get(key), () => {
      world.reads += 1;
      const { stallRead } = world;
      if (stallRead?.read !== world.reads) {
        return Effect.void;
      }
      const at = world.reads;
      world.stallRead = undefined;
      return Effect.andThen(
        stallRead.happens,
        Effect.sync(() => {
          world.reads = at;
        })
      );
    });
  return { get, swap };
});

/** What the worker's connection does: its service, as `IIIWorker` provides it. */
type Connection = (typeof IIIWorker)["Service"];

/** The worker's connection, by the key iii-effect gives it, so a test sees what it sends. */
const Worker = Context.Service<IIIWorker, Connection>()("iii-effect/IIIWorker");

/** Raises refused with a code the engine gives, and how many raises each event_id had. */
interface Engine {
  /** Codes the engine answers raises with, in turn, before it takes them. */
  answers: string[];
  /** Something that happens while a given raise is in flight, such as another copy looking. */
  during:
    | { eventId: string; happens: Effect.Effect<void, never, IIIWorker> }
    | undefined;
  /** An event whose raise stops the look, as its call's timeout would. */
  stopAt: string | undefined;
  /** The copy of the worker that looks: a new one stands for a restart, or a second copy. */
  copy: CopyMemory;
  /** How each raise was sent to the engine. */
  dispatches: unknown[];
  refuse: { code: string; times: number } | undefined;
  /** Events the engine refuses (FORBIDDEN) every time. */
  refusing: string[];
  tries: Record<string, number>;
}
const engine: Engine = {
  answers: [],
  during: undefined,
  stopAt: undefined,
  copy: newCopy(),
  dispatches: [],
  refuse: undefined,
  refusing: [],
  tries: {},
};

/** The stored due list, as the look writes it beside the cursor. */
const DueList = Schema.Struct({
  retry: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      tries: Schema.optionalKey(Schema.Int),
    })
  ),
});

/** Fails the look, as no outcome should, when `event` is raised without a claim on the due list. */
const requireClaim = (
  kind: string,
  event: {
    readonly account: string;
    readonly event_id: string;
    readonly item: { readonly id: string };
  }
) =>
  Effect.gen(function* claimed() {
    const stored = yield* call(stateGet, {
      key: `due/${event.account}`,
      scope: WATCH_SCOPE,
    });
    const due = Schema.decodeUnknownSync(DueList)(stored ?? { retry: [] });
    const held = due.retry.some(
      (one) =>
        one.id === event.item.id && one.kind === kind && (one.tries ?? 0) >= 1
    );
    if (!held) {
      yield* Effect.die(
        new Error(`${event.event_id} was raised without a claim`)
      );
    }
  }).pipe(Effect.orDie);

/** How events are raised: as the worker raises them, unless the engine is told to refuse. */
const raiserAsEngine = Effect.gen(function* standing() {
  const raiser = yield* Raiser;
  const asTheEngine = (
    kind: "upload" | "live",
    event: Parameters<typeof raiser.raise>[1]
  ): Effect.Effect<
    Parameters<typeof raiser.raise>[1],
    CallFailed,
    IIIWorker
  > => {
    const inFlight = engine.during;
    if (inFlight?.eventId === event.event_id) {
      engine.during = undefined;
      return Effect.andThen(inFlight.happens, () => asTheEngine(kind, event));
    }
    engine.tries[event.event_id] = (engine.tries[event.event_id] ?? 0) + 1;
    if (engine.stopAt === event.event_id) {
      return Effect.interrupt;
    }
    const answer = engine.refusing.includes(event.event_id)
      ? "FORBIDDEN"
      : engine.answers.shift();
    if (answer !== undefined) {
      return Effect.fail(
        new CallFailed({
          code: answer,
          functionId: `youtube::on-${kind}`,
          message: `the engine answered ${answer}`,
        })
      );
    }
    const { refuse } = engine;
    if (refuse !== undefined && refuse.times > 0) {
      refuse.times -= 1;
      const failed = Effect.fail(
        new CallFailed({
          code: refuse.code,
          functionId: `youtube::on-${kind}`,
          message: `the engine answered ${refuse.code}`,
        })
      );
      // A refusal never reaches anyone; a TIMEOUT may come after the raise landed.
      return refuse.code === "TIMEOUT"
        ? Effect.andThen(raiser.raise(kind, event), failed)
        : failed;
    }
    return raiser.raise(kind, event);
  };
  return {
    raise: (
      kind: "upload" | "live",
      event: Parameters<typeof raiser.raise>[1]
    ) =>
      Effect.andThen(requireClaim(kind, event), () => asTheEngine(kind, event)),
  };
});

/** One look at the default account, on the test clock at the world's time. */
const lookNow = Effect.gen(function* looking() {
  yield* TestClock.setTime(world.now);
  world.writes = 0;
  world.reads = 0;
  world.written = [];
  const cursors = yield* cursorsAsWorld;
  const raiser = yield* raiserAsEngine;
  return yield* checkAccount("").pipe(
    Effect.provideService(Cursors, cursors),
    Effect.provideService(Copy, engine.copy),
    Effect.provideService(Raiser, raiser)
  );
}).pipe(Effect.provide(TestClock.layer()));

/** When a stream or premiere started and ended, as YouTube says. */
interface StreamTimes {
  actualStartTime?: string;
  actualEndTime?: string;
}

/** A video's details as the world has them. */
const detailsOf = (id: string) => {
  const details = video(id, { live: world.live[id] ?? "none" });
  const stream = world.streams[id];
  const { liveBroadcastContent: _, ...stateless } = details.snippet;
  const answer: {
    snippet: Partial<typeof details.snippet>;
    liveStreamingDetails?: StreamTimes;
  } & Omit<typeof details, "snippet"> = { ...details };
  if (world.noState.includes(id)) {
    answer.snippet = stateless;
  }
  if (stream !== undefined) {
    const times: StreamTimes = {};
    if (stream.started !== undefined) {
      times.actualStartTime = stream.started;
    }
    if (stream.ended !== undefined) {
      times.actualEndTime = stream.ended;
    }
    answer.liveStreamingDetails = times;
  }
  return answer;
};

/** When the video at `at` in a channel's list came out: an hour apart, newest first, as YouTube lists them. */
const listedAt = (newest: string, at: number) =>
  new Date(Date.parse(newest) - at * 3_600_000).toISOString();

/** A channel's uploads as the world has them: the first channel's, or the second's. */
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
      : { body: { error: { message: "backend error" } }, status: 500 };
  }
  const second = playlist === "UUb";
  if (second && world.second?.readable !== true) {
    return {
      body: { error: { message: "backend error" } },
      status: 500,
    };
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
        return {
          ...listed,
          snippet: { ...rest, title: "Private video" },
        };
      })
    )
  );
};

/** The worker on connect's stand-in, with the look and recorders of both events. */
const standInFor = (tuned: Parameters<typeof standIn>[1] = {}) => {
  const raised: string[] = [];
  const ids: string[] = [];
  // What each look put on its wide event, for the default account.
  const wide: unknown[] = [];
  const Looked = Schema.Struct({
    first: Schema.Boolean,
    live: Schema.Int,
    moved: Schema.Boolean,
    uploads: Schema.Int,
  });
  // The look runs inside an invocation on an engine (the schedule's); here, inside this one.
  const look = defineFunction({
    description: "Runs one look at the default account.",
    error: Schema.Unknown,
    id: "test::look",
    input: Schema.Struct({}),
    output: Looked,
  });
  const recording = serve(
    implement(look, () =>
      Effect.gen(function* watched() {
        const log = yield* EvlogLogger;
        const set: typeof log.set = (fields) => {
          const looks = Predicate.hasProperty(fields, "youtube")
            ? fields.youtube
            : undefined;
          if (Predicate.hasProperty(looks, "looks")) {
            wide.push(looks.looks);
          }
          log.set(fields);
        };
        const worker = yield* Worker;
        const invoke: typeof worker.invoke = (request) => {
          if (request.functionId.startsWith("youtube::on-")) {
            engine.dispatches.push(request.dispatch);
          }
          return worker.invoke(request);
        };
        return yield* lookNow.pipe(
          Effect.provideService(EvlogLogger, { ...log, set }),
          Effect.provideService(Worker, { ...worker, invoke })
        );
      })
    ),
    implement(onUpload, (event) => {
      if (world.raiseFails > 0) {
        world.raiseFails -= 1;
        return Effect.die(new Error("the observer was away"));
      }
      return Effect.sync(() => {
        raised.push(`upload ${event.item.id}`);
        ids.push(event.event_id);
        return event;
      });
    }),
    implement(onLive, (event) => {
      if (world.liveFails > 0) {
        world.liveFails -= 1;
        return Effect.die(new Error("the observer was away"));
      }
      return Effect.sync(() => {
        raised.push(`live ${event.item.id}`);
        ids.push(event.event_id);
        return event;
      });
    })
  );
  const stand = standIn(
    (request) => {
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
            ...(world.second && world.second.partial !== "left out"
              ? ["b"]
              : []),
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
            .filter((id) => id !== "");
          return ok(
            page(
              asked
                .filter((id) => !world.missing.includes(id))
                .map((id) => detailsOf(id))
            )
          );
        }
      }
    },
    tuned,
    { serve: recording }
  );
  /** What the last look said on its wide event about the default account (key `default`). */
  const lastWide = () => {
    const last = wide.at(-1);
    assert.ok(Predicate.hasProperty(last, "default"));
    return Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Unknown)
    )(last.default);
  };
  return { ids, lastWide, look, raised, ...stand };
};

const youtube = standInFor();

await test("the first look raises nothing; later looks raise each upload and each channel going live once", async () => {
  const { look, raised, run } = youtube;
  const looks = success(
    await run(
      Effect.gen(function* looking() {
        world.uploads = ["v1"];
        const first = yield* call(look, {});
        // A new video, and a stream waiting to start.
        world.uploads = ["v3", "v2", "v1"];
        world.live = { v3: "upcoming" };
        const second = yield* call(look, {});
        // The stream starts.
        world.live = { v3: "live" };
        const third = yield* call(look, {});
        // Nothing changed.
        const fourth = yield* call(look, {});
        return [first, second, third, fourth];
      })
    )
  );
  assert.deepEqual(
    looks.map(({ first, live, uploads }) => [first, uploads, live]),
    [
      [true, 0, 0],
      [false, 1, 0],
      [false, 0, 1],
      [false, 0, 0],
    ]
  );
  assert.deepEqual(raised, ["upload v2", "live v3"]);
});

await test("a look spends only its share of the day's units, and leaves the rest for calls", async () => {
  // A look of one channel is 5 units: the channel check, a page of subscriptions, the channel,
  // its uploads, and the videos' details. With 10 units and half for looks, one look fits and the
  // second is refused before it sends anything; a call someone makes still answers.
  const { look, run, sent } = standInFor({
    daily_units: 10,
    look_share_percent: 50,
  });
  const { first, second, answered } = success(
    await run(
      Effect.gen(function* sharing() {
        world.uploads = ["v1"];
        world.live = {};
        const once = yield* Effect.result(call(look, {}));
        const sentBefore = sent.length;
        const twice = yield* Effect.flip(call(look, {}));
        const after = sent.length;
        const made = yield* Effect.result(call(watching.subscriptions, {}));
        return {
          answered: made,
          first: once,
          second: { refused: twice, sent: after - sentBefore },
        };
      })
    )
  );
  assert.equal(first._tag, "Success");
  // The test's look function passes its failure on in a CallFailed: read it by its words.
  assert.ok(Predicate.hasProperty(second.refused, "message"));
  assert.match(String(second.refused.message), /5 of 5 look_units/u);
  assert.equal(second.sent, 0);
  assert.equal(answered._tag, "Success");
});

/** A fresh world for one test. */
const reset = () => {
  world.uploads = ["v1"];
  world.live = {};
  world.missing = [];
  world.raiseFails = 0;
  world.liveFails = 0;
  world.hidden = [];
  world.second = undefined;
  world.third = undefined;
  world.streams = {};
  world.noState = [];
  world.subscriptionsPartial = false;
  world.videosPartial = false;
  engine.refuse = undefined;
  engine.refusing = [];
  engine.tries = {};
  engine.copy = newCopy();
  engine.stopAt = undefined;
  engine.answers = [];
  engine.during = undefined;
  engine.dispatches = [];
  world.records = "yes";
  world.fault = undefined;
  world.stall = undefined;
  world.stallRead = undefined;
  world.now = Date.parse("2026-12-12T09:00:00Z");
};

await test("a new video whose details YouTube leaves out is raised with what its playlist entry shows", async () => {
  reset();
  const { ids, lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* missing() {
        yield* call(look, {});
        // v7 comes with its details, v5 without.
        world.uploads = ["v7", "v5", "v1"];
        world.missing = ["v5"];
        yield* call(look, {});
        const raisedFromEntry = lastWide().missing_details;
        // Seen now: a later look does not raise it again.
        world.missing = [];
        yield* call(look, {});
        // A private video's stand-in entry names no channel: counted, not raised.
        world.uploads = ["v6", "v7", "v5", "v1"];
        world.missing = ["v6"];
        world.hidden = ["v6"];
        yield* call(look, {});
        return { hidden: lastWide().not_raised, raisedFromEntry };
      })
    )
  );
  assert.deepEqual(said, { hidden: 1, raisedFromEntry: 1 });
  assert.deepEqual(raised, ["upload v5", "upload v7"]);
  assert.deepEqual(ids, ["youtube:work:upload:v5", "youtube:work:upload:v7"]);
});

await test("a cursor that no longer reads stops the look, said so, until it is cleared; the first look after says first_look", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* unreadable() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: { seen: "not a list" },
        });
        world.uploads = ["v6", "v1"];
        const stopped = yield* Effect.flip(call(look, {}));
        const stoppedCode = lastWide().problem;
        // Still stopped on the next look: nothing raised, nothing recorded.
        world.uploads = ["v7", "v6", "v1"];
        world.now += 60_000;
        yield* Effect.flip(call(look, {}));
        // Cleared as the README says: the next look is a first look, and says so.
        yield* call(stateTake, { key: "cursor/work", scope: WATCH_SCOPE });
        world.now += 60_000;
        const first = yield* call(look, {});
        const firstCode = lastWide().problem;
        world.uploads = ["v8", "v7", "v6", "v1"];
        world.now += 60_000;
        const after = yield* call(look, {});
        return { after, first, firstCode, stopped, stoppedCode };
      })
    )
  );
  assert.ok(Predicate.hasProperty(said.stopped, "message"));
  assert.match(String(said.stopped.message), /state::delete/u);
  assert.equal(said.stoppedCode, "cursor_unreadable");
  assert.equal(said.first.first, true);
  assert.equal(said.firstCode, "first_look");
  assert.equal(said.after.first, false);
  assert.deepEqual(raised, ["upload v8"]);
});

await test("a due list that no longer reads, or is gone from beside its cursor, stops the look, naming its key, until both are cleared; the first look creates it again", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const due = call(stateGet, { key: "due/work", scope: WATCH_SCOPE });
  const said = success(
    await run(
      Effect.gen(function* unreadableDue() {
        yield* call(look, {});
        // The first look created the due list beside its cursor.
        const created = yield* due;
        yield* call(stateSet, {
          key: "due/work",
          scope: WATCH_SCOPE,
          value: { retry: "not a list" },
        });
        world.uploads = ["v6", "v1"];
        world.now += 60_000;
        const stopped = yield* Effect.flip(call(look, {}));
        const stoppedCode = lastWide().problem;
        // The due list alone cleared: gone from beside its cursor, which says it has one.
        yield* call(stateTake, { key: "due/work", scope: WATCH_SCOPE });
        world.now += 60_000;
        const gone = yield* Effect.flip(call(look, {}));
        const goneCode = lastWide().problem;
        // Both cleared: a first look, which creates the due list again; then the look goes on.
        yield* call(stateTake, { key: "cursor/work", scope: WATCH_SCOPE });
        world.now += 60_000;
        yield* call(look, {});
        const firstCode = lastWide().problem;
        const again = yield* due;
        world.uploads = ["v7", "v6", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        return {
          again,
          created,
          firstCode,
          gone,
          goneCode,
          stopped,
          stoppedCode,
        };
      })
    )
  );
  assert.ok(Schema.decodeUnknownSync(DueList)(said.created).retry.length === 0);
  assert.ok(Predicate.hasProperty(said.stopped, "message"));
  assert.match(String(said.stopped.message), /key due\/work/u);
  assert.equal(said.stoppedCode, "cursor_unreadable");
  assert.ok(Predicate.hasProperty(said.gone, "message"));
  assert.match(String(said.gone.message), /key due\/work/u);
  assert.equal(said.goneCode, "cursor_unreadable");
  assert.equal(said.firstCode, "first_look");
  assert.ok(said.again !== null);
  // Nothing raised while stopped, nothing of the starting point; then the new v7.
  assert.deepEqual(raised, ["upload v7"]);
});

await test("a look whose claim does not hold raises nothing, and once the records are written again every change arrives", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* unclaimed() {
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        // Lost to another write: nothing raised, nothing said wrong.
        world.records = "lost";
        world.now += 60_000;
        const lost = yield* call(look, {});
        // Refused by the state worker: nothing raised, and the look fails with its code.
        world.records = "fails";
        world.now += 60_000;
        const refused = yield* Effect.flip(call(look, {}));
        const code = lastWide().record_failed;
        world.records = "yes";
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return { code, lost, refused };
      })
    )
  );
  assert.equal(said.lost.moved, false);
  assert.ok(Predicate.hasProperty(said.refused, "message"));
  assert.match(String(said.refused.message), /Nothing is lost/u);
  assert.match(String(said.code), /refused the write/u);
  assert.deepEqual(raised, ["upload v9"]);
});

await test("a look whose record fails after its raises raises them again at most MOST_TRIES times in all, then gives them up and says so", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* unrecorded() {
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        world.records = "final-fails";
        const gaveUp: unknown[] = [];
        for (let n = 1; n <= MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
        }
        // The look that gives v9 up writes only its record, and that write is refused.
        world.records = "yes";
        world.fault = { lands: false, write: 1 };
        world.now += 60_000;
        yield* Effect.result(call(look, {}));
        gaveUp.push(lastWide().gave_up);
        world.fault = undefined;
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        return gaveUp;
      })
    )
  );
  // Each raise followed a recorded try: three raises, then given up.
  assert.deepEqual(
    raised,
    Array.from({ length: MOST_TRIES }, () => "upload v9")
  );
  // Said by the look whose write was refused, said again by the next, then never again.
  assert.deepEqual(said, [
    ["youtube:work:upload:v9"],
    ["youtube:work:upload:v9"],
    undefined,
  ]);
});

await test("a first look whose record keeps failing raises nothing, however often", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* firsts() {
        world.uploads = ["v2", "v1"];
        world.records = "fails";
        for (let n = 0; n <= MOST_TRIES + 1; n += 1) {
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
        }
        world.records = "yes";
        yield* call(look, {});
        world.uploads = ["v6", "v2", "v1"];
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload v6"]);
});

for (const code of ["function_not_found", "FORBIDDEN"]) {
  // oxlint-disable-next-line no-await-in-loop -- one test after another
  await test(`a raise the engine refused (${code}) stays due without bound: once the engine answers, it is raised`, async () => {
    reset();
    const { lastWide, look, raised, run } = standInFor();
    const said = success(
      await run(
        Effect.gen(function* refused() {
          yield* call(look, {});
          // The engine refuses v8's raise for more looks than the bound, then answers. Each
          // look's record gives the try it claimed back.
          world.uploads = ["v8", "v1"];
          const refusals = MOST_TRIES + 2;
          engine.refuse = { code, times: refusals };
          for (let n = 1; n <= refusals; n += 1) {
            world.now += 60_000;
            yield* call(look, {});
          }
          const stillFailing = lastWide().raise_failed;
          const due = Schema.decodeUnknownSync(DueList)(
            yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
          ).retry;
          world.now += 60_000;
          yield* call(look, {});
          const after = lastWide();
          world.now += 60_000;
          yield* call(look, {});
          return { after, due, stillFailing };
        })
      )
    );
    assert.deepEqual(raised, ["upload v8"]);
    assert.deepEqual(said.due, [{ id: "v8", kind: "upload", tries: 0 }]);
    assert.equal(said.stillFailing, 1);
    assert.equal(said.after.raise_failed, undefined);
    assert.equal(said.after.gave_up, undefined);
  });
}

await test("a raise that may have landed (TIMEOUT) counts toward the bound: tried MOST_TRIES times, then given up and said", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* timingOut() {
        yield* call(look, {});
        // New ones are raised oldest first: v2's raise lands and then times out once; v3 is
        // raised all the same, and the next look raises v2 again.
        world.uploads = ["v3", "v2", "v1"];
        engine.refuse = { code: "TIMEOUT", times: 1 };
        world.now += 60_000;
        yield* call(look, {});
        const once = lastWide().raise_failed;
        world.now += 60_000;
        yield* call(look, {});
        // v9's raise keeps timing out.
        world.uploads = ["v9", "v3", "v2", "v1"];
        engine.refuse = { code: "TIMEOUT", times: 99 };
        const gaveUp: unknown[] = [];
        for (let n = 0; n <= MOST_TRIES + 1; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        engine.refuse = undefined;
        const stored = {
          ...Schema.decodeUnknownSync(DueList)(
            yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
          ),
          ...Schema.decodeUnknownSync(
            Schema.Struct({ seen: Schema.Array(Schema.String) })
          )(yield* call(stateGet, { key: "cursor/work", scope: WATCH_SCOPE })),
        };
        // Given up for good: a newer change is raised, v9 never again.
        world.uploads = ["v10", ...world.uploads];
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return { gaveUp, once, stored };
      })
    )
  );
  assert.deepEqual(raised, [
    "upload v2",
    "upload v3",
    "upload v2",
    ...Array.from({ length: MOST_TRIES }, () => "upload v9"),
    "upload v10",
  ]);
  assert.equal(said.once, 1);
  assert.equal(engine.tries["youtube:work:upload:v9"], MOST_TRIES);
  // Given up on the look after the third try, said once with its event_id, then quiet.
  assert.deepEqual(said.gaveUp.slice(MOST_TRIES), [
    ["youtube:work:upload:v9"],
    undefined,
  ]);
  // Off the due list, and recorded as seen.
  assert.deepEqual(said.stored.retry, []);
  assert.ok(said.stored.seen.includes("v9"));
});

await test("a video that was waiting to go live and is now a plain video is raised as an upload", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* premiering() {
        yield* call(look, {});
        // A premiere is announced, then plays and ends between two looks.
        world.uploads = ["v4", "v1"];
        world.live = { v4: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        world.live = {};
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload v4"]);
});

await test("a waiting video with neither details nor a playlist entry left is counted, not raised", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* vanishing() {
        yield* call(look, {});
        world.uploads = ["v5", "v1"];
        world.live = { v5: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        // It drops off the channel's newest uploads, and YouTube gives no details for it.
        world.uploads = ["v1"];
        world.missing = ["v5"];
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().not_raised;
      })
    )
  );
  assert.equal(said, 1);
  assert.deepEqual(raised, []);
});

await test("a stream whose on-live fails is not recorded as live, and the next look raises it", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* going() {
        yield* call(look, {});
        world.uploads = ["v7", "v1"];
        world.live = { v7: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        // The stream starts; its on-live fails once.
        world.live = { v7: "live" };
        world.liveFails = 1;
        world.now += 60_000;
        yield* call(look, {});
        const failed = lastWide().raise_failed;
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return failed;
      })
    )
  );
  assert.equal(said, 1);
  assert.deepEqual(raised, ["live v7"]);
});

await test("trimming what was seen keeps what the channels show now, so an old video is not raised again", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* trimming() {
        // A full cursor whose oldest id is v1, still on the channel.
        const older = Array.from({ length: 4999 }, (_, n) => `old${n}`);
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            checked_at: "",
            live: [],
            seen: [...older, "v1"],
            upcoming: [],
          },
        });
        world.uploads = ["v2", "v1"];
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload v2"]);
});

await test("a waiting video with no details this time keeps waiting, and goes live as live", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* flickering() {
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        world.live = { v9: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        // YouTube leaves its details out for one look.
        world.missing = ["v9"];
        world.now += 60_000;
        yield* call(look, {});
        const quiet = lastWide();
        world.missing = [];
        world.live = { v9: "live" };
        world.now += 60_000;
        yield* call(look, {});
        return quiet;
      })
    )
  );
  assert.deepEqual(raised, ["live v9"]);
  assert.equal(said.missing_details, undefined);
});

await test("a channel the walk could not read is said on the wide event", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* skipping() {
        yield* call(look, {});
        world.second = { readable: false, uploads: ["w1"] };
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().skipped;
      })
    )
  );
  assert.equal(said, 1);
});

await test("a video raised from its playlist entry whose raise fails is tried again, not left waiting", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* retrying() {
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        world.missing = ["v9"];
        world.raiseFails = 1;
        world.now += 60_000;
        yield* call(look, {});
        const failed = lastWide().raise_failed;
        world.now += 60_000;
        yield* call(look, {});
        const retried = lastWide().missing_details;
        world.now += 60_000;
        yield* call(look, {});
        return { failed, retried };
      })
    )
  );
  assert.deepEqual(said, { failed: 1, retried: 1 });
  assert.deepEqual(raised, ["upload v9"]);
});

await test("a channel's first read is its starting point: one the first look skipped, or followed since, raises nothing old", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* starting() {
        // The first look cannot read the second channel.
        world.second = { readable: false, uploads: ["w2", "w1"] };
        yield* call(look, {});
        // Read now: what it shows is its starting point; what it puts out after is raised.
        world.second = { readable: true, uploads: ["w2", "w1"] };
        world.now += 60_000;
        yield* call(look, {});
        world.second = { readable: true, uploads: ["w3", "w2", "w1"] };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload w3"]);
});

await test("a channel followed after the first look raises nothing of what it had put out", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* following() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["x2", "x1"] };
        world.now += 60_000;
        yield* call(look, {});
        world.second = { readable: true, uploads: ["x3", "x2", "x1"] };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload x3"]);
});

await test("a channel read for the first time raises what it put out since the last look, and nothing older", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* entering() {
        yield* call(look, {});
        // It only now ranks among the channels walked, with an upload from after the last look.
        world.now += 60 * 60_000;
        world.second = {
          published: { y3: "2026-12-12T09:30:00Z" },
          readable: true,
          uploads: ["y3", "y2", "y1"],
        };
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload y3"]);
});

await test("a channel's starting point raises nothing, but a stream in it waiting to go live raises on-live when it starts", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* waitingAtStart() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["z2", "z1"] };
        world.live = { z2: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        world.live = { z2: "live" };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["live z2"]);
});

await test("a stand-in entry is counted at once, not kept waiting for a channel that was skipped", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* standingIn() {
        yield* call(look, {});
        world.second = { readable: false, uploads: ["w1"] };
        world.uploads = ["v6", "v1"];
        world.missing = ["v6"];
        world.hidden = ["v6"];
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().not_raised;
      })
    )
  );
  assert.equal(said, 1);
  assert.deepEqual(raised, []);
});

for (const partial of ["empty page", "left out"] as const) {
  // oxlint-disable-next-line no-await-in-loop -- one test after another
  await test(`a channel whose answer is partial (${partial}) is skipped and said: nothing of it is seen or ends`, async () => {
    reset();
    const { lastWide, look, raised, run } = standInFor();
    const said = success(
      await run(
        Effect.gen(function* partly() {
          yield* call(look, {});
          world.second = { readable: true, uploads: ["p2", "p1"] };
          world.live = { p2: "upcoming" };
          world.now += 60_000;
          yield* call(look, {});
          // p2 goes live; then p3 comes out while the channel's answer is partial.
          world.live = { p2: "live" };
          world.now += 60_000;
          yield* call(look, {});
          world.second = {
            partial,
            readable: true,
            uploads: ["p3", "p2", "p1"],
          };
          world.now += 60_000;
          yield* call(look, {});
          const { skipped } = lastWide();
          world.second = { readable: true, uploads: ["p3", "p2", "p1"] };
          world.now += 60_000;
          yield* call(look, {});
          return skipped;
        })
      )
    );
    assert.equal(said, 1);
    assert.deepEqual(raised, ["live p2", "upload p3"]);
  });
}

await test("a subscriptions answer with no items though it says there are some fails the look, and records nothing", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* emptyButNot() {
        yield* call(look, {});
        world.uploads = ["v4", "v1"];
        world.subscriptionsPartial = true;
        world.now += 60_000;
        const failed = yield* Effect.flip(call(look, {}));
        world.subscriptionsPartial = false;
        world.now += 60_000;
        yield* call(look, {});
        return { failed, wide: lastWide() };
      })
    )
  );
  assert.ok(Predicate.hasProperty(said.failed, "message"));
  assert.match(
    String(said.failed.message),
    /empty though it said it held some/u
  );
  assert.deepEqual(raised, ["upload v4"]);
});

await test("a waiting video with nothing left to raise it with waits for a skipped channel a bounded number of looks, then is counted", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* waitingLong() {
        yield* call(look, {});
        world.uploads = ["v5", "v1"];
        world.live = { v5: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        // v5 leaves the channel's newest and YouTube gives no details; another channel stays unread.
        world.uploads = ["v1"];
        world.missing = ["v5"];
        world.second = { readable: false, uploads: ["w1"] };
        const counted: unknown[] = [];
        for (let n = 0; n <= MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          counted.push(lastWide().not_raised);
        }
        return counted;
      })
    )
  );
  assert.equal(said.length, MOST_TRIES + 1);
  assert.ok(said.slice(0, -1).every((count) => count === undefined));
  assert.equal(said.at(-1), 1);
  assert.deepEqual(raised, []);
});

await test("a channel skipped look after look raises what it put out meanwhile once it is read", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* skippedTwice() {
        // The first look cannot read the second channel; it puts out c2; the next look cannot
        // either; then it is read.
        world.second = { readable: false, uploads: ["c1"] };
        yield* call(look, {});
        world.second = {
          published: { c2: "2026-12-12T09:00:30Z" },
          readable: false,
          uploads: ["c2", "c1"],
        };
        world.now += 60_000;
        yield* call(look, {});
        world.second = { ...world.second, readable: true };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload c2"]);
});

await test("a details answer with no items though it says it holds some fails the look, and records nothing", async () => {
  reset();
  const { look, raised, run } = standInFor();
  const failed = success(
    await run(
      Effect.gen(function* detailsPartial() {
        yield* call(look, {});
        world.uploads = ["v4", "v1"];
        world.videosPartial = true;
        world.now += 60_000;
        const refused = yield* Effect.flip(call(look, {}));
        world.videosPartial = false;
        world.now += 60_000;
        yield* call(look, {});
        return refused;
      })
    )
  );
  assert.ok(Predicate.hasProperty(failed, "message"));
  assert.match(String(failed.message), /empty though it said it held some/u);
  assert.deepEqual(raised, ["upload v4"]);
});

await test("a channel that never reads holds back no other channel's starting point", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* stuckChannel() {
        // The second channel never reads; a third is followed later, with uploads from before.
        world.second = { readable: false, uploads: ["b1"] };
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        world.third = { readable: true, uploads: ["k2", "k1"] };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, []);
});

await test("a stream on a channel read for the first time that started since goes live, and one that started and ended since is an upload", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* startedSince() {
        // The first look cannot read the second channel, which has two streams scheduled.
        world.second = { readable: false, uploads: ["s2", "s1"] };
        yield* call(look, {});
        // Both start after the first look; s2 also ends. Then the channel is read.
        world.live = { s1: "live" };
        world.streams = {
          s1: { started: "2026-12-12T09:00:20Z" },
          s2: {
            ended: "2026-12-12T09:00:40Z",
            started: "2026-12-12T09:00:10Z",
          },
        };
        world.second = { readable: true, uploads: ["s2", "s1"] };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual([...raised].toSorted(), ["live s1", "upload s2"]);
});

await test("a waiting stream whose details do not say whether it is live keeps waiting, and goes live as live", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* stateless() {
        yield* call(look, {});
        world.uploads = ["v7", "v1"];
        world.live = { v7: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        world.noState = ["v7"];
        world.now += 60_000;
        yield* call(look, {});
        world.noState = [];
        world.live = { v7: "live" };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["live v7"]);
});

await test("a raise to try again whose entry is gone waits for a skipped channel, then is counted", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* retryWaits() {
        yield* call(look, {});
        world.uploads = ["v3", "v1"];
        engine.refuse = { code: "FORBIDDEN", times: 1 };
        world.now += 60_000;
        yield* call(look, {});
        // v3 is gone from the channel and has no details; another channel stays unread.
        world.uploads = ["v1"];
        world.missing = ["v3"];
        world.second = { readable: false, uploads: ["w1"] };
        const counted: unknown[] = [];
        for (let n = 0; n <= MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          counted.push(lastWide().not_raised);
        }
        return counted;
      })
    )
  );
  assert.equal(said.length, MOST_TRIES + 1);
  assert.ok(said.slice(0, -1).every((count) => count === undefined));
  assert.equal(said.at(-1), 1);
  assert.deepEqual(raised, []);
});

await test("an event of a channel skipped meanwhile is raised no more than the bound while records fail", async () => {
  reset();
  const { look, run } = standInFor();
  success(
    await run(
      Effect.gen(function* keptAcrossSkip() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["q1"] };
        world.now += 60_000;
        yield* call(look, {});
        // q2 comes out on the second channel; writes after a look's first claim fail from now on.
        world.second = {
          published: { q2: "2026-12-12T09:01:30Z" },
          readable: true,
          uploads: ["q2", "q1"],
        };
        world.records = "final-fails";
        for (const readable of [true, true, false, true, true, true]) {
          world.second = { ...world.second, readable };
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
        }
        world.records = "yes";
      })
    )
  );
  assert.equal(engine.tries["youtube:work:upload:q2"], MOST_TRIES);
});

await test("events are raised through the engine, so its refusals come back", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* remote() {
        yield* call(look, {});
        world.uploads = ["v2", "v1"];
        world.live = {};
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload v2"]);
  assert.deepEqual(engine.dispatches, ["remote"]);
});

await test("a channel read for the first time whose videos YouTube gives no details for is said as not_raised", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* unclearStart() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["u2", "u1"] };
        world.live = { u2: "upcoming" };
        world.missing = ["u2"];
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().not_raised;
      })
    )
  );
  assert.equal(said, 1);
  assert.deepEqual(raised, []);
});

await test("a channel whose first read answers no uploads keeps no starting point: its old videos are not raised later, and what came after it was first tried is", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* passingNone() {
        // The first look cannot read the second channel; the next one is told it has no uploads.
        world.second = { readable: false, uploads: [] };
        yield* call(look, {});
        world.second = { partial: "no uploads", readable: true, uploads: [] };
        world.now += 60_000;
        yield* call(look, {});
        // Read: o1 from before the first look, o2 from between the first two.
        world.second = {
          published: { o2: "2026-12-12T09:00:30Z" },
          readable: true,
          uploads: ["o2", "o1"],
        };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload o2"]);
});

await test("after a cursor written before channels were kept, a channel it never saw takes a starting point", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* upgraded() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            checked_at: "2026-12-12T08:00:00Z",
            live: [],
            seen: ["v1"],
            upcoming: [],
          },
        });
        world.uploads = ["v2", "v1"];
        world.second = { readable: true, uploads: ["b2", "b1"] };
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload v2"]);
});

/** v9 times out MOST_TRIES times; the look that gives it up has its `write` land and lose its answer. */
const giveUpLost = async (write: number, stops = false) => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* lostAnswer() {
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        engine.refuse = { code: "TIMEOUT", times: MOST_TRIES };
        for (let n = 1; n <= MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
        }
        engine.refuse = undefined;
        world.fault = { lands: true, stops, write };
        world.now += 60_000;
        yield* Effect.result(call(look, {}));
        const giveUp = lastWide().gave_up;
        world.fault = undefined;
        const later: unknown[] = [];
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          later.push(lastWide().gave_up);
        }
        return { giveUp, later };
      })
    )
  );
  return { ...said, raised: [...raised] };
};

/** What a look stopped at one of its writes left, two looks later. */
interface Outcome {
  readonly due: number;
  readonly n1: number;
  readonly n2: number;
  readonly seen: boolean;
}

/** Both raised `n1` and `n2` times, seen, and off the due list. */
const done = (n1: number, n2: number): Outcome => ({
  due: 0,
  n1,
  n2,
  seen: true,
});

await test("a look stopped at any of its writes, refused or landed with its answer lost, loses nothing and raises nothing unclaimed", async () => {
  reset();
  const { look, raised, run } = standInFor();
  const outcomes = success(
    await run(
      Effect.gen(function* stoppedAt() {
        const found: Record<string, Outcome> = {};
        // Two new uploads: claim n1, claim n2, the cursor, the due list. A look that is not
        // stopped writes them in that order.
        yield* call(look, {});
        world.uploads = ["n2", "n1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const order = [...world.written];
        for (const write of [1, 2, 3, 4]) {
          for (const lands of [false, true]) {
            yield* call(stateTake, { key: "cursor/work", scope: WATCH_SCOPE });
            yield* call(stateTake, { key: "due/work", scope: WATCH_SCOPE });
            engine.copy = newCopy();
            world.uploads = ["v1"];
            world.now += 60_000;
            yield* call(look, {});
            const from = raised.length;
            world.uploads = ["n2", "n1", "v1"];
            world.fault = { lands, write };
            world.now += 60_000;
            yield* Effect.result(call(look, {}));
            world.fault = undefined;
            for (let n = 0; n < 2; n += 1) {
              world.now += 60_000;
              yield* call(look, {});
            }
            const due = Schema.decodeUnknownSync(DueList)(
              yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
            ).retry;
            const { seen } = Schema.decodeUnknownSync(
              Schema.Struct({ seen: Schema.Array(Schema.String) })
            )(
              yield* call(stateGet, { key: "cursor/work", scope: WATCH_SCOPE })
            );
            const times = (id: string) =>
              raised.slice(from).filter((one) => one === `upload ${id}`).length;
            found[`${write} ${lands ? "lost" : "refused"}`] = {
              due: due.length,
              n1: times("n1"),
              n2: times("n2"),
              seen: seen.includes("n1") && seen.includes("n2"),
            };
          }
        }
        return { found, order };
      })
    )
  );
  assert.deepEqual(outcomes.order, [
    "due/work",
    "due/work",
    "cursor/work",
    "due/work",
  ]);
  // Raised once more only where a raise may have landed before the look stopped; in the end
  // both are seen and off the due list. requireClaim fails any raise made without its claim.
  assert.deepEqual(outcomes.found, {
    "1 lost": done(1, 1),
    "1 refused": done(1, 1),
    "2 lost": done(2, 1),
    "2 refused": done(2, 1),
    "3 lost": done(2, 2),
    "3 refused": done(2, 2),
    "4 lost": done(1, 1),
    "4 refused": done(2, 2),
  });
});

await test("the look that gives an event up says so even when its cursor's answer is lost: still due, the next look says it again, and it is never raised again", async () => {
  // The look that gives v9 up writes the cursor (v9 seen), then the due list; the first lands,
  // its answer is lost, and the look stops there.
  const said = await giveUpLost(1);
  assert.deepEqual(said.giveUp, ["youtube:work:upload:v9"]);
  assert.deepEqual(said.later, [["youtube:work:upload:v9"], undefined]);
  assert.deepEqual(
    said.raised,
    Array.from({ length: MOST_TRIES }, () => "upload v9")
  );
});

await test("the look that gives an event up says so even when it is stopped right after its due list's write lands", async () => {
  const said = await giveUpLost(2, true);
  assert.deepEqual(said.giveUp, ["youtube:work:upload:v9"]);
  assert.deepEqual(said.later, [undefined, undefined]);
  assert.deepEqual(
    said.raised,
    Array.from({ length: MOST_TRIES }, () => "upload v9")
  );
});

await test("a first look after the cursor alone was cleared raises what is still due, nothing new, and drops none of it unsaid", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* dueKept() {
        yield* call(look, {});
        world.uploads = ["v8", "v1"];
        engine.refuse = { code: "FORBIDDEN", times: 1 };
        world.now += 60_000;
        yield* call(look, {});
        yield* call(stateTake, { key: "cursor/work", scope: WATCH_SCOPE });
        world.uploads = ["v9", "v8", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const firstCode = lastWide().problem;
        const due = Schema.decodeUnknownSync(DueList)(
          yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
        ).retry;
        return { due, firstCode };
      })
    )
  );
  assert.equal(said.firstCode, "first_look");
  assert.deepEqual(said.due, []);
  // v8 was due and is raised; v9 is part of the new starting point.
  assert.deepEqual(raised, ["upload v8"]);
});

await test("below 100 percent the share kept for new events leaves what is due at least one raise a look", async () => {
  reset();
  const { look, raised, run } = standInFor({
    raises_for_new_percent: 80,
    raises_per_look: 2,
  });
  const tried = success(
    await run(
      Effect.gen(function* shared() {
        yield* call(look, {});
        engine.refusing = ["youtube:work:upload:d1"];
        world.uploads = ["d1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        // New uploads, two a look: what is due still has one raise of the two.
        const counts: number[] = [];
        for (const n of [1, 2]) {
          world.uploads = [`n${n}b`, `n${n}a`, ...world.uploads];
          world.now += 60_000;
          yield* call(look, {});
          counts.push(engine.tries["youtube:work:upload:d1"] ?? 0);
        }
        return counts;
      })
    )
  );
  assert.deepEqual(tried, [2, 3]);
  // One new upload a look, oldest first: n1b, held back on the first, goes before n2a.
  assert.deepEqual(raised, ["upload n1a", "upload n1b"]);
});

await test("the look that gives an event up says so even when its due list's answer is lost: off the list, it is said once and never raised again", async () => {
  const said = await giveUpLost(2);
  assert.deepEqual(said.giveUp, ["youtube:work:upload:v9"]);
  assert.deepEqual(said.later, [undefined, undefined]);
  assert.deepEqual(
    said.raised,
    Array.from({ length: MOST_TRIES }, () => "upload v9")
  );
});

await test("a channel known only by a seen video stays known after the first look that keeps records", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* knownLater() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            checked_at: "2026-12-12T08:00:00Z",
            live: [],
            seen: ["v1", "b1"],
            upcoming: [],
          },
        });
        // The first look does not walk the second channel; it puts out b2 before that look.
        world.uploads = ["v1"];
        yield* call(look, {});
        world.second = {
          published: { b2: "2026-12-12T08:30:00Z" },
          readable: true,
          uploads: ["b2", "b1"],
        };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload b2"]);
});

await test("a waiting video behind a skipped channel that comes back live raises on-live", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* backLive() {
        yield* call(look, {});
        world.uploads = ["v5", "v1"];
        world.live = { v5: "upcoming" };
        world.now += 60_000;
        yield* call(look, {});
        // It leaves the channel's newest and has no details; another channel is not read.
        world.uploads = ["v1"];
        world.missing = ["v5"];
        world.second = { readable: false, uploads: ["w1"] };
        world.now += 60_000;
        yield* call(look, {});
        // Its details come back: it is live.
        world.missing = [];
        world.live = { v5: "live" };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["live v5"]);
});

await test("a stream in a starting point that is live with no start time is said as not_raised", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* noStart() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["n2", "n1"] };
        world.live = { n2: "live" };
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().not_raised;
      })
    )
  );
  assert.equal(said, 1);
  assert.deepEqual(raised, []);
});

await test("a channel's own record keeps its videos seen when the account's seen list no longer has them", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* ownRecord() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            channels: {
              UUb: { at: "2026-12-11T09:00:00Z", seen: ["b2", "b1"] },
            },
            checked_at: "2026-12-12T08:00:00Z",
            live: [],
            seen: ["v1"],
            upcoming: [],
          },
        });
        world.uploads = ["v1"];
        world.second = { readable: true, uploads: ["b2", "b1"] };
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, []);
});

await test("a channel a later look could not read starts from the look before that one", async () => {
  reset();
  const { look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* laterSkip() {
        yield* call(look, {});
        // Followed after the first look; it puts out d2, then the next look cannot read it.
        world.second = {
          published: { d2: "2026-12-12T09:00:30Z" },
          readable: false,
          uploads: ["d2", "d1"],
        };
        world.now += 60_000;
        yield* call(look, {});
        world.second = { ...world.second, readable: true };
        world.now += 60_000;
        yield* call(look, {});
      })
    )
  );
  assert.deepEqual(raised, ["upload d2"]);
});

await test("a full due list holds the look: nothing new is recorded, the cursor stays, due_full is said, and once the engine answers every change arrives once", async () => {
  reset();
  const most = 3;
  const { lastWide, look, raised, run } = standInFor({ most_due: most });
  const said = success(
    await run(
      Effect.gen(function* full() {
        // Both records: the cursor stays, and so does the due list, refused raises' tries given back
        // (its sequence moves with every write).
        const cursor = Effect.all([
          call(stateGet, { key: "cursor/work", scope: WATCH_SCOPE }),
          call(stateGet, { key: "due/work", scope: WATCH_SCOPE }).pipe(
            Effect.map(
              (stored) => Schema.decodeUnknownSync(DueList)(stored).retry
            )
          ),
        ]);
        yield* call(look, {});
        // The engine refuses every raise; a new video each look fills the list.
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        for (let n = 1; n <= most; n += 1) {
          world.uploads = [`n${n}`, ...world.uploads];
          world.now += 60_000;
          yield* call(look, {});
        }
        const filled = yield* cursor;
        // Full: more come out, the look holds.
        const dueFull: unknown[] = [];
        for (const extra of ["n4", "n5"]) {
          world.uploads = [extra, ...world.uploads];
          world.now += 60_000;
          yield* call(look, {});
          dueFull.push(lastWide().due_full);
        }
        const held = yield* cursor;
        // The engine answers: the list drains, said on that look too, then the look carries on.
        engine.refuse = undefined;
        world.now += 60_000;
        yield* call(look, {});
        const draining = lastWide().due_full;
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
        }
        return { draining, dueFull, filled, held };
      })
    )
  );
  assert.deepEqual(said.held, said.filled);
  assert.deepEqual(said.dueFull, [most, most]);
  assert.equal(said.draining, most);
  assert.deepEqual([...raised].toSorted(), [
    "upload n1",
    "upload n2",
    "upload n3",
    "upload n4",
    "upload n5",
  ]);
});

await test("a look with more new than the due list has room for keeps the rest unseen, and raises it once the list drains", async () => {
  reset();
  const most = 3;
  const { lastWide, look, raised, run } = standInFor({ most_due: most });
  const said = success(
    await run(
      Effect.gen(function* overflow() {
        yield* call(look, {});
        // Five new at once, every raise refused: three fit the list, two wait unseen.
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        world.uploads = ["m5", "m4", "m3", "m2", "m1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const dueFull = lastWide().due_full;
        const stored = yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
        engine.refuse = undefined;
        for (let n = 0; n < 3; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
        }
        return { dueFull, stored };
      })
    )
  );
  assert.equal(said.dueFull, most);
  assert.ok(Predicate.hasProperty(said.stored, "retry"));
  assert.ok(Array.isArray(said.stored.retry));
  assert.equal(said.stored.retry.length, most);
  assert.deepEqual([...raised].toSorted(), [
    "upload m1",
    "upload m2",
    "upload m3",
    "upload m4",
    "upload m5",
  ]);
});

await test("a known channel whose whole read is new is said as beyond_newest: older ones may have gone unread", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* overflowing() {
        yield* call(look, {});
        world.second = { readable: true, uploads: ["b1"] };
        world.now += 60_000;
        yield* call(look, {});
        // Ten new since the last read: b1 is past what a look reads.
        world.second = {
          published: Object.fromEntries(
            Array.from({ length: 10 }, (_, n) => [
              `c${n}`,
              "2026-12-12T09:01:30Z",
            ])
          ),
          readable: true,
          uploads: Array.from({ length: 10 }, (_, n) => `c${n}`),
        };
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().beyond_newest;
      })
    )
  );
  assert.equal(said, 1);
});

await test("what a full list holds back is newer than what took a place: if a busy channel pushes it out of the read, beyond_newest says so", async () => {
  reset();
  const most = 3;
  const { lastWide, look, run } = standInFor({ most_due: most });
  const said = success(
    await run(
      Effect.gen(function* busy() {
        yield* call(look, {});
        // Five new, every raise refused: the oldest three take the list, m4 and m5 wait unseen.
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        world.uploads = ["m5", "m4", "m3", "m2", "m1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const stored = yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
        // Ten more come out: the read is all new, m4 and m5 are past it.
        world.uploads = [
          ...Array.from({ length: 10 }, (_, n) => `x${10 - n}`),
          ...world.uploads,
        ].slice(0, 10);
        world.now += 60_000;
        yield* call(look, {});
        return { beyond: lastWide().beyond_newest, stored };
      })
    )
  );
  const { retry } = Schema.decodeUnknownSync(
    Schema.Struct({ retry: Schema.Array(Schema.Struct({ id: Schema.String })) })
  )(said.stored);
  assert.deepEqual(
    retry.map(({ id }) => id),
    ["m1", "m2", "m3"]
  );
  assert.equal(said.beyond, 1);
});

/** The ids on a stored due list. */
const dueIn = (cursor: typeof DueList.Type) => cursor.retry.map(({ id }) => id);

await test("an older stream takes the due list's last place before a newer upload", async () => {
  reset();
  const { look, run } = standInFor({ most_due: 1 });
  const stored = success(
    await run(
      Effect.gen(function* olderLive() {
        yield* call(look, {});
        // l1 went live, then u2 came out above it; every raise is refused, one place is free.
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        world.uploads = ["u2", "l1", "v1"];
        world.live = { l1: "live" };
        world.now += 60_000;
        yield* call(look, {});
        return yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
      })
    )
  );
  assert.deepEqual(dueIn(Schema.decodeUnknownSync(DueList)(stored)), ["l1"]);
});

await test("a channel read for the first time whose whole read is after its cutoff is said as beyond_newest", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* busyNewcomer() {
        yield* call(look, {});
        world.second = {
          published: Object.fromEntries(
            Array.from({ length: 10 }, (_, n) => [
              `f${n}`,
              "2026-12-12T09:00:30Z",
            ])
          ),
          readable: true,
          uploads: Array.from({ length: 10 }, (_, n) => `f${n}`),
        };
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().beyond_newest;
      })
    )
  );
  assert.equal(said, 1);
});

await test("a due list longer than a lowered most_due keeps every event due, and raises each once the engine answers", async () => {
  reset();
  const { look, raised, run } = standInFor({ most_due: 1 });
  const said = success(
    await run(
      Effect.gen(function* lowered() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            channels: {
              UUa: {
                at: "2026-12-12T08:00:00Z",
                seen: ["r3", "r2", "r1", "v1"],
              },
            },
            checked_at: "2026-12-12T08:00:00Z",
            live: [],
            seen: ["r3", "r2", "r1", "v1"],
            upcoming: [],
          },
        });
        yield* call(stateSet, {
          key: "due/work",
          scope: WATCH_SCOPE,
          value: {
            retry: [
              { id: "r1", kind: "upload" },
              { id: "r2", kind: "upload" },
              { id: "r3", kind: "upload" },
            ],
          },
        });
        world.uploads = ["r3", "r2", "r1", "v1"];
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        yield* call(look, {});
        const held = yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
        engine.refuse = undefined;
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return held;
      })
    )
  );
  assert.deepEqual(dueIn(Schema.decodeUnknownSync(DueList)(said)), [
    "r1",
    "r2",
    "r3",
  ]);
  assert.deepEqual([...raised].toSorted(), [
    "upload r1",
    "upload r2",
    "upload r3",
  ]);
});

await test("a channel read for the first time with an old back catalogue is no beyond_newest", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* oldCatalogue() {
        yield* call(look, {});
        // Followed after the first look: ten uploads, all from before it.
        world.second = {
          readable: true,
          uploads: Array.from({ length: 10 }, (_, n) => `o${n}`),
        };
        world.now += 60_000;
        yield* call(look, {});
        return lastWide().beyond_newest;
      })
    )
  );
  assert.equal(said, undefined);
});

await test("a due event that lands while the cursor will not record is raised MOST_TRIES times, then given up", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* dueUnrecorded() {
        yield* call(look, {});
        // v9 is refused once, so it is due; then its raises land but no record after them holds.
        world.uploads = ["v9", "v1"];
        engine.refuse = { code: "FORBIDDEN", times: 1 };
        world.now += 60_000;
        yield* call(look, {});
        world.records = "final-fails";
        const gaveUp: unknown[] = [];
        for (let n = 0; n <= MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
          gaveUp.push(lastWide().gave_up);
        }
        world.records = "yes";
        return gaveUp;
      })
    )
  );
  // One refused raise, then MOST_TRIES that landed, then given up.
  assert.equal(engine.tries["youtube:work:upload:v9"], 1 + MOST_TRIES);
  assert.deepEqual(said.at(-1), ["youtube:work:upload:v9"]);
});

for (const [name, order] of [
  ["a restart midway", ["a", "a", "b", "b", "b"]],
  ["two copies taking turns", ["a", "b", "a", "b", "a"]],
] as const) {
  // oxlint-disable-next-line no-await-in-loop -- one test after another
  await test(`the bound on tries holds across ${name}: raised MOST_TRIES times, given up once`, async () => {
    reset();
    const { lastWide, look, run } = standInFor();
    const copies = { a: newCopy(), b: newCopy() };
    const said = success(
      await run(
        Effect.gen(function* across() {
          engine.copy = copies.a;
          yield* call(look, {});
          world.uploads = ["v9", "v1"];
          engine.refuse = { code: "TIMEOUT", times: 99 };
          const gaveUp: unknown[] = [];
          for (const which of order) {
            engine.copy = copies[which];
            world.now += 60_000;
            yield* call(look, {});
            gaveUp.push(lastWide().gave_up);
          }
          engine.refuse = undefined;
          return gaveUp;
        })
      )
    );
    assert.equal(engine.tries["youtube:work:upload:v9"], MOST_TRIES);
    assert.deepEqual(
      said.filter((ids) => ids !== undefined),
      [["youtube:work:upload:v9"]]
    );
  });
}

await test("a look stopped part way, as by its call's timeout, keeps its place: only what it claimed is counted, and the next look raises every change", async () => {
  reset();
  const { look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* stopped() {
        yield* call(look, {});
        world.uploads = ["n3", "n2", "n1", "v1"];
        // The look raises n1, then is stopped while raising n2.
        engine.stopAt = "youtube:work:upload:n2";
        world.now += 60_000;
        const ended = yield* Effect.result(call(look, {}));
        const left = {
          ...Schema.decodeUnknownSync(DueList)(
            yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
          ),
          ...Schema.decodeUnknownSync(
            Schema.Struct({ seen: Schema.Array(Schema.String) })
          )(yield* call(stateGet, { key: "cursor/work", scope: WATCH_SCOPE })),
        };
        engine.stopAt = undefined;
        world.now += 60_000;
        yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return { ended: ended._tag, left };
      })
    )
  );
  assert.equal(said.ended, "Failure");
  // Its place: nothing of n1–n3 recorded as seen; n1 and n2 due with the try each claimed, n3
  // never claimed.
  assert.ok(said.left.seen.every((id) => !id.startsWith("n")));
  assert.deepEqual(
    said.left.retry.map(({ id, tries }) => [id, tries]),
    [
      ["n1", 1],
      ["n2", 1],
    ]
  );
  assert.ok(Object.values(engine.tries).every((n) => n <= MOST_TRIES));
  // Every change arrives; n1, raised before the stop, may come twice under one event_id.
  assert.deepEqual([...new Set(raised)].toSorted(), [
    "upload n1",
    "upload n2",
    "upload n3",
  ]);
});

await test("the due list's room is taken oldest first by when each video came out, across every channel, whatever the walk's order", async () => {
  reset();
  const { look, run } = standInFor({ most_due: 2 });
  const stored = success(
    await run(
      Effect.gen(function* twoChannels() {
        world.second = { readable: true, uploads: ["b0"] };
        yield* call(look, {});
        // Both channels put out new videos; every raise is refused, two places are free.
        engine.refuse = { code: "FORBIDDEN", times: 1000 };
        world.uploads = ["a3", "a2", "a1", "v1"];
        world.second = {
          published: {
            b1: "2026-12-12T09:00:20Z",
            b2: "2026-12-12T09:00:40Z",
          },
          readable: true,
          uploads: ["b2", "b1", "b0"],
        };
        world.now += 60_000;
        yield* call(look, {});
        return yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
      })
    )
  );
  // a1 and a2 came out first, so they take the places; a3 and channel b's newer b1 and b2 wait
  // unseen, each channel's newest.
  assert.deepEqual(dueIn(Schema.decodeUnknownSync(DueList)(stored)), [
    "a1",
    "a2",
  ]);
});

for (const ending of ["refused", "stopped"] as const) {
  // oxlint-disable-next-line no-await-in-loop -- one test after another
  await test(`a look that gives an event up while raising another, and whose record is ${ending}, leaves it due: it is given up again and said, never raised a fourth time`, async () => {
    reset();
    const { lastWide, look, raised, run } = standInFor();
    const said = success(
      await run(
        Effect.gen(function* givenUpAndRaising() {
          yield* call(look, {});
          // v9 always times out: three looks use its tries up.
          world.uploads = ["v9", "v1"];
          engine.refuse = { code: "TIMEOUT", times: MOST_TRIES };
          for (let n = 1; n <= MOST_TRIES; n += 1) {
            world.now += 60_000;
            yield* call(look, {});
          }
          engine.refuse = undefined;
          // The next look gives v9 up while it raises the new v10, and ends before its record.
          world.uploads = ["v10", "v9", "v1"];
          if (ending === "refused") {
            world.records = "final-fails";
          } else {
            engine.stopAt = "youtube:work:upload:v10";
          }
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
          world.records = "yes";
          engine.stopAt = undefined;
          const gaveUp: unknown[] = [];
          for (let n = 0; n < 2; n += 1) {
            world.now += 60_000;
            yield* call(look, {});
            gaveUp.push(lastWide().gave_up);
          }
          return gaveUp;
        })
      )
    );
    assert.equal(engine.tries["youtube:work:upload:v9"], MOST_TRIES);
    assert.deepEqual(said, [["youtube:work:upload:v9"], undefined]);
    assert.ok(raised.includes("upload v10"));
  });
}

await test("an event that leaves the due list while its channel is not read is recorded as seen: given up, it never comes back", async () => {
  reset();
  const { lastWide, look, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* awayChannel() {
        world.second = { readable: true, uploads: ["b1"] };
        yield* call(look, {});
        // b2 comes out; the look raising it is stopped, so it is due with one try.
        world.second = {
          published: { b2: "2026-12-12T09:00:30Z" },
          readable: true,
          uploads: ["b2", "b1"],
        };
        engine.stopAt = "youtube:work:upload:b2";
        world.now += 60_000;
        yield* Effect.result(call(look, {}));
        engine.stopAt = undefined;
        // Its channel is not read while its raises time out, until it is given up.
        world.second = { ...world.second, readable: false };
        engine.refuse = { code: "TIMEOUT", times: 99 };
        const gaveUp: unknown[] = [];
        for (let n = 0; n < MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        engine.refuse = undefined;
        world.second = { ...world.second, readable: true };
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        return gaveUp;
      })
    )
  );
  assert.equal(engine.tries["youtube:work:upload:b2"], MOST_TRIES);
  assert.deepEqual(
    said.filter((ids) => ids !== undefined),
    [["youtube:work:upload:b2"]]
  );
});

await test("an event a held look raises is recorded as seen: it is never raised again as new", async () => {
  reset();
  const { look, raised, run } = standInFor({ most_due: 1 });
  success(
    await run(
      Effect.gen(function* heldLanding() {
        yield* call(look, {});
        // v2 comes out; the look raising it is stopped, so the due list (room 1) is full.
        world.uploads = ["v2", "v1"];
        engine.stopAt = "youtube:work:upload:v2";
        world.now += 60_000;
        yield* Effect.result(call(look, {}));
        engine.stopAt = undefined;
        // Held: it raises v2, which lands.
        for (let n = 0; n < 3; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
        }
      })
    )
  );
  assert.deepEqual(raised, ["upload v2"]);
});

await test("a look that claims beside a dropped event still due keeps the due list within most_due", async () => {
  reset();
  const { look, run } = standInFor({ most_due: 2 });
  const stored = success(
    await run(
      Effect.gen(function* fullWithDropped() {
        yield* call(stateSet, {
          key: "cursor/work",
          scope: WATCH_SCOPE,
          value: {
            channels: {
              UUa: { at: "2026-12-12T08:00:00Z", seen: ["v9", "v1"] },
            },
            checked_at: "2026-12-12T08:00:00Z",
            live: [],
            seen: ["v9", "v1"],
            upcoming: [],
          },
        });
        yield* call(stateSet, {
          key: "due/work",
          scope: WATCH_SCOPE,
          value: { retry: [{ id: "v9", kind: "upload", tries: MOST_TRIES }] },
        });
        // v9 is given up while n1–n3 come out; the look is stopped at its first raise.
        world.uploads = ["n3", "n2", "n1", "v9", "v1"];
        engine.stopAt = "youtube:work:upload:n1";
        yield* Effect.result(call(look, {}));
        return yield* call(stateGet, {
          key: "due/work",
          scope: WATCH_SCOPE,
        });
      })
    )
  );
  assert.ok(Schema.decodeUnknownSync(DueList)(stored).retry.length <= 2);
});

await test("a look that keeps new events back for want of room says due_full, even when every raise lands", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor({ most_due: 3 });
  const said = success(
    await run(
      Effect.gen(function* roomOnly() {
        yield* call(look, {});
        world.uploads = ["m5", "m4", "m3", "m2", "m1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const full = lastWide().due_full;
        world.now += 60_000;
        yield* call(look, {});
        return full;
      })
    )
  );
  assert.equal(said, 3);
  assert.deepEqual([...raised].toSorted(), [
    "upload m1",
    "upload m2",
    "upload m3",
    "upload m4",
    "upload m5",
  ]);
});

await test("looks stopped at their first raise, look after look, count only that raise: the others are raised later, never given up unraised", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* stoppedLooks() {
        yield* call(look, {});
        world.uploads = ["n3", "n2", "n1", "v1"];
        engine.stopAt = "youtube:work:upload:n1";
        for (let n = 0; n < MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
        }
        engine.stopAt = undefined;
        const gaveUp: unknown[] = [];
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        return gaveUp;
      })
    )
  );
  // n1 was tried by each stopped look; n2 and n3 were never claimed, and arrive. No event is
  // raised more than the bound, and every event given up was raised first.
  assert.ok(Object.values(engine.tries).every((n) => n <= MOST_TRIES));
  assert.ok((engine.tries["youtube:work:upload:n1"] ?? 0) > 0);
  assert.deepEqual(
    said.filter((ids) => ids !== undefined),
    [["youtube:work:upload:n1"]]
  );
  assert.deepEqual([...raised].toSorted(), ["upload n2", "upload n3"]);
});

await test("a claim whose answer is lost costs one try of one event: the others are raised", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const said = success(
    await run(
      Effect.gen(function* lostClaims() {
        yield* call(look, {});
        world.uploads = ["n3", "n2", "n1", "v1"];
        // Each look's first claim lands and its answer is lost, so it raises nothing.
        world.records = "first-landed-lost";
        for (let n = 0; n < MOST_TRIES; n += 1) {
          world.now += 60_000;
          yield* Effect.result(call(look, {}));
        }
        world.records = "yes";
        const gaveUp: unknown[] = [];
        for (let n = 0; n < 2; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
          gaveUp.push(lastWide().gave_up);
        }
        return gaveUp;
      })
    )
  );
  // n1's three lost claims gave it up; n2 and n3 were never claimed, and arrive.
  assert.deepEqual(
    said.filter((ids) => ids !== undefined),
    [["youtube:work:upload:n1"]]
  );
  assert.deepEqual([...raised].toSorted(), ["upload n2", "upload n3"]);
});

await test("a look raises at most raises_per_look, says the rest as more_due, and later looks raise it", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor({ raises_per_look: 2 });
  const said = success(
    await run(
      Effect.gen(function* perLook() {
        yield* call(look, {});
        world.uploads = ["m5", "m4", "m3", "m2", "m1", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        const first = { more: lastWide().more_due, raised: [...raised] };
        for (let n = 0; n < 3; n += 1) {
          world.now += 60_000;
          yield* call(look, {});
        }
        return first;
      })
    )
  );
  assert.equal(said.more, 3);
  assert.deepEqual(said.raised, ["upload m1", "upload m2"]);
  assert.deepEqual([...raised].toSorted(), [
    "upload m1",
    "upload m2",
    "upload m3",
    "upload m4",
    "upload m5",
  ]);
});

await test("two copies looking at once: a copy whose claim the other moved first stops raising, so nothing is raised past its claims", async () => {
  reset();
  const { ids, lastWide, look, raised, run } = standInFor();
  const copies = { a: newCopy(), b: newCopy() };
  const said = success(
    await run(
      Effect.gen(function* racing() {
        engine.copy = copies.a;
        world.uploads = ["v1"];
        yield* call(look, {});
        world.uploads = ["v5", "v4", "v1"];
        // Copy A claims v4; between its claim and its raise, copy B looks: v4 is due to it, so
        // it claims and raises v4 again, then v5, and records both.
        let b: unknown;
        engine.during = {
          eventId: "youtube:work:upload:v4",
          happens: Effect.gen(function* copyB() {
            engine.copy = copies.b;
            world.now += 1000;
            yield* Effect.orDie(call(look, {}));
            b = lastWide();
            engine.copy = copies.a;
          }),
        };
        world.now += 60_000;
        // A raises v4 on its claim, then its claim of v5 finds the due list moved: it stops.
        const a = yield* call(look, {});
        world.now += 60_000;
        yield* call(look, {});
        return { a, b, later: lastWide().raised };
      })
    )
  );
  assert.deepEqual([...raised].toSorted(), [
    "upload v4",
    "upload v4",
    "upload v5",
  ]);
  assert.deepEqual([...new Set(ids)].toSorted(), [
    "youtube:work:upload:v4",
    "youtube:work:upload:v5",
  ]);
  assert.equal(said.a.moved, false);
  assert.ok(Predicate.hasProperty(said.b, "moved"));
  assert.equal(said.b.moved, true);
  assert.deepEqual(said.later, { live: 0, uploads: 0 });
});

await test("due events the engine keeps refusing hold no new event off: a share of each look's raises is kept for new ones, and the due take what is left", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor({ raises_per_look: 5 });
  const said = success(
    await run(
      Effect.gen(function* keptForNew() {
        yield* call(look, {});
        // Five uploads the engine refuses every time: due without bound, five a look.
        const refused = ["d5", "d4", "d3", "d2", "d1"];
        engine.refusing = refused.map((id) => `youtube:work:upload:${id}`);
        world.uploads = [...refused, "v1"];
        world.now += 60_000;
        yield* call(look, {});
        // A new upload each look: one of the five raises is kept for it.
        const looks: unknown[] = [];
        for (const id of ["n1", "n2"]) {
          world.uploads = [id, ...world.uploads];
          world.now += 60_000;
          yield* call(look, {});
          looks.push(lastWide().more_due);
        }
        // Nothing new: the due take every raise.
        const triesOf = () =>
          refused.map((id) => engine.tries[`youtube:work:upload:${id}`] ?? 0);
        const before = triesOf();
        world.now += 60_000;
        yield* call(look, {});
        return {
          everyDueTried: triesOf().every(
            (tries, at) => tries > (before[at] ?? 0)
          ),
          looks,
        };
      })
    )
  );
  assert.deepEqual(raised, ["upload n1", "upload n2"]);
  // Four of the five due wait for a later look on each.
  assert.deepEqual(said.looks, [1, 1]);
  assert.ok(said.everyDueTried);
});

await test("a busy channel walked first starves no quiet one: under a cap, the quiet channel's older video is raised before the busy channel's newer ones", async () => {
  reset();
  const { look, raised, run } = standInFor({ raises_per_look: 2 });
  success(
    await run(
      Effect.gen(function* busy() {
        world.second = { readable: true, uploads: ["b0"] };
        yield* call(look, {});
        // The quiet channel puts out one video, before anything the busy one puts out.
        world.second = {
          published: { b0: "2026-11-01T09:00:00Z", q: "2026-12-01T09:00:00Z" },
          readable: true,
          uploads: ["q", "b0"],
        };
        // The busy channel, walked first, puts out three a look: more than a look raises.
        for (let n = 1; n <= 3; n += 1) {
          world.uploads = [
            `a${n}c`,
            `a${n}b`,
            `a${n}a`,
            ...world.uploads,
          ].slice(0, 10);
          world.now += 60_000;
          yield* call(look, {});
        }
      })
    )
  );
  // The first look after q came out raises it, beside the busy channel's oldest new one.
  assert.deepEqual(raised.slice(0, 2).toSorted(), ["upload a1a", "upload q"]);
});

/**
 * Copy B starts a look at v9 and stalls right after its `read`th read of a record; meanwhile copy A
 * raises v9 three times, each timing out, and gives it up. Then B goes on, and A looks once more.
 */
const staleAfter = async (read: number) => {
  reset();
  const { lastWide, look, raised, run } = standInFor();
  const copies = { a: newCopy(), b: newCopy() };
  const said = success(
    await run(
      Effect.gen(function* stale() {
        engine.copy = copies.a;
        yield* call(look, {});
        // v2 is raised and lands: the due list is written, and empty again.
        world.uploads = ["v2", "v1"];
        world.now += 60_000;
        yield* call(look, {});
        world.uploads = ["v9", "v2", "v1"];
        const gaveUp: unknown[] = [];
        world.stallRead = {
          happens: Effect.gen(function* copyA() {
            engine.copy = copies.a;
            engine.refuse = { code: "TIMEOUT", times: MOST_TRIES };
            for (let n = 0; n <= MOST_TRIES; n += 1) {
              world.now += 1000;
              yield* Effect.orDie(call(look, {}));
              gaveUp.push(lastWide().gave_up);
            }
            engine.copy = copies.b;
          }),
          read,
        };
        engine.copy = copies.b;
        world.now += 60_000;
        const b = yield* call(look, {});
        gaveUp.push(lastWide().gave_up);
        engine.copy = copies.a;
        world.now += 60_000;
        yield* call(look, {});
        gaveUp.push(lastWide().gave_up);
        return { b, gaveUp };
      })
    )
  );
  return { ...said, raised: [...raised] };
};

/** The bound held: v9 raised MOST_TRIES times only, and said given up by one look. */
const heldTheBound = (said: Awaited<ReturnType<typeof staleAfter>>) => {
  assert.equal(said.b.moved, false);
  assert.equal(engine.tries["youtube:work:upload:v9"], MOST_TRIES);
  assert.deepEqual(
    said.raised.filter((one) => one === "upload v9"),
    Array.from({ length: MOST_TRIES }, () => "upload v9")
  );
  assert.deepEqual(
    said.gaveUp.filter((ids) => Array.isArray(ids) && ids.length > 0),
    [["youtube:work:upload:v9"]]
  );
};

await test("a copy that read the cursor and stalled while another gave an event up claims nothing: the due list names a newer cursor", async () => {
  heldTheBound(await staleAfter(1));
});

await test("a copy that read both records and stalled while another gave an event up loses its claim's compare: the due list never repeats a value", async () => {
  heldTheBound(await staleAfter(2));
});

await test("a refund is given back only to the due list the look claimed on: another copy's try in between stands", async () => {
  reset();
  const { look, run } = standInFor();
  const copies = { a: newCopy(), b: newCopy() };
  const due = success(
    await run(
      Effect.gen(function* staleRefund() {
        engine.copy = copies.a;
        yield* call(look, {});
        world.uploads = ["v9", "v1"];
        // Copy A claims v9 and raises it; while the raise is in flight copy B looks, claims v9
        // again and its raise times out, a real try; then the engine refuses A's.
        engine.answers = ["TIMEOUT", "FORBIDDEN"];
        engine.during = {
          eventId: "youtube:work:upload:v9",
          happens: Effect.gen(function* copyB() {
            engine.copy = copies.b;
            world.now += 1000;
            yield* Effect.ignore(call(look, {}));
            engine.copy = copies.a;
          }),
        };
        world.now += 60_000;
        yield* Effect.result(call(look, {}));
        return Schema.decodeUnknownSync(DueList)(
          yield* call(stateGet, { key: "due/work", scope: WATCH_SCOPE })
        ).retry;
      })
    )
  );
  // A's refund (back to 0) did not apply: B's claim moved the due list first, and B's try stands.
  assert.deepEqual(due, [{ id: "v9", kind: "upload", tries: 2 }]);
});

await test("a channel's videos are raised in the order it lists them, whatever their times: what a look holds back is listed above, so losing it is said", async () => {
  reset();
  const { lastWide, look, raised, run } = standInFor({ raises_per_look: 1 });
  const said = success(
    await run(
      Effect.gen(function* listedOrder() {
        world.second = { readable: true, uploads: ["b0"] };
        yield* call(look, {});
        // r is listed above h but came out before it (a video YouTube lists late).
        world.second = {
          published: { h: "2026-12-12T09:00:40Z", r: "2026-12-12T09:00:20Z" },
          readable: true,
          uploads: ["r", "h", "b0"],
        };
        world.now += 60_000;
        yield* call(look, {});
        const first = [...raised];
        // Ten more come out before the next look: r is past the read, never raised.
        world.second = {
          published: Object.fromEntries(
            Array.from({ length: 10 }, (_, n) => [
              `x${n}`,
              "2026-12-12T09:01:30Z",
            ])
          ),
          readable: true,
          uploads: Array.from({ length: 10 }, (_, n) => `x${n}`),
        };
        world.now += 60_000;
        yield* call(look, {});
        return { beyond: lastWide().beyond_newest, first };
      })
    )
  );
  assert.deepEqual(said.first, ["upload h"]);
  assert.equal(said.beyond, 1);
});

/** A channel lists `u` above `h`, which a look of one raise holds back; then nine more push h out. */
const heldBelow = async (set: () => void) => {
  reset();
  const { lastWide, look, raised, run } = standInFor({ raises_per_look: 1 });
  return success(
    await run(
      Effect.gen(function* above() {
        world.second = { readable: true, uploads: ["b0"] };
        yield* call(look, {});
        set();
        world.second = { readable: true, uploads: ["u", "h", "r", "b0"] };
        world.now += 60_000;
        yield* call(look, {});
        const first = [...raised];
        // Nine more come out before the next look: h is past the read, u is still in it.
        world.second = {
          readable: true,
          uploads: [...Array.from({ length: 9 }, (_, n) => `x${n}`), "u"],
        };
        world.now += 60_000;
        yield* call(look, {});
        return { beyond: lastWide().beyond_newest, first };
      })
    )
  );
};

await test("a video waiting to go live listed above what a look held back stays unseen with it: losing the held-back one is said", async () => {
  const said = await heldBelow(() => {
    world.live = { u: "upcoming" };
  });
  assert.deepEqual(said, { beyond: 1, first: ["upload r"] });
});

await test("a private video's stand-in listed above what a look held back stays unseen with it: losing the held-back one is said", async () => {
  const said = await heldBelow(() => {
    world.hidden = ["u"];
    world.missing = ["u"];
  });
  assert.deepEqual(said, { beyond: 1, first: ["upload r"] });
});
