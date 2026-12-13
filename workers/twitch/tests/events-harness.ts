// The worker's two events and their poll as changes() serves them, on the test layer's state, with
// connect standing in for Twitch: a world the test changes between looks (who is live, the
// channels' videos, the time, Twitch's limit), and an engine that takes or refuses each raise as
// the test says and records how it was sent.
import type { Answer, Sent } from "connect/testing";
import { Clock, Effect, Layer, Schema } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { Happened, onLive, onPastBroadcast } from "../src/contracts-events.ts";
import { followedEvents, Recent } from "../src/events.ts";
import { forgetPace } from "../src/pace.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import {
  alpha,
  beta,
  connectStandIns,
  ok,
  SETTINGS,
  stream,
  video,
} from "./fixtures.ts";

/** What Twitch shows: who is live, the channels' videos, the time, and its limit. */
export interface World {
  live: ReturnType<typeof stream>[];
  videos: ReturnType<typeof video>[];
  now: number;
  /** Until when Twitch answers every request with 429, in milliseconds; none unless set. */
  limitedUntil: number | undefined;
}

/** The engine the events are raised through, as a test sets it. */
export interface Engine {
  /** Whether anything observes the events. */
  observed: boolean;
  /** Codes the engine answers raises with, in turn, before it takes them. */
  readonly answers: string[];
  /** Events the engine refuses (FORBIDDEN) every time, by event_id. */
  readonly refusing: string[];
  /** How each raise was sent. */
  readonly dispatches: (string | undefined)[];
  /** What observers were handed: `<event> <item id>`, and each payload. */
  readonly raised: string[];
  readonly payloads: Happened[];
  /** Raises of each event_id the engine was sent, taken or not. */
  readonly tries: Record<string, number>;
}

const START = Date.parse("2026-12-12T12:00:00Z");

/** The world's time; it never wakes a sleeper, so the poll's own clock never looks. */
const clockOf = (world: World): Clock.Clock => ({
  currentTimeMillis: Effect.sync(() => world.now),
  currentTimeMillisUnsafe: () => world.now,
  currentTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
  currentTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
  monotonicTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
  sleep: () => Effect.never,
});

/** Twitch as the world has it: two followed channels, by the path asked for. */
const answerOf =
  (world: World) =>
  (sent: Sent): Answer => {
    if (world.limitedUntil !== undefined && world.limitedUntil > world.now) {
      return {
        body: { error: "Too Many Requests", message: "limit", status: 429 },
        headers: { "Ratelimit-Reset": String(world.limitedUntil / 1000) },
        status: 429,
      };
    }
    if (sent.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta], pagination: {}, total: 2 });
    }
    if (sent.path === "/helix/streams/followed") {
      return ok({ data: world.live, pagination: {} });
    }
    const type = sent.query?.type ?? "all";
    return ok({
      data: world.videos.filter(
        (each) =>
          each.user_id === sent.query?.user_id &&
          (type === "all" || each.type === type)
      ),
      pagination: {},
    });
  };

/** The engine's answer to a raise it did not take. */
const failed = (code: string, functionId: string) =>
  Effect.fail(
    new CallFailed({ code, functionId, message: `the engine answered ${code}` })
  );

const EVENTS = new Set([onLive.id, onPastBroadcast.id]);

/** The events and their poll on a test worker, connect standing in for Twitch as `world` says. */
export const harness = (tuned: Partial<Settings> = {}) => {
  forgetPace();
  const world: World = {
    limitedUntil: undefined,
    live: [],
    now: START,
    videos: [],
  };
  const engine: Engine = {
    answers: [],
    dispatches: [],
    observed: true,
    payloads: [],
    raised: [],
    refusing: [],
    tries: {},
  };
  const sent: Sent[] = [];
  const events = followedEvents.layer.pipe(
    Layer.provide(Layer.succeed(Recent, new Map())),
    Layer.provide(Layer.succeed(Clock.Clock, clockOf(world)))
  );
  const layer = Layer.mergeAll(
    events,
    serve(...connectStandIns(answerOf(world), sent))
  ).pipe(
    Layer.provide(settings.of({ ...SETTINGS, ...tuned })),
    Layer.provideMerge(
      testLayer({
        intercept: ({ dispatch, functionId, payload }, proceed) => {
          if (!EVENTS.has(functionId)) {
            return proceed;
          }
          engine.dispatches.push(dispatch);
          const event = Schema.decodeUnknownSync(Happened)(payload);
          engine.tries[event.event_id] =
            (engine.tries[event.event_id] ?? 0) + 1;
          const answer = engine.refusing.includes(event.event_id)
            ? "FORBIDDEN"
            : engine.answers.shift();
          // A TIMEOUT may come after the raise landed; a refusal never reaches anyone.
          if (answer === "TIMEOUT") {
            return Effect.andThen(proceed, failed(answer, functionId));
          }
          if (answer !== undefined) {
            return failed(answer, functionId);
          }
          return Effect.tap(proceed, () =>
            Effect.sync(() => {
              engine.raised.push(`${functionId} ${event.item.id}`);
              engine.payloads.push(event);
            })
          );
        },
        observed: (functionId) => engine.observed && EVENTS.has(functionId),
      })
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
  /** One look, as the poll's clock would make it, `ms` after the last (a minute unless given). */
  const look = (ms = 60_000) =>
    Effect.suspend(() => {
      world.now += ms;
      return call(followedEvents.spec, {});
    });
  return { engine, look, run, sent, world };
};

/** A past broadcast of `channel` that started at `started` and ran `minutes`, its stream `streamId`. */
export const pastBroadcast = (
  id: string,
  channel: typeof alpha,
  started: number,
  minutes: number,
  streamId = `stream-${id}`
) =>
  video(id, channel, new Date(started).toISOString(), {
    duration: `${minutes}m0s`,
    stream_id: streamId,
    type: "archive",
  });

/** A broadcast of `channel` live since `started`. */
export const liveAt = (id: string, channel: typeof alpha, started: number) =>
  stream(id, channel, new Date(started).toISOString());
