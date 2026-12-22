// Closed synthetic workload. No relay, provider transport, SQL or trace ingestion.
import assert from "node:assert/strict";

import {
  Clock,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Result,
  Semaphore,
} from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { spendable } from "pool-routing";
import type { Route, Window } from "pool-routing";

import { summarize } from "../src/routing/replay.ts";
import type { Totals } from "../src/routing/replay.ts";
import { snapshot } from "../src/routing/reservations.ts";
import { routerWithStore } from "../src/routing/router.ts";
import { guarded, prune } from "../src/routing/store.ts";
import type { makeStore, State } from "../src/routing/store.ts";
import type {
  Principal,
  Request,
  RouterOptions,
  Ticket,
} from "../src/routing/types.ts";

const start = 240_000;
const minute = 60_000;
const target = { provider: "synthetic", model: "v1" };
const accounts = ["a", "b"] as const;
const cost = 90;
const input = 120;
const reusable = 80;
const durationMs = 50;

export interface Arrival {
  readonly at: number;
  readonly team: string;
  readonly caller: string;
  readonly session?: string;
  readonly reject?: "a" | "b";
  readonly model?: string;
}

const one = { team: "blue", caller: "one", session: "same" };
const two = { team: "blue", caller: "two", session: "same" };
const three = { team: "green", caller: "three", session: "same" };
const four = { team: "green", caller: "four" };
const burst = (at: number) =>
  [one, one, one, two, three, four].map((person) => ({ ...person, at }));

export const arrivals: readonly Arrival[] = [
  { ...one, at: 10 },
  { ...one, at: 100, reject: "a" },
  { ...two, at: 100 },
  { ...one, at: 200 },
  { ...three, at: 200 },
  ...burst(2000),
  { ...four, at: 3000, model: "disabled" },
  { ...three, at: 31_000 },
  { ...one, at: 41_000 },
  ...burst(61_000),
  ...burst(62_000),
  ...burst(63_000),
];

const quota = (bucket: string, opened: number, shared: boolean): Window => {
  const periodMs = shared ? 2 * minute : minute;
  const limit = shared ? 1500 : 600;
  return {
    bucket,
    shared,
    limit,
    remaining: limit,
    unit: "tokens",
    kind: "quota",
    periodMs,
    observedAt: opened,
    resetAt: opened + periodMs,
  };
};

const inventory = (now: number): Route[] => {
  const elapsed = now - start;
  const opened = start + Math.floor(elapsed / minute) * minute;
  return accounts.flatMap((account) => {
    const stale =
      elapsed >= 30_000 && elapsed < (account === "a" ? 50_000 : 40_000);
    const route: Route = {
      ...target,
      account,
      aliases: ["latest"],
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 2,
      restriction: null,
      observedAt: stale ? 1 : now,
      windows: [quota(account, opened, false), quota("pool", start, true)],
    };
    return [route, { ...route, model: "off", aliases: ["disabled"] }];
  });
};

export const replayStore = (options: RouterOptions) => {
  let state: State = {
    generation: 1,
    revision: 1,
    keyId: "synthetic",
    exclusions: [{ ...target, model: "off" }],
    active: [],
    pins: [],
    cooldowns: [],
    settled: [],
  };
  const lock = Semaphore.makeUnsafe(1);
  const inspect: ReturnType<typeof makeStore>["inspect"] = (work) =>
    guarded(Effect.suspend(() => work(state)).pipe(lock.withPermits(1)));
  const update: ReturnType<typeof makeStore>["update"] = (change) =>
    guarded(
      Effect.gen(function* commit() {
        const now = yield* Clock.currentTimeMillis;
        const [next, result] = yield* change(
          prune(state, now, options.maxAgeMs),
          now
        );
        state = next;
        return result;
      }).pipe(lock.withPermits(1))
    );
  return {
    initialize: Effect.succeed(undefined),
    current: Effect.sync(() => state),
    inspect,
    update,
  };
};

const totals = (): Totals => ({
  served: 0,
  denied: 0,
  throttled: 0,
  cached: 0,
  input: 0,
  waits: [],
});

interface Turn {
  readonly index: number;
  readonly team: string;
  readonly accounts: string[];
  waitMs: number;
  cached: number;
  refusal?: string;
  completedAt?: number;
}

const reset = (window: Window, state: State, turns: readonly Turn[]) => {
  assert.ok(window.resetAt !== null);
  const used = new Map<string, number>();
  for (const { team, accounts: attempts, completedAt } of turns) {
    if (
      completedAt !== undefined &&
      completedAt >= window.observedAt &&
      completedAt < window.resetAt &&
      (window.shared || attempts.at(-1) === window.bucket)
    ) {
      used.set(team, (used.get(team) ?? 0) + cost);
    }
  }
  // A hold spanning a reset can keep older debits in the router's
  // conservative adjustment. The provider bills only completed work.
  const unused = window.limit - [...used.values()].reduce((a, b) => a + b, 0);
  const available = spendable(
    target.provider,
    window,
    snapshot({ ...state, active: [] })
  );
  assert.ok(available <= unused && unused <= window.limit);
  return {
    bucket: window.bucket,
    resetMs: window.resetAt - start,
    unit: window.unit,
    limit: window.limit,
    usedByTeam: Object.fromEntries(used),
    unused,
  };
};

