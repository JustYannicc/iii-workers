import { Effect, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import {
  initializeAdminAuditInTransaction,
  recordAdminAudit,
} from "events/admin";
import {
  privateSql,
  PrivateSqlError,
  privateTransaction,
} from "iii-effect-adapters/private-sql";

import { initializeEnrollmentView, recordCounts } from "./enrollment.ts";
import { DeniedError } from "./error.ts";
import { digest } from "./keys.ts";
import type { State, Transaction } from "./keys.ts";
import type { Policy } from "./trust.ts";
import { writeTransaction } from "./write-transaction.ts";
import type { WritePurpose } from "./write-transaction.ts";

interface Snapshot {
  document: string;
  fingerprint: string;
  issuer: string;
}

export const stored = Schema.Struct({
  enrollmentDigest: Schema.optionalKey(Schema.Json),
  groups: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        externalId: Schema.optionalKey(Schema.String),
        displayName: Schema.String,
        members: Schema.mutable(Schema.Array(Schema.String)),
      })
    )
  ),
  users: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        externalId: Schema.String,
        userName: Schema.String,
        active: Schema.Boolean,
      })
    )
  ),
  revision: Schema.Int,
  counters: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        owner: Schema.String,
        minute: Schema.Int,
        count: Schema.Int,
      })
    )
  ),
  credentials: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        owner: Schema.String,
        digest: Schema.String,
        parent: Schema.NullOr(Schema.String),
        kind: Schema.Literals(["tools", "short", "session", "static", "admin"]),
        issued: Schema.Int,
        expiresAt: Schema.Int,
      })
    )
  ),
});
const prepare = (issuer: string) =>
  Effect.gen(function* createTables() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS access_directory (
    singleton boolean PRIMARY KEY CHECK(singleton), issuer text NOT NULL,fingerprint text NOT NULL, document text NOT NULL)`;
    yield* sql`CREATE TABLE IF NOT EXISTS access_enrollment (
    team text NOT NULL, at_ms bigint NOT NULL, enrolled integer NOT NULL CHECK(enrolled>=0),
    PRIMARY KEY (team,at_ms))`;
    yield* sql`CREATE TABLE IF NOT EXISTS access_audit (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at_ms bigint NOT NULL,
    actor text NOT NULL, action text NOT NULL, target text NOT NULL)`;
    yield* sql`CREATE INDEX IF NOT EXISTS access_enrollment_baseline
      ON access_audit(sequence DESC) WHERE action='enrollment.rebaseline'`;
    yield* initializeEnrollmentView;
    yield* initializeAdminAuditInTransaction;
    const empty: State = {
      groups: [],
      users: [],
      credentials: [],
      counters: [],
      revision: 0,
    };
    yield* sql`INSERT INTO access_directory VALUES (true,${issuer},'',${JSON.stringify(empty)}) ON CONFLICT DO NOTHING`;
  });

export type Fence = Effect.Effect<void, unknown, SqlClient.SqlClient>;
export type Purpose = WritePurpose | "read";

const missingUpdate = (purpose: Purpose) =>
  purpose === "read"
    ? new DeniedError(500, "outcome_unknown")
    : new DeniedError(503, "unavailable");

const transaction = <A>(
  purpose: Purpose,
  writing: () => boolean,
  body: Effect.Effect<A, unknown, SqlClient.SqlClient>
) => {
  if (purpose !== "read") {
    return writeTransaction(body, purpose);
  }
  // Startup and reads (including verification) keep their original handling
  // of incidental writes such as expiry cleanup.
  return privateTransaction(body).pipe(
    Effect.timeout("8 seconds"),
    Effect.mapError((failure) => {
      if (failure instanceof DeniedError) {
        return failure;
      }
      if (
        writing() &&
        !(
          failure instanceof PrivateSqlError &&
          failure.outcome === "rolled_back"
        )
      ) {
        return new DeniedError(500, "outcome_unknown");
      }
      return new DeniedError(503, "unavailable");
    })
  );
};

/** `look` stands in for `fence` in the readiness check, which authorizes nothing. */
export const store = (policy: Policy, fence: Fence, look: Fence = fence) => {
  const fingerprint = digest(JSON.stringify(policy));
  // Track only our own row writes while holding its lock. A different writer,
  // a restore or a database restart invalidates all earlier witness evidence.
  // Our own update counts only once a later read sees it: a row version names
  // the transaction that wrote it, so only a committed write of ours can show
  // up. A rollback leaves the row, and the history, as they were.
  let expectedRow: string | undefined;
  let writtenRow: string | undefined;
  let directoryInstance = {};
  // Keep probes off the credential write lock. Allow one database probe at a
  // time, including the engine status read, and bound time in the queue too.
  const gate = Semaphore.makeUnsafe(1);
  const ready = Effect.gen(function* probe() {
    const sql = yield* SqlClient.SqlClient;
    const [row] =
      yield* sql<Snapshot>`SELECT document,issuer,fingerprint FROM access_directory WHERE singleton`;
    if (
      !row ||
      row.issuer !== policy.issuer ||
      row.fingerprint !== fingerprint
    ) {
      return false;
    }
    yield* Schema.decodeUnknownEffect(Schema.fromJsonString(stored))(
      row.document
    ).pipe(Effect.mapError(() => new DeniedError(503, "unavailable")));
    yield* look;
    return true;
  }).pipe(
    gate.withPermits(1),
    privateSql,
    Effect.timeout("750 millis"),
    Effect.catchCause(() => Effect.succeed(false))
  );
  // A single row is the serialization point for a small directory. A membership edit,
  // revocation, count change and audit cannot be observed separately, even across processes.
  const run = <A>(
    body: (tx: Transaction) => A,
    initialize: boolean,
    purpose: Purpose
  ) =>
    Effect.gen(function* execute() {
      const sql = yield* SqlClient.SqlClient;
      let writing = initialize;
      return yield* transaction(
        purpose,
        () => writing,
        Effect.gen(function* locked() {
          yield* fence;
          if (initialize) {
            yield* prepare(policy.issuer);
          }
          // The version is read behind the lock, in the same round trip.
          const [[row], [clock]] = yield* sql.batch([
            sql<Snapshot>`SELECT document,issuer,fingerprint FROM access_directory WHERE singleton FOR UPDATE`,
            sql<{
              now: number;
              version: string;
            }>`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now,
            (pg_postmaster_start_time(),tableoid,xmin)::text AS version
            FROM access_directory WHERE singleton`,
          ]);
          if (
            !row ||
            row.issuer !== policy.issuer ||
            (row.fingerprint !== fingerprint && !initialize)
          ) {
            return yield* Effect.fail(new DeniedError(503));
          }
          if (!clock || !Schema.is(Schema.NonEmptyString)(clock.version)) {
            return yield* Effect.fail(new DeniedError(503));
          }
          const { enrollmentDigest: expectedDigest, ...state } =
            yield* Schema.decodeUnknownEffect(Schema.fromJsonString(stored))(
              row.document
            ).pipe(
              // A schema failure can contain the entire directory.
              Effect.mapError(() => new DeniedError(503, "unavailable"))
            );
          if (clock.version !== expectedRow && clock.version !== writtenRow) {
            directoryInstance = {};
          }
          expectedRow = clock.version;
          const tx: Transaction = {
            policy,
            state,
            now: clock.now,
            audit: [],
            directoryInstance,
          };
          if (row.fingerprint !== fingerprint) {
            if (row.fingerprint !== "") {
              state.credentials = [];
              state.revision += 1;
            }
            tx.audit.push({
              actor: "system",
              action: "policy",
              target: fingerprint,
            });
          }
          state.credentials = state.credentials.filter(
            (item) => item.expiresAt > tx.now
          );
          const { revision } = state;
          const result = yield* Effect.try({
            try: () => body(tx),
            catch: (error) =>
              error instanceof DeniedError
                ? error
                : new DeniedError(400, "invalid_request"),
          });
          const enrollmentDigest =
            initialize || revision !== state.revision
              ? yield* recordCounts(tx, expectedDigest)
              : expectedDigest;
          const document = JSON.stringify({ ...state, enrollmentDigest });
          if (document !== row.document || row.fingerprint !== fingerprint) {
            writing = true;
            const [updated] = yield* sql<{
              version: string;
            }>`UPDATE access_directory
              SET document=${document}, fingerprint=${fingerprint} WHERE singleton
              RETURNING (pg_postmaster_start_time(),tableoid,xmin)::text AS version`;
            if (
              !updated ||
              !Schema.is(Schema.NonEmptyString)(updated.version)
            ) {
              return yield* Effect.fail(missingUpdate(purpose));
            }
            writtenRow = updated.version;
          }
          for (const { actor, action, target } of tx.audit) {
            writing = true;
            yield* sql`INSERT INTO access_audit (at_ms,actor,action,target) VALUES (${tx.now}::bigint,${actor},${action},${target})`;
            if (action === "revoke") {
              yield* recordAdminAudit({
                operation: "key.revoke",
                outcome: "applied",
              });
            }
          }
          yield* fence;
          return result;
        })
      );
    });
  return {
    ready,
    initialize: run(() => true, true, "read"),
    transact: <A>(body: (tx: Transaction) => A, purpose: Purpose = "write") =>
      run(body, false, purpose),
  };
};
export type Store = ReturnType<typeof store>;
