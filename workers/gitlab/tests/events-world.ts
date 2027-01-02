// The three events on a test worker: accounts as connect lists them, each on a GitLab in memory, and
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

import {
  issueChanged,
  mergeRequestChanged,
  pipelineFinished,
} from "../src/contracts.ts";
import {
  forgetting,
  issueEvents,
  mergeRequestEvents,
  pipelineEvents,
} from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { fakeGitLab } from "./fake-gitlab.ts";
import type { FakeGitLab } from "./fake-gitlab.ts";

const EVENTS = new Set([
  issueChanged.id,
  mergeRequestChanged.id,
  pipelineFinished.id,
]);
const LONGEST_PAUSE = 900;

// The pauses between requests pass at once; the worker's own clocks, which wait longer, never ring,
// so only the test looks.
const clockAhead = (ahead: () => number) =>
  Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      return {
        currentTimeMillis: real.currentTimeMillis.pipe(
          Effect.map((now) => now + ahead())
        ),
        currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe(),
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

export interface WorldOptions {
  /** How far the worker's clock has moved on, in milliseconds: GitLab taking its time. */
  readonly ahead?: () => number;
  readonly eventAccounts?: readonly string[];
  /** In place of GitLab's own answer; undefined for that one. */
  readonly instead?: (sent: Sent) => Answer | undefined;
}

type Event = "mergeRequests" | "issues" | "pipelines";
const POLLS = {
  issues: issueEvents,
  mergeRequests: mergeRequestEvents,
  pipelines: pipelineEvents,
};

export const eventsWorld = (options: WorldOptions = {}) => {
  const connected = connectAccounts("gitlab");
  const gitlabs = new Map<string, { gitlab: FakeGitLab; user: number }>();
  const sent: Sent[] = [];
  const raised: unknown[] = [];
  const events: WideEvent[] = [];
  const state = memoryState();
  const connect = serve(
    implement(request, (given) =>
      Effect.sync(() => {
        const input = asSent(given);
        const account = input.account ?? "";
        const at = gitlabs.get(account);
        sent.push(input);
        return {
          account,
          labels: [],
          // As connect says it of each read: none here leads to another address within GitLab.
          redirect: null,
          redirect_host: null,
          ...(options.instead?.(input) ??
            at?.gitlab.answer(at.user, input.path, input.query) ?? {
              body: null,
              status: 404,
            }),
        };
      })
    )
  );
  const layer = Layer.mergeAll(
    mergeRequestEvents.layer,
    issueEvents.layer,
    pipelineEvents.layer,
    forgetting
  ).pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: options.eventAccounts ?? [],
        eventAttempts: 5,
        logLines: 200,
        perPage: 20,
        console_changes: false,
        pollSeconds: 60,
        watchSeconds: 60,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(connected.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          EVENTS.has(made.functionId)
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(made.payload);
                })
              )
            : proceed,
        observed: () => true,
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    ),
    Layer.provideMerge(clockAhead(options.ahead ?? (() => 0)))
  );
  const runtime = ManagedRuntime.make(layer);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  return {
    /** Connects an account: the person `user` at a GitLab of its own. */
    add: (account: string, user = 7, site = "gitlab.example.com") => {
      const gitlab = fakeGitLab();
      gitlabs.set(account, { gitlab, user });
      connected.add(account);
      connected.change(account, {
        identity: { id: String(user), name: "ada" },
        site,
      });
      return gitlab;
    },
    connected,
    dispose: async () => {
      await runtime.dispose();
    },
    /** Every word of the wide events and of the records kept. */
    kept: () => `${eventText(events)}${JSON.stringify(state)}`,
    look: async (event: Event) => await run(call(POLLS[event].spec, {})),
    /** Looks until nothing is left to read or raise, and says how many looks that took. */
    lookOn: async (event: Event) => {
      for (let looks = 1; looks < 200; looks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { more } = await run(call(POLLS[event].spec, {}));
        if (!more) {
          return looks;
        }
      }
      throw new Error(`${event}: never came to an end`);
    },
    raised,
    run,
    sent,
    state,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0),
  };
};
