import { PgClient } from "@effect/sql-pg";
import { Effect, Option, Schedule } from "effect";
import type { Context } from "effect";
import { SqlClient } from "effect/sql";
import { deliverAdminAudit } from "events/admin";
import type { IIIWorker } from "iii-effect";
import { check, heldFor, LeaseLost } from "iii-effect-adapters/generation";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";
import { privateSql } from "iii-effect-adapters/private-sql";

import { monitorAudit } from "./audit-health.ts";
import type { ManagedService } from "./managed-service.ts";

type Owner = Pick<Parameters<ManagedService>[0], "fresh" | "token">;
type Config = Parameters<ManagedService>[1];

// Claims and receipts hold the lease through commit. The log call is outside
// both transactions. Leave room for its two-second deadline and recheck the
// local drain flag after the database answers.
export const deliverOne = (owner: Owner) =>
  deliverAdminAudit(
    Effect.gen(function* guard() {
      if (!owner.fresh()) {
        return yield* new LeaseLost();
      }
      const sql = yield* SqlClient.SqlClient;
      const transaction = yield* Effect.serviceOption(sql.transactionService);
      if (Option.isSome(transaction)) {
        yield* check(owner.token);
      } else {
        // Count from before the query so a late reply cannot extend the lease.
        const deadline = performance.now() + 500;
        yield* heldFor(owner.token, 2500).pipe(Effect.timeout(500));
        if (performance.now() >= deadline) {
          return yield* new LeaseLost();
        }
      }
      if (!owner.fresh()) {
        return yield* new LeaseLost();
      }
    })
  ).pipe(privateSql);

// Each loop owns one connection. Neither uses the request gate's readiness
// probe or borrows the heartbeat's pool. A blocked send cannot stall sampling.
const independently =
  (config: Config, applicationName: string) =>
  <A, E>(loop: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    loop.pipe(
      Effect.provide(
        PgClient.layer({
          ...postgresTransport(config.database, 1500),
          idleTimeout: 1000,
          applicationName,
          maxConnections: 1,
          connectTimeout: 750,
          acquireTimeout: 1000,
          startupParameters: {
            lock_timeout: "100ms",
            statement_timeout: "750ms",
            idle_in_transaction_session_timeout: "1s",
          },
        })
      ),
      privateSql,
      Effect.retry({ schedule: Schedule.spaced(5000) })
    );

export const auditService =
  (engine: Context.Context<IIIWorker>): ManagedService =>
  (owner, config) =>
    Effect.all(
      [
        deliverOne(owner).pipe(
          Effect.provide(engine),
          Effect.timeout(6000),
          Effect.ignore,
          Effect.andThen(Effect.sleep(250)),
          Effect.forever,
          independently(config, "pools-audit-delivery")
        ),
        monitorAudit(owner.token, config.auditHealth).pipe(
          independently(config, "pools-audit-health")
        ),
      ],
      { concurrency: "unbounded", discard: true }
    ).pipe(Effect.ignoreCause);
