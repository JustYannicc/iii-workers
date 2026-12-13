// The look against stand-ins of the workers around it: iii's state (in memory, shared between
// looks, so each look is also a restart and two looks at once are two copies), connect answering
// as Beeper Desktop would, and the hub's messages::backends::deliver answering as the hub does.
// Each look runs on a fresh worker; a test that needs one held in its middle waits on its signals.
import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import { Deferred, Effect, Fiber, Layer, Option, Schema } from "effect";
import { CallFailed, call, implement, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { memoryState, stateGet, stateSet, stateSwap } from "iii-effect/state";
import { deliver, NotRaised } from "messages/backend";
import type { BackendEvent } from "messages/backend";

import * as c from "../src/contracts.ts";
import { Followed } from "../src/followed.ts";
import type { FollowedRecord } from "../src/followed.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { message, route } from "./stand-in.ts";

type Event = typeof BackendEvent.Type;
type BeeperMessage = ReturnType<typeof message>;

/**
 * How the stand-in hub answers a raise: it takes it, the engine refused it, it may have landed (a
 * timeout), it never answers (as when the worker stops), or it waits for `release` and is refused.
 */
export type HubAnswer =
  | "takes"
  | "refuses"
  | "may_have"
  | "hangs"
  | "held_refuses";

/** A point a look reaches (`reached`) and waits at until the test lets it go on (`release`). */
export interface Signals {
  readonly reached: Deferred.Deferred<true>;
  readonly release: Deferred.Deferred<true>;
}

export const signals = (): Signals => ({
  reached: Deferred.makeUnsafe<true>(),
  release: Deferred.makeUnsafe<true>(),
});

/** Waits until a look reached the point. */
export const reached = async (point: Signals) => {
  await Effect.runPromise(Deferred.await(point.reached));
};

/** Lets a look waiting at the point go on. */
export const release = (point: Signals) => {
  Deferred.doneUnsafe(point.release, Effect.succeed(true));
};

/** How the stand-in hub answers when a look says nothing else, and whether it is there at all. */
interface Hub {
  answer: HubAnswer;
  served: boolean;
}

/** A compare-and-set of the record, decoded: what it expected and what it writes. */
export interface Write {
  readonly expected: FollowedRecord | undefined;
  readonly value: FollowedRecord;
}

const Swap = Schema.Struct({
  expected: Schema.optional(Schema.Unknown),
  value: Followed,
});

/** What becomes of a write: it goes to state, another copy wrote first, or state does not answer. */
export type WriteAnswer = "proceeds" | "conflicts" | "fails";

/** How one look's hub answers, and what happens to its writes. */
export interface LookOptions {
  readonly answer?: HubAnswer;
  /** How the hub answers each message's raise, in place of `answer`. */
  readonly answers?: (messageId: string) => HubAnswer;
  /** The hub's raise, for "hangs" and "held_refuses". */
  readonly raise?: Signals;
  /** The look's first write, held until released. */
  readonly holdFirstWrite?: Signals;
  readonly writes?: (write: Write) => WriteAnswer;
}

/** What something other than this worker might have left where the record is. */
type Foreign =
  | string
  | Omit<typeof Followed.Encoded, "seq">
  | {
      readonly cursor: number;
      readonly seq: number;
      readonly version: number;
    };

const PAGE = 50;
const SECOND = 1000;

/** Beeper Desktop's message search, newest first, within dateAfter and dateBefore, paged. */
const search = (
  inbox: readonly BeeperMessage[],
  query: Record<string, string>
) => {
  const after =
    query.dateAfter === undefined
      ? Number.NEGATIVE_INFINITY
      : Date.parse(query.dateAfter);
  const before =
    query.dateBefore === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(query.dateBefore);
  const within = inbox
    .filter((each) => {
      const at = Date.parse(each.timestamp);
      return at > after && at < before;
    })
    .toSorted((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const from = query.cursor === undefined ? 0 : Number(query.cursor);
  const items = within.slice(from, from + PAGE);
  const more = from + PAGE < within.length;
  return {
    hasMore: more,
    items,
    newestCursor: null,
    oldestCursor: more ? String(from + PAGE) : null,
  };
};

/** Says the point is reached. */
const arrivedAt = (point: Signals | undefined) =>
  Effect.sync(() => {
    if (point !== undefined) {
      Deferred.doneUnsafe(point.reached, Effect.succeed(true));
    }
  });

/** Waits until the point is released. */
const waitAt = (point: Signals | undefined) =>
  point === undefined ? Effect.void : Deferred.await(point.release);

const lostFor = (functionId: string, code: string) =>
  new CallFailed({ code, functionId, message: `${code} in a test` });

/** A world: what Beeper holds, how the hub answers, what reached it, and iii's state. */
export const world = (given: {
  readonly mostWaiting: number;
  readonly raiseAttempts: number;
  readonly raisesPerLook?: number;
}) => {
  const inbox: BeeperMessage[] = [
    message("old", "from before", "2026-01-01T00:00:00.000Z"),
  ];
  /** Events the hub took. */
  const handed: Event[] = [];
  /** The message id of every raise that reached the hub, whatever it answered. */
  const raisedIds: string[] = [];
  const state: MemoryState = memoryState();
  const hub: Hub = {
    answer: "takes",
    served: true,
  };
  const connect = implement(request, (asked) =>
    Effect.sync(() => {
      const sent = asSent(asked);
      const url = new URL(`http://beeper${sent.path}`);
      for (const [key, value] of Object.entries(sent.query ?? {})) {
        url.searchParams.set(key, value);
      }
      if (sent.path === "/v1/messages/search") {
        return {
          account: "work",
          body: search(inbox, Object.fromEntries(url.searchParams)),
          status: 200,
        };
      }
      const answer = route(sent.method, url);
      return {
        account: "work",
        body: "json" in answer ? answer.json : null,
        status: answer.status,
      };
    })
  );
  const refused = (event: Event) =>
    new NotRaised({
      code: "function_not_found",
      event_id: event.event_id,
      landed: "no",
      reason: "the engine has no messages::on-message",
    });
  const hubFor = (
    answerFor: (messageId: string) => HubAnswer,
    point: Signals | undefined
  ) =>
    implement(deliver, ({ event }) => {
      raisedIds.push(event.message_id);
      const answer = answerFor(event.message_id);
      if (answer === "hangs") {
        return Effect.andThen(arrivedAt(point), Effect.never);
      }
      if (answer === "held_refuses") {
        return arrivedAt(point).pipe(
          Effect.andThen(waitAt(point)),
          Effect.andThen(Effect.fail(refused(event)))
        );
      }
      if (answer === "refuses") {
        return Effect.fail(refused(event));
      }
      if (answer === "may_have") {
        return Effect.fail(
          new NotRaised({
            code: "TIMEOUT",
            event_id: event.event_id,
            landed: "unknown",
            reason: "no answer in time",
          })
        );
      }
      handed.push(event);
      return Effect.succeed({ event_id: `beeper:${event.event_id}` });
    });
  /** iii's state as one look's worker reaches it: writes held, lost or refused as the test says. */
  const stateFor = (options: LookOptions) => {
    let writes = 0;
    return testLayer({
      intercept: (sent, proceed) => {
        if (sent.functionId !== stateSwap.id) {
          return proceed;
        }
        writes += 1;
        const hold = writes === 1 ? options.holdFirstWrite : undefined;
        const held = Effect.andThen(arrivedAt(hold), waitAt(hold));
        const decoded = Schema.decodeUnknownOption(Swap)(sent.payload);
        const answer =
          options.writes === undefined || Option.isNone(decoded)
            ? "proceeds"
            : options.writes({
                expected: Option.getOrUndefined(
                  Schema.decodeUnknownOption(Followed)(decoded.value.expected)
                ),
                value: decoded.value.value,
              });
        if (answer === "conflicts") {
          return Effect.as(held, { swapped: false });
        }
        if (answer === "fails") {
          return Effect.andThen(
            held,
            Effect.fail(lostFor(sent.functionId, "TIMEOUT"))
          );
        }
        return Effect.andThen(held, proceed);
      },
      state,
    });
  };
  const layerOf = (options: LookOptions) => {
    const standInHub = hubFor(
      options.answers ?? (() => options.answer ?? hub.answer),
      options.raise
    );
    const served = hub.served
      ? serve(...functions, connect, standInHub)
      : serve(...functions, connect);
    return served.pipe(
      Layer.provide(
        settings.of({
          events: false,
          mostAttachmentMegabytes: 1,
          mostWaiting: given.mostWaiting,
          pollSeconds: 15,
          raiseAttempts: given.raiseAttempts,
          raisesPerLook: given.raisesPerLook ?? 25,
        })
      ),
      Layer.provideMerge(stateFor(options))
    );
  };
  /** A look that runs until it ends or the test stops it, as a worker that stops. */
  const start = (options: LookOptions = {}) => {
    const fiber = Effect.runFork(
      call(c.look, {}).pipe(Effect.provide(layerOf(options)))
    );
    return {
      ended: async () => await Effect.runPromise(Fiber.join(fiber)),
      stop: async () => {
        await Effect.runPromise(Fiber.interrupt(fiber));
      },
    };
  };
  const look = async (options: LookOptions = {}) =>
    await start(options).ended();
  const stored = async () =>
    await Effect.runPromise(
      call(stateGet, { key: "events", scope: "messages-beeper" }).pipe(
        Effect.provide(testLayer({ state }))
      )
    );
  /** The record, decoded. */
  const record = async () => Schema.decodeUnknownSync(Followed)(await stored());
  /** Each waiting message's id and attempts, in the record's order. */
  const attempts = async () => {
    const { waiting } = await record();
    return waiting.map(
      ({ attempts: count, message_id }) => `${message_id}:${count}`
    );
  };
  /** Puts `value` where the record is, as something other than this worker might. */
  const overwrite = async (value: Foreign) => {
    await Effect.runPromise(
      call(stateSet, {
        key: "events",
        scope: "messages-beeper",
        value,
      }).pipe(Effect.provide(testLayer({ state })))
    );
  };
  /** Messages sent from now on, one a second, after the starting point. */
  const arrive = (count: number, prefix = "n") => {
    const begin = Date.now() + 60 * SECOND + inbox.length * SECOND;
    for (let index = 0; index < count; index += 1) {
      inbox.push(
        message(
          `${prefix}${index}`,
          `a private hello ${index}`,
          new Date(begin + index * SECOND).toISOString()
        )
      );
    }
  };
  return {
    arrive,
    attempts,
    handed,
    hub,
    inbox,
    look,
    overwrite,
    raisedIds,
    record,
    start,
    stored,
  };
};

export type World = ReturnType<typeof world>;
export type Looked = Awaited<ReturnType<World["look"]>>;
