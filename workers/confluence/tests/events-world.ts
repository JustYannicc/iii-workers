// The events on a test worker: accounts as connect lists them, each with Confluence sites in memory,
// and what was raised, asked and logged. It lives through a test, so one look goes on from the last.
import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
} from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { Place } from "../src/changed-content.ts";
import { blogPostChanged, pageChanged } from "../src/contracts.ts";
import { blogPostEvents, events, pageEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { fakeClock, fakeSite } from "./fake-content.ts";
import type { FakeSite } from "./fake-content.ts";

const LONGEST_PAUSE = 900;
// This machine's clock stands where Confluence's begins, so that every run is the same.
const START = Date.parse("2026-12-20T10:00:00.000Z");

export interface WorldOptions {
  /** How far this machine's clock went on beside its own time, in milliseconds. */
  readonly ahead?: () => number;
  /** The engine's code for a raise that fails, by the change's event_id; undefined for one that goes out. */
  readonly raiseFails?: (eventId: string) => string | undefined;
  /** Connect's own failure, in place of any answer. */
  readonly failing?: (sent: Sent) => ConnectFailure | undefined;
  readonly eventAccounts?: readonly string[];
  /** In place of Confluence's own answer; undefined for that one. */
  readonly instead?: (sent: Sent) => Answer | undefined;
}

const eventIn = Schema.decodeUnknownSync(
  Schema.Struct({ event_id: Schema.String })
);
const cursorIn = Schema.decodeUnknownOption(
  Schema.Struct({
    cursor: Schema.fromJsonString(
      Schema.Struct({
        found: Schema.Array(
          Schema.Struct({
            at: Schema.String,
            id: Schema.String,
            site: Schema.String,
          })
        ),
        sites: Schema.Record(
          Schema.String,
          Schema.Struct({ place: Schema.optionalKey(Place) })
        ),
      })
    ),
  })
);

/** A site's cloud id and the API path below it. */
export const placeOf = (path: string) => {
  const { rest = "", site = "" } =
    /^\/ex\/confluence\/(?<site>[^/]+)\/wiki\/api\/v2(?<rest>\/.*)$/u.exec(path)
      ?.groups ?? {};
  return { rest, site };
};

export const eventsWorld = (options: WorldOptions = {}) => {
  const clock = fakeClock();
  const connected = connectAccounts("confluence", "atlassian");
  const people = new Map<
    string,
    { readonly sites: Map<string, FakeSite>; readonly user: string }
  >();
  const sent: Sent[] = [];
  const raised: unknown[] = [];
  // Every raise that was tried, by its event_id.
  const tried: string[] = [];
  const logged: WideEvent[] = [];
  const state = memoryState();
  const ahead = options.ahead ?? (() => 0);
  const now = () => START + ahead();

  // The pauses between requests pass at once; the worker's own clocks, which wait longer, never
  // ring, so only the test looks.
  const quick = Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      return {
        currentTimeMillis: Effect.sync(now),
        currentTimeMillisUnsafe: now,
        currentTimeNanos: real.currentTimeNanos,
        currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
        monotonicTimeNanos: real.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
        sleep: (duration: Parameters<Clock.Clock["sleep"]>[0]) =>
          Duration.toMillis(duration) <= LONGEST_PAUSE
            ? Effect.yieldNow
            : Effect.never,
      };
    })
  );

  const confluence = ({ account = "", path, query }: Sent): Answer => {
    const person = people.get(account);
    if (path === "/oauth/token/accessible-resources") {
      return {
        body: [...(person?.sites.keys() ?? [])].map((id) => ({
          id,
          name: id,
          scopes: ["read:page:confluence"],
          url: `https://${id}.atlassian.net`,
        })),
        status: 200,
      };
    }
    const { rest, site } = placeOf(path);
    return (
      person?.sites.get(site)?.answer(rest, query) ?? {
        body: null,
        status: 404,
      }
    );
  };
  const connect = serve(
    implement(request, (asked) =>
      Effect.gen(function* answerRequest() {
        const input = asSent(asked);
        sent.push(input);
        const failure = options.failing?.(input);
        if (failure !== undefined) {
          return yield* failure;
        }
        return {
          account: input.account ?? "",
          labels: [],
          ...(options.instead?.(input) ?? confluence(input)),
        };
      })
    )
  );
  const layer = events.pipe(
    Layer.provide(
      settings.of({
        default_site: "",
        due_limit: 1000,
        event_accounts: options.eventAccounts ?? [],
        event_attempts: 5,
        page_size: 25,
        poll_seconds: 60,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(connected.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          if (
            made.functionId !== pageChanged.id &&
            made.functionId !== blogPostChanged.id
          ) {
            return proceed;
          }
          const { event_id } = eventIn(made.payload);
          tried.push(event_id);
          const code = options.raiseFails?.(event_id);
          return code === undefined
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(made.payload);
                })
              )
            : Effect.fail(
                new CallFailed({
                  code,
                  functionId: made.functionId,
                  message: "refused by the test",
                })
              );
        },
        observed: () => true,
        onEvent: (event) => {
          logged.push(event);
        },
        state,
      })
    ),
    Layer.provideMerge(quick)
  );
  const runtime = ManagedRuntime.make(layer);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  /** What the pages' event keeps of an account. */
  const cursorOf = (account = "work") =>
    Option.getOrUndefined(
      cursorIn(
        state("state::get", {
          key: `${pageChanged.id}/${account}`,
          scope: "changes",
        })?.value
      )
    )?.cursor;
  const poll = async () => await run(call(pageEvents.spec, {}));
  /** One look, and those after it that send what it found. */
  const looking = async (once: typeof poll) => {
    const first = await once();
    let last = first;
    // Another account's, or one that cannot go out, has its own look to wait for.
    for (let sends = 0; sends < 20 && last.more; sends += 1) {
      if ([...people.keys()].every((each) => !isSending(each))) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
      last = await once();
      if (last.emitted === 0) {
        break;
      }
    }
    return { ...first, more: last.more };
  };
  const isSending = (account: string) =>
    [pageChanged.id, blogPostChanged.id].some((event) =>
      Option.exists(
        cursorIn(
          state("state::get", { key: `${event}/${account}`, scope: "changes" })
            ?.value
        ),
        ({ cursor }) => cursor.found.length > 0
      )
    );
  const look = async () => await looking(poll);
  const lookAtPosts = async () =>
    await looking(async () => await run(call(blogPostEvents.spec, {})));
  return {
    /** Connects an account: the person `user`, who reaches these sites. */
    add: (account: string, user = "ada", cloudIds = ["cloud-1"]) => {
      const sites = new Map(
        cloudIds.map((id) => [id, fakeSite(clock)] as const)
      );
      people.set(account, { sites, user });
      connected.add(account);
      connected.change(account, { identity: { id: user, name: "ada" } });
      const [first] = sites.values();
      if (first === undefined) {
        throw new Error("an account needs a site");
      }
      return { first, sites };
    },
    clock,
    connected,
    cursorOf,
    dispose: async () => {
      await runtime.dispose();
    },
    /** Every word of the wide events and of the records kept. */
    kept: () => `${eventText(logged)}${JSON.stringify(state)}`,
    logged,
    look,
    lookAtPosts,
    /** Looks until nothing is left to read or raise, and says how many looks that took. */
    lookOn: async () => {
      for (let looks = 1; looks < 200; looks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { more } = await look();
        if (!more) {
          return looks;
        }
      }
      throw new Error("the looks never came to an end");
    },
    poll,
    raised,
    run,
    sent,
    state,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0),
    tried,
  };
};
