import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  check,
  fenced,
  heldFor,
  withConfirmation,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { privateSql } from "iii-effect-adapters/private-sql";
import { initialize } from "watch/collector";

import { journalExclusions } from "../proxy/account-audit.ts";
import { proxyClient, SnapshotUnavailableError } from "../proxy/client.ts";
import { routerWithStore } from "../routing/router.ts";
import { makeStore } from "../routing/store.ts";
import { sampleCheckedQuota } from "./checked-quota-sampling.ts";
import type { TeamConfig } from "./config.ts";
import {
  agrees,
  inventoryState,
  proxyInventoryBytes,
  readInventory,
  withoutMisfits,
} from "./operator-inventory.ts";
import { matchesInventory } from "./readiness.ts";
import { withRenewalEvidence } from "./renewal-holds.ts";
import type { RenewalHolds } from "./renewal-holds.ts";

type QuotaConfirmation = BigInt64Array<SharedArrayBuffer>;

export const confirmationCurrent = (confirmation?: QuotaConfirmation) => {
  if (confirmation === undefined) {
    return true;
  }
  try {
    return Atomics.load(confirmation, 0) > process.hrtime.bigint();
  } catch {
    return false;
  }
};

export const quotaInput = (
  config: TeamConfig,
  token: Generation,
  confirmation?: QuotaConfirmation
) => ({
  token,
  ...(confirmation !== undefined && { confirmation }),
  pool: config.pool,
  slots: config.slots,
  proxySocket: config.proxySocket,
  maxAgeMs: config.maxAgeMs,
  maxQueue: config.maxQueue,
  maxWaitMs: config.maxWaitMs,
  pinMs: config.pinMs,
  databaseFile: config.samplerDatabaseFile,
  key: Redacted.value(config.routing),
  credentials: Redacted.value(config.credentials),
  file: config.expectedInventoryFile,
});

export type QuotaInput = ReturnType<typeof quotaInput>;
export const quotaSignals = [
  "current",
  "expires_soon",
  "expired",
  "not_yet_valid",
  "invalid",
  "waiting",
  "sampling",
  "snapshot_not_ready",
  "snapshot_disabled_or_unavailable",
  "lease_short",
  "schema_invalid",
  "history_unavailable",
  "capture_unconfirmed",
  "inventory_unavailable",
  "database_unavailable",
  "database_mismatch",
  "quota_policy_permission_denied",
  "quota_policy_authorized",
  "recorded",
] as const;
export type QuotaSignal = (typeof quotaSignals)[number];

export const quotaSession = (database: string) =>
  // A reconnect must repeat the two-login check before it can write.
  managedSession(PgClient, 3500, {
    url: Redacted.make(database),
    applicationName: "pools-quota",
    connectTimeout: 1000,
    startupParameters: {
      statement_timeout: "750",
      default_transaction_isolation: "read committed",
      transaction_timeout: "3000",
      idle_in_transaction_session_timeout: "1000",
      row_security: "off",
    },
  });

// Watch and Access have views in separate schemas. Only visible relations,
// including any temporary ones, can shadow the sampler's tables.
const schemaReady = Effect.gen(function* checkSchema() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ ok: boolean }>`SELECT
    current_schema() = 'public'
    AND current_schemas(false) = ARRAY['public']::name[]
    AND current_setting('transaction_isolation') = 'read committed'
    AND current_setting('statement_timeout') = '750ms'
    AND current_setting('row_security') = 'off'
    AND (SELECT count(*) = 3 FROM pg_catalog.pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
      AND relname IN ('pool_leases','gateway_policy_audit','gateway_route_state'))
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_class
      WHERE relname IN ('pool_leases','gateway_policy_audit','gateway_route_state',
        'watch_alias_scope','watch_readings')
      AND (relnamespace <> 'public'::regnamespace OR relkind <> 'r')
      AND pg_catalog.pg_table_is_visible(oid)) AS ok`;
  return row?.ok === true;
});

export const initializeQuota = (token: Generation) =>
  fenced(token, initialize).pipe(privateSql);

export const snapshotState = (failures: number) =>
  failures >= 3 ? "snapshot_disabled_or_unavailable" : "snapshot_not_ready";