const run = (trace: readonly Arrival[], affinity: boolean) =>
  Effect.gen(function* simulate() {
    const options: RouterOptions = {
      pool: "synthetic",
      generation: 1,
      key: Redacted.make("offline synthetic comparison only"),
      maxQueue: 6,
      maxWaitMs: 32,
      maxAgeMs: 2 * minute,
      pinMs: 300_000,
      check: Effect.void,
      inventory: Clock.currentTimeMillis.pipe(
        Effect.map(inventory),
        Effect.delay(5)
      ),
    };
    const db = replayStore(options);
    const router = routerWithStore(options, db);
    const cache = new Map<string, number>();
    const teams = new Map<string, Totals>();
    const turns: Turn[] = [];
    const play = (arrival: Arrival, index: number) =>
      Effect.gen(function* submit() {
        const { team, caller, at, session } = arrival;
        yield* Effect.sleep(at);
        const stats = teams.get(team) ?? totals();
        teams.set(team, stats);
        const turn: Turn = { index, team, accounts: [], waitMs: 0, cached: 0 };
        turns.push(turn);
        const identity = JSON.stringify([team, caller]);
        const principal: Principal = {
          team,
          caller: identity,
          credential: identity,
          admin: false,
          expiresAt: start + 2 * minute,
          entitlements: [],
          maxConcurrent: 1,
        };
        let queuedAt = start + at;
        const request: Request = {
          principal,
          model: arrival.model ?? "latest",
          provider: target.provider,
          sessionId: affinity ? session : undefined,
          estimate: { tokens: 100 },
          verify: Effect.gen(function* dequeue() {
            const now = yield* Clock.currentTimeMillis;
            turn.waitMs += now - queuedAt;
            return principal;
          }),
        };
        const dispatch = ({ account }: Ticket) =>
          Effect.sync(() => {
            turn.accounts.push(account);
          });
        let decision = yield* Effect.result(router.admit(request, dispatch));
        if (
          Result.isSuccess(decision) &&
          decision.success.account === arrival.reject
        ) {
          stats.throttled += 1;
          queuedAt = yield* Clock.currentTimeMillis;
          decision = yield* Effect.result(
            router.retry(
              decision.success,
              { kind: "rejected", retryAfterSeconds: 1 },
              request,
              dispatch,
              Effect.void
            )
          );
        }
        if (
          Result.isFailure(decision) &&
          decision.failure.reason === "queue_full"
        ) {
          // Overflow and expiry both skip verification.
          turn.waitMs += (yield* Clock.currentTimeMillis) - queuedAt;
        }
        stats.waits.push(turn.waitMs);
        if (Result.isFailure(decision)) {
          turn.refusal = decision.failure.reason;
          stats.denied += 1;
          return;
        }
        const ticket = decision.success;
        const key = JSON.stringify([
          identity,
          session,
          ticket.provider,
          ticket.model,
          ticket.account,
        ]);
        const now = yield* Clock.currentTimeMillis;
        turn.cached =
          session !== undefined &&
          session.length > 0 &&
          (cache.get(key) ?? 0) > now
            ? reusable
            : 0;
        yield* Effect.sleep(durationMs);
        yield* router.finish(ticket, {
          kind: "completed",
          actual: { tokens: cost },
        });
        turn.completedAt = yield* Clock.currentTimeMillis;
        if (session !== undefined && session.length > 0) {
          cache.set(key, turn.completedAt + options.pinMs);
        }
        stats.served += 1;
        stats.cached += turn.cached;
        stats.input += input;
      });
    yield* TestClock.setTime(start);
    const fibers = [];
    for (const [index, arrival] of trace.entries()) {
      fibers.push(
        yield* Effect.forkChild(play(arrival, index), {
          startImmediately: true,
        })
      );
    }
    const lost = [];
    for (const opened of [start, start + minute]) {
      yield* TestClock.setTime(opened + minute - 1);
      const state = yield* db.current;
      for (const account of accounts) {
        lost.push(reset(quota(account, opened, false), state, turns));
      }
    }
    yield* Fiber.joinAll(fibers);
    const final = yield* db.current;
    assert.equal(final.active.length, 0);
    lost.push(reset(quota("pool", start, true), final, turns));
    return {
      teams: [...teams].map(([team, stats]) => ({
        team,
        ...summarize(stats),
        cachedInput: stats.cached,
        totalInput: stats.input,
      })),
      lost,
      turns,
    };
  }).pipe(
    // The dispatch and finish hooks need no SQL. Supply their service type
    // through the test layer so even an accidental engine call stays local.
    Effect.provide(
      Layer.merge(
        TestClock.layer(),
        sqlLayer().pipe(Layer.provide(testLayer()))
      )
    )
  );

export const compare = async (trace: readonly Arrival[] = arrivals) => {
  for (const { at } of trace) {
    assert.ok(Number.isSafeInteger(at) && at > 0 && at < 2 * minute - 1000);
  }
  return await Effect.runPromise(
    Effect.gen(function* comparePolicies() {
      const baseline = yield* run(trace, false);
      const pinned = yield* run(trace, true);
      return { baseline, pinned };
    })
  );
};

if (import.meta.main) {
  const { baseline, pinned } = await compare();
  const report = ({ teams, lost }: typeof baseline) => ({ teams, lost });
  process.stdout.write(
    `${JSON.stringify({ baseline: report(baseline), pinned: report(pinned) }, null, 2)}\n`
  );
}
