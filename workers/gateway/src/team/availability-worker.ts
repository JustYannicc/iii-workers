import { Worker } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Route } from "pool-routing";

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
}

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
        input.routes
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

// Include startup, cancellation and connection close. Keep the single-flight
// slot until exit, even when the host is too busy to reap the thread on time.
export const assessInventory = (
  entry: URL,
  config: TeamConfig,
  token: Generation,
  hasGrants: boolean
) => {
  let active = false;
  return (routes: readonly Route[]) =>
    Effect.callback<TeamAvailability, "unverified">((resume) => {
      const start = performance.now();
      if (
        active ||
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
              keyId: `grants:v1:${digest({ pool, key: routing }, "key")}`,
            },
            database: Redacted.value(config.database),
            token: {
              pool: token.pool,
              owner: token.owner,
              generation: token.generation,
            },
            hasGrants,
            routes,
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