export const quotaTick = (
  input: QuotaInput,
  signal: (state: QuotaSignal) => void,
  renewals: Effect.Effect<RenewalHolds>
) => {
  const { token, slots, pool, maxAgeMs, maxQueue, maxWaitMs, pinMs } = input;
  const fresh = () => confirmationCurrent(input.confirmation);
  const proxy = proxyClient(input.proxySocket, input.credentials, slots, fresh);
  let failures = 0;
  const readSnapshot = Effect.tryPromise({
    try: async (abort) => await proxy.snapshot(abort, proxyInventoryBytes),
    catch: (error) =>
      error instanceof SnapshotUnavailableError
        ? ("not_ready" as const)
        : ("unavailable" as const),
  }).pipe(Effect.timeout(21_000));
  // All managed routers carry the journal verifier, including those
  // without a grant store. quotaView never consults admission feeds.
  const options = {
    pool,
    generation: token.generation,
    check: check(token),
    grantExclusions: journalExclusions(token),
    inactiveAccounts: slots.filter((s) => s.inactive).map((s) => s.account),
    key: Redacted.make(input.key),
    inventory: Effect.fail("sampling only" as const),
    maxQueue,
    maxWaitMs,
    pinMs,
    maxAgeMs,
  };
  const store = makeStore(options);
  const router = routerWithStore(options, store);
  return Effect.gen(function* sampleMinute() {
    const previous = failures;
    failures = 0;
    const declaration = yield* readInventory(input.file ?? "");
    const state = inventoryState(declaration, yield* Clock.currentTimeMillis);
    signal(state);
    if (!(yield* schemaReady)) {
      signal("schema_invalid");
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    const history =
      yield* sql`SELECT proof FROM watch_readings WHERE false`.pipe(
        Effect.andThen(sql`SELECT pin FROM watch_alias_scope WHERE id=1`),
        Effect.map((rows) => rows.length === 1),
        Effect.orElseSucceed(() => false)
      );
    if (!history) {
      signal("history_unavailable");
      return;
    }
    if (yield* Effect.isFailure(heldFor(token, 5000))) {
      signal("lease_short");
      return;
    }
    const started = yield* Clock.currentTimeMillis;
    // The checked sampler reads after pinning policy. Share exactly this
    // round within the tick, never between minutes or with admissions.
    let misfits = 0;
    const round = yield* Effect.cached(
      readSnapshot.pipe(
        Effect.map((reply) => {
          if (!declaration) {
            return reply;
          }
          const fitting = withoutMisfits(declaration, reply);
          ({ misfits } = fitting);
          return fitting;
        }),
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error === "not_ready") {
              failures = Math.min(3, previous + 1);
              signal(snapshotState(failures));
            }
          })
        )
      )
    );

    yield* sampleCheckedQuota(
      token,
      {
        config: { pool, slots, maxAgeMs },
        router,
        current: store.current,
        operatorInventory: true,
        declaration: Effect.succeed(declaration),
        inventory: round.pipe(
          Effect.filterOrFail(
            ({ inventory, capabilities }) =>
              declaration !== undefined &&
              matchesInventory(slots, inventory, false) &&
              agrees(declaration, inventory, capabilities),
            () => "mismatch" as const
          ),
          Effect.map((reply) => reply.inventory)
        ),
        capabilities: round.pipe(
          Effect.flatMap((reply) =>
            withRenewalEvidence(slots, reply.capabilities, renewals)
          )
        ),
      },
      "regular",
      signal
    );
    const [last] = yield* sql<{ failed: boolean }>`SELECT
      (payload::jsonb->>'unavailable') IS NOT DISTINCT FROM 'true' AS failed
      FROM watch_readings WHERE at_ms >= ${started}::bigint
      AND (payload::jsonb->>'regular') = 'true' ORDER BY at_ms ASC LIMIT 1`;
    if (!last) {
      signal("capture_unconfirmed");
      return;
    }
    if (failures > 0) {
      return;
    }
    // One account's changed limits need a new declaration all the same.
    signal(last.failed || misfits > 0 ? "inventory_unavailable" : "recorded");
  }).pipe(
    privateSql,
    Effect.catch(() =>
      Effect.gen(function* checkConnection() {
        signal("capture_unconfirmed");
        // Never retry the write. A dead session needs a new thread.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`SELECT 1`;
      })
    )
  );
};

const minute = 60_000;
export const nextCapture = (now: number) =>
  Math.floor((now - 1000) / minute) * minute + minute + 1000;

// Start at second one, including in the last minute of each quarter.
// Skip elapsed slots, even after an uncertain write or a clock correction.
export const everyMinute = <E, R>(
  tick: Effect.Effect<void, E, R>,
  phase: (state: "waiting" | "sampling") => void,
  confirmed: () => boolean = () => true
) =>
  Effect.gen(function* schedule() {
    let last = 0;
    let at = yield* Clock.currentTimeMillis;
    while (true) {
      let due = nextCapture(Math.max(at, last));
      // A timer can end just before the clock reaches its second. The same
      // start stays due, unless the clock was set back by more than a minute.
      while (at < due) {
        // Told before every sleep: whoever watches the thread allows each 90 s.
        phase("waiting");
        yield* Effect.sleep(due - at);
        at = yield* Clock.currentTimeMillis;
        if (due - at > minute) {
          due = nextCapture(Math.max(at, last));
        }
      }
      if (at < due + 5000) {
        last = due;
        if (confirmed()) {
          phase("sampling");
          yield* tick;
        }
        at = yield* Clock.currentTimeMillis;
      }
    }
  });

export const scheduledQuota = (
  input: QuotaInput,
  signal: (state: QuotaSignal) => void,
  database: Redacted.Redacted,
  sameDatabase: Effect.Effect<boolean, never, SqlClient.SqlClient>,
  renewals: Effect.Effect<RenewalHolds>
) =>
  Effect.gen(function* startQuota() {
    const fresh = () => confirmationCurrent(input.confirmation);
    const token =
      input.confirmation === undefined
        ? input.token
        : withConfirmation(input.token, {
            fresh,
            wait: Effect.sync(fresh),
            fault: Effect.void,
          });
    const samplingInput = { ...input, token };
    if (!(yield* sameDatabase)) {
      signal("database_mismatch");
      return;
    }
    if (input.pool !== token.pool || process.env.POOL_NAME !== input.pool) {
      signal("schema_invalid");
      return;
    }
    if (!(yield* schemaReady)) {
      signal("schema_invalid");
      return;
    }
    const initialized = yield* Effect.result(initializeQuota(token));
    if (initialized._tag === "Failure") {
      if (fresh()) {
        signal("history_unavailable");
      }
      return;
    }
    return yield* everyMinute(
      quotaTick(samplingInput, signal, renewals),
      signal,
      fresh
    );
  }).pipe(
    Effect.provide(quotaSession(Redacted.value(database)), { local: true }),
    privateSql,
    Effect.catch(() =>
      Effect.sync(() => {
        signal("database_unavailable");
      })
    )
  );
