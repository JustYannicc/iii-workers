import { Worker } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { completedPauses } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Route } from "pool-routing";

import type { Costs } from "../routing/costs.ts";
import { digest } from "../routing/store.ts";
import { readAvailability } from "./availability-read.ts";
import type { TeamConfig } from "./config.ts";
import type { TeamAvailability } from "./writer-signals.ts";

interface Observation {
  readonly config: Parameters<typeof readAvailability>[0];
  readonly database: string;
  readonly token: Generation;
  readonly hasGrants: boolean;
  readonly routes: readonly Route[];
  readonly inventoryMs: number;
}

// A scheduled reader can join a request after a pause has already ended.
// Keep the source's starting counter and duration private to its result.
const timings = new WeakMap<
  readonly Route[],
  { readonly ms: number; readonly pauses: number | undefined }
>();
export const recordInventoryTime = (
  routes: readonly Route[],
  ms: number,
  pauses: number | undefined
) => {
  timings.set(routes, { ms, pauses });
};

// Like the quota sampler, keep all database work and synchronous decoding
// away from the writer. The private port accepts one observation from it.
export const serveAvailability = (port: MessagePort) => {
  port.once("message", (input: Observation) => {
    const session = managedSession(PgClient, 750, {
      url: Redacted.make(input.database),
      applicationName: "pool-availability",
      connectTimeout: 500,
      startupParameters: {
        default_transaction_read_only: "on",
        statement_timeout: "500",
        transaction_timeout: "750",
        lock_timeout: "100",
        idle_in_transaction_session_timeout: "500",
        row_security: "off",
      },
    });
    Effect.runFork(
      readAvailability(
        input.config,
        input.token,
        input.hasGrants,
        input.routes,
        input.inventoryMs
      ).pipe(
        Effect.provide(session),
        privateSql,
        Effect.matchCause({
          onFailure: () => {
            port.close();
          },
          onSuccess: (result) => {
            port.postMessage(result);
            port.close();
          },
        })
      )
    );
  });
};

// postMessage clones synchronously. Bound the decoded proxy shape before
// handing it to the observer, without imposing a new admission limit.
export const withinObservationBudget = (routes: readonly Route[]) => {
  let entries = 4096;
  let units = 256 * 1024;
  const fits = (value = "") => {
    units -= value.length;
    return units >= 0;
  };
  return (
    routes.length <= 512 &&
    routes.every((r) => {
      entries -= r.windows.length + r.aliases.length;
      return (
        entries >= 0 &&
        fits(r.account) &&
        fits(r.provider) &&
        fits(r.model) &&
        fits(r.quotaScope) &&
        r.aliases.every(fits) &&
        r.windows.every((w) => fits(w.bucket) && fits(w.timeZone)) &&
        (!r.restriction ||
          [
            r.restriction.organization,
            r.restriction.workspace,
            r.restriction.project,
            r.restriction.product,
            r.restriction.group,
          ].every(fits))
      );
    })
  );
};

// Schema.is validates known properties but retains extra JSON. Never clone
// the original objects into the observation thread.
export const observationRoute = (r: Route): Route => ({
  account: r.account,
  provider: r.provider,
  model: r.model,
  aliases: [...r.aliases],
  billing: r.billing,
  connected: r.connected,
  healthy: r.healthy,
  inactive: r.inactive,
  noSession: r.noSession,
  noWeek: r.noWeek,
  maxStreams: r.maxStreams,
  observedAt: r.observedAt,
  quotaScope: r.quotaScope,
  restriction: r.restriction && {
    organization: r.restriction.organization,
    workspace: r.restriction.workspace,
    project: r.restriction.project,
    product: r.restriction.product,
    group: r.restriction.group,
    expiresAt: r.restriction.expiresAt,
  },
  windows: r.windows.map((w) => ({
    bucket: w.bucket,
    unit: w.unit,
    kind: w.kind,
    limit: w.limit,
    remaining: w.remaining,
    cadence: w.cadence,
    timeZone: w.timeZone,
    periodMs: w.periodMs,
    resetAt: w.resetAt,
    observedAt: w.observedAt,
    shared: w.shared,
  })),
});

// Include startup, cancellation and connection close. Keep the single-flight
// slot until exit, even when the host is too busy to reap the thread on time.
export const assessInventory = (
  entry: URL,
  config: TeamConfig,
  token: Generation,
  hasGrants: boolean,
  costs?: Pick<Costs, "known">
) => {
  let active = false;
  return (routes: readonly Route[]) =>
    Effect.callback<TeamAvailability, "unverified">((resume) => {
      const start = performance.now();
      const timing = timings.get(routes);
      if (
        active ||
        !timing ||
        timing.pauses !== completedPauses(token) ||
        !withinObservationBudget(routes) ||
        config.inactiveAccounts.length > 512 ||
        config.inactiveAccounts.some((account) => account.length > 128) ||
        Redacted.value(config.database).length > 8192
      ) {
        resume(Effect.fail("unverified"));
        return;
      }
      const worker = new Worker(entry, {
        env: {},
        execArgv: [],
        workerData: "team-availability",
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
      active = true;
      let sample: TeamAvailability | undefined;
      let failed = false;
      worker.once("message", (result: TeamAvailability) => {
        sample = result;
      });
      worker.once("error", () => {
        failed = true;
      });
      worker.once("exit", (code) => {
        active = false;
        resume(
          code === 0 && !failed && sample && performance.now() - start < 1000
            ? Effect.succeed(sample)
            : Effect.fail("unverified")
        );
      });
      try {
        const { pool, routing, reserve, inactiveAccounts, maxAgeMs } = config;
        worker.postMessage(
          {
            config: {
              pool,
              reserve,
              inactiveAccounts,
              maxAgeMs,
              hasPauseCounter: timing.pauses !== undefined,
              ...(costs && { costs: costs.known(routes) }),
              keyId: `grants:v1:${digest({ pool, key: routing }, "key")}`,
            },
            database: Redacted.value(config.database),
            token: {
              pool: token.pool,
              owner: token.owner,
              generation: token.generation,
            },
            hasGrants,
            inventoryMs: timing.ms,
            routes: routes.map(observationRoute),
          } satisfies Observation,
          []
        );
      } catch {
        failed = true;
        void worker.terminate();
      }
      return Effect.sync(() => {
        // The exit event releases the slot. A delayed OS reap must never
        // extend the writer's wait or permit a second session.
        failed = true;
        void worker.terminate();
      });
    }).pipe(Effect.timeout(900));
};
