// The event on a test worker: accounts as connect lists them, each with Jira sites in memory, and
// what was raised, asked and logged. It lives through a test, so one look goes on from the last.
import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Clock, Duration, Effect, Layer, ManagedRuntime } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { issueChanged } from "../src/contracts.ts";
import { events, issueEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { fakeClock, fakeSite } from "./fake-issues.ts";
import type { FakeSite } from "./fake-issues.ts";

const LONGEST_PAUSE = 900;

export interface WorldOptions {
  /** How far this machine's clock went on beside its own time, in milliseconds. */
  readonly ahead?: () => number;
  readonly eventAccounts?: readonly string[];
  /** In place of Jira's own answer; undefined for that one. */
  readonly instead?: (sent: Sent) => Answer | undefined;
}

/** A site's cloud id and the API path below it. */
export const placeOf = (path: string) => {
  const { rest = "", site = "" } =
    /^\/ex\/jira\/(?<site>[^/]+)\/rest\/api\/3(?<rest>\/.*)$/u.exec(path)
      ?.groups ?? {};
  return { rest, site };
};

export const eventsWorld = (options: WorldOptions = {}) => {
  const clock = fakeClock();
  const connected = connectAccounts("jira", "atlassian");
  const people = new Map<
    string,
    { readonly sites: Map<string, FakeSite>; readonly user: string }
  >();
  const sent: Sent[] = [];
  const raised: unknown[] = [];
  const logged: WideEvent[] = [];
  const state = memoryState();
  const ahead = options.ahead ?? (() => 0);

  // The pauses between requests pass at once; the worker's own clocks, which wait longer, never
  // ring, so only the test looks.
  const quick = Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      const now = () => real.currentTimeMillisUnsafe() + ahead();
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

  const jira = ({ account = "", body, path }: Sent): Answer => {
    const person = people.get(account);
    if (path === "/oauth/token/accessible-resources") {
      return {
        body: [...(person?.sites.keys() ?? [])].map((id) => ({
          id,
          name: id,
          scopes: ["read:jira-work"],
          url: `https://${id}.atlassian.net`,
        })),
        status: 200,
      };
    }
    const { rest, site } = placeOf(path);
    return (
      person?.sites.get(site)?.answer(person.user, rest, body) ?? {
        body: null,
        status: 404,
      }
    );
  };
  const connect = serve(
    implement(request, (asked) =>
      Effect.sync(() => {
        const input = asSent(asked);
        sent.push(input);
        return {
          account: input.account ?? "",
          labels: [],
          ...(options.instead?.(input) ?? jira(input)),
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
        console_changes: "off",
        poll_seconds: 60,
        watch_seconds: 60,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(connected.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === issueChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(made.payload);
                })
              )
            : proceed,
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
  const look = async () => await run(call(issueEvents.spec, {}));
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
    dispose: async () => {
      await runtime.dispose();
    },
    /** Every word of the wide events and of the records kept. */
    kept: () => `${eventText(logged)}${JSON.stringify(state)}`,
    look,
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
    raised,
    run,
    sent,
    state,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0),
  };
};
