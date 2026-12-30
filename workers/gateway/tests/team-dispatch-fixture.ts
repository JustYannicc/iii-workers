import { randomUUID } from "node:crypto";

import { Effect, Layer, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";

import type { proxyClient } from "../src/proxy/client.ts";
import { routerWithStore, RoutingError } from "../src/routing/router.ts";
import type { Exclusion } from "../src/routing/types.ts";
import { authorization } from "../src/team/dispatch.ts";
import type { Refusal } from "../src/team/transport.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";

const now = 100_000;
export const route: Route = {
  account: "one",
  provider: "lab",
  model: "version",
  aliases: [],
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 1,
  restriction: null,
  observedAt: now,
  windows: [
    {
      bucket: "requests",
      unit: "requests",
      kind: "quota",
      shared: false,
      limit: 10,
      remaining: 10,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
    },
  ],
};

export interface Refused {
  readonly kind: "inventory" | "denial" | "throttle" | "same" | "paid";
  readonly database: ReturnType<typeof databaseInMemory>;
}

const run = async <A, E>(
  task: Effect.Effect<A, E, SqlClient.SqlClient>,
  signal: AbortSignal,
  environment: Layer.Layer<SqlClient.SqlClient>
) =>
  await Effect.runPromise(
    TestClock.setTime(now).pipe(
      Effect.andThen(task),
      Effect.provide(environment)
    ),
    { signal }
  );

export type Stop =
  | "before"
  | "authorize"
  | "admission"
  | "readiness"
  | "relay readiness"
  | "transaction"
  | "denied"
  | "failed"
  | "relay"
  | "inventory"
  | "catalog";

export const fixture = (
  stop?: Stop,
  refused?: Refused,
  controls?: {
    fresh: (calls: readonly (string | Refusal)[]) => boolean;
    completedPauses?: () => number;
    response?: () => Response;
    inventory?: () => readonly Route[];
    blocked?: () => readonly Exclusion[];
    /** How many requests of the one caller may wait or run at once. */
    concurrent?: number;
    beforeCheck?: () => Promise<void>;
    dispatch?: ReturnType<typeof proxyClient>["dispatch"];
    admissionCaller?: string;
    onVerify?: () => void;
    ownRefusal?: (credential: string) => void;
    asked?: () => (vain?: boolean) => void;
    onDecided?: () => void;
    onSettlement?: (owner: string | undefined) => void;
  }
) => {
  let stopped = stop === "before";
  // The models of refused requests, as the usage records would get them.
  const noted: (string | undefined)[] = [];
  const calls: (string | Refusal)[] = [];
  const record = async (step: string | Refusal) => {
    calls.push(step);
    if (step !== stop) {
      return;
    }
    const pending = Promise.withResolvers<undefined>();
    queueMicrotask(() => {
      stopped = true;
      calls.push("stop");
      pending.resolve(undefined);
    });
    await pending.promise;
  };

  const recordStep = (name: string) =>
    Effect.promise(async (): Promise<undefined> => {
      await record(name);
    });
  const environment = Layer.merge(
    TestClock.layer(),
    refused
      ? Layer.merge(sqlLayer(), refused.database.layer)
      : sqlLayer({ dialect: "postgres" })
  ).pipe(
    Layer.provide(
      testLayer({
        // The transaction is open, but the caller is still waiting for its id.
        intercept: ({ functionId }, proceed) =>
          functionId === "database::beginTransaction"
            ? proceed.pipe(Effect.tap(() => recordStep("transaction")))
            : proceed,
      })
    )
  );
  let admitted = false;
  const candidate =
    refused?.kind === "paid" ? meter(route, route.account, now) : route;
  const options = {
    pool: "test",
    grantExclusions: Effect.sync(() =>
      refused?.kind === "denial" ? [candidate] : (controls?.blocked?.() ?? [])
    ),
    generation: 1,
    check: Effect.void,
    key: Redacted.make(randomUUID()),
    maxQueue: controls?.concurrent ?? 1,
    maxWaitMs: 5000,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    ...(controls?.onDecided && { onDecided: controls.onDecided }),
    inventory: Effect.promise(async () => {
      await record(admitted ? "inventory" : "initial inventory");
      return controls?.inventory?.() ?? [candidate];
    }),
  };
  const store = replayStore(options);
  const router = routerWithStore(options, store);
  const checks = ["authorize", "admission", "relay", "readmission"];
  const authorize = authorization({
    ...(controls?.asked && { asked: controls.asked }),
    fresh: () => controls?.fresh(calls) ?? true,
    access: {
      verify: async () => {
        await record(checks.shift() ?? "extra verification");
        controls?.onVerify?.();
        return {
          caller: "one",
          credential: "credential",
          team: "team",
          maxConcurrent: controls?.concurrent ?? 1,
          admin: false,
          expiresAt: now + 60_000,
          entitlements: [],
        };
      },
    },
    restored: Effect.promise(async () => {
      await record(admitted ? "relay readiness" : "readiness");
      return true;
    }),
    check: recordStep("lease"),
    router: {
      ...router,
      admit: (input, begin, persistence) =>
        router.admit(
          input,
          (ticket, verified) =>
            begin(
              ticket,
              controls?.admissionCaller === undefined
                ? verified
                : { ...verified, caller: controls.admissionCaller }
            ),
          persistence
        ),
      discover: (...args) =>
        recordStep("catalog").pipe(Effect.andThen(router.discover(...args))),
      retry: (ticket, rejection, input, onDispatch, onFinish, ...rest) => {
        const [onSettled] = rest;
        if (controls) {
          calls.push("retry");
        }
        if (refused?.kind !== "same") {
          return router.retry(
            ticket,
            rejection,
            input,
            onDispatch,
            onFinish,
            ...rest
          );
        }
        // Simulate a selector returning the previous account despite its cooldown.
        return Effect.gen(function* sameAccount() {
          yield* router.finish(ticket, rejection, onFinish);
          if (onSettled) {
            yield* onSettled;
          }
          const next = { ...ticket, id: randomUUID(), attempt: 2 as const };
          yield* onDispatch(next, input.principal).pipe(
            Effect.mapError(
              () =>
                new RoutingError({ reason: "capacity", retryAfterSeconds: 1 })
            )
          );
          return next;
        });
      },
      checkDispatch: (...args) => {
        calls.push("checkDispatch");
        return Effect.promise(async () => {
          await controls?.beforeCheck?.();
        }).pipe(Effect.andThen(router.checkDispatch(...args)));
      },
      finish: (ticket, outcome, onFinish, persistence) => {
        calls.push(outcome.kind);
        return router.finish(ticket, outcome, onFinish, persistence);
      },
    },
    outbox: {
      begin: () =>
        Effect.sync((): undefined => {
          admitted = true;
          calls.push("begin");
        }),
      refuse: ({ denied, target }) =>
        Effect.sync(() => {
          calls.push(denied ? "denied" : "failed");
          noted.push(target === "no_model" ? target : target?.model);
        }),
      finish: (_id, status, _usage, stage, owner) =>
        Effect.gen(function* finish() {
          controls?.onSettlement?.(owner);
          const entry =
            stage === "reselecting" || stage === "retried" ? stage : status;
          if (refused) {
            const sql = Option.getOrThrow(
              yield* Effect.serviceOption(SqlClient.SqlClient)
            );
            yield* sql`INSERT INTO deliveries (entry) VALUES (${entry})`.pipe(
              privateSql
            );
          }
          return yield* recordStep(entry);
        }),
    },
    proxy: {
      ...(controls?.completedPauses && {
        completedPauses: controls.completedPauses,
      }),
      dispatch: async (...args) => {
        await record("proxy");
        if (controls?.dispatch) {
          return await controls.dispatch(...args);
        }
        if (controls?.response) {
          return controls.response();
        }
        if (refused?.kind === "throttle" || refused?.kind === "same") {
          return new Response(null, {
            status: 429,
            headers: { "retry-after": "7" },
          });
        }
        return Response.json({ usage: { input_tokens: 1, output_tokens: 2 } });
      },
    },
    reserve: { tokens: 10, micros: 10, basisPoints: 10 },
    ...(controls?.ownRefusal && { ownRefusal: controls.ownRefusal }),
    fault: (phase) =>
      stopped ? recordStep(phase) : Effect.die(new Error(phase)),
    stopped: () => stopped,
    run: async (task, signal) => await run(task, signal, environment),
  });
  return {
    noted,
    authorize,
    state: async () => await Effect.runPromise(store.current),
    calls,
    record,
    holds: async () => {
      const state = await Effect.runPromise(store.current);
      return state.active.length;
    },
  };
};
