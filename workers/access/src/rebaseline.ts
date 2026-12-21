// Operator setup only. Never run as part of Access initialization.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";

import { baseline, history } from "./enrollment.ts";
import { counts, digest, verify } from "./keys.ts";
import type { Transaction } from "./keys.ts";
import { stored } from "./store.ts";
import type { Policy } from "./trust.ts";

const administrator = (tx: Transaction, session: string) => {
  const hash = digest(session);
  const matches = tx.state.credentials.filter((key) => key.digest === hash);
  const [key] = matches;
  if (matches.length !== 1 || !key) {
    return;
  }
  try {
    const principal = verify(tx, session, "session");
    return {
      actor: key.owner,
      allowed:
        principal.admin &&
        key.issued <= tx.now &&
        key.expiresAt === principal.expiresAt &&
        key.parent === null,
    };
  } catch {
    // The credential can still identify an expired or disabled account.
    return { actor: key.owner, allowed: false };
  }
};

// The setup command owns the transaction. Take locks in Access order.
// A refusal audit must commit, so a known refusal is a result, not an
// exception that would roll back the transaction.
export const rebaseline = (pool: string, policy: Policy, session: string) =>
  Effect.gen(function* recoverEnrollment() {
    const sql = yield* SqlClient.SqlClient;
    const [role] = yield* sql<{ ok: boolean }>`SELECT current_user='pool_access'
      AND session_user=current_user AND current_schema()='pool_access' AS ok`;
    if (role?.ok !== true) {
      return yield* Effect.fail("role");
    }
    yield* sql`SET LOCAL search_path=pg_catalog,pool_access`;
    const leases = yield* sql<{
      pool: string;
      owner: string;
      generation: number;
      active: boolean;
    }>`
      SELECT pool,owner,generation::float8 AS generation,expires_at>clock_timestamp() AS active
      FROM pool_leases FOR SHARE`;
    const [lease] = leases;
    if (leases.length !== 1 || lease?.active !== true) {
      return yield* Effect.fail("lease");
    }
    const [row] = yield* sql<{
      document: string;
      issuer: string;
      fingerprint: string;
    }>`
      SELECT document,issuer,fingerprint FROM access_directory WHERE singleton FOR UPDATE`;
    if (!row) {
      return yield* Effect.fail("directory");
    }
    const { enrollmentDigest, ...state } = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(stored)
    )(row.document, { onExcessProperty: "error" }).pipe(
      Effect.mapError(() => "directory")
    );
    yield* sql`LOCK TABLE access_enrollment IN SHARE ROW EXCLUSIVE MODE`;
    const [clock] = yield* sql<{ now: number; latest: number | null }>`SELECT
      floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now,
      (SELECT max(at_ms)::float8 FROM access_enrollment) AS latest`;
    if (!clock) {
      return yield* Effect.fail("clock");
    }
    const { now, latest } = clock;
    const person = administrator({ policy, state, now, audit: [] }, session);
    if (!person) {
      return "denied" as const;
    }
    yield* check(lease);
    if (
      !person.allowed ||
      row.issuer !== policy.issuer ||
      row.fingerprint !== digest(JSON.stringify(policy)) ||
      lease.pool !== pool
    ) {
      yield* sql`INSERT INTO access_audit (at_ms,actor,action,target)
        VALUES (${now}::bigint,${person.actor},'enrollment.refused','rebaseline')`;
      return "denied" as const;
    }
    // Legacy history has an explicit marker. Lost changes can instead
    // leave a mismatched digest or a null written by a later revision.
    if (enrollmentDigest === (yield* history)) {
      return "verified" as const;
    }
    // Never let a future or simultaneous legacy row override fresh counts.
    if (latest !== null && latest >= now) {
      return yield* Effect.fail("clock");
    }
    const current = counts(state, policy);
    if (!current.size) {
      return yield* Effect.fail("mapping");
    }
    for (const [team, count] of current) {
      yield* sql`INSERT INTO access_enrollment VALUES (${team},${now}::bigint,${count})`;
    }
    yield* sql`INSERT INTO access_audit (at_ms,actor,action,target)
      VALUES (${now}::bigint,${person.actor},'enrollment.rebaseline','usage')`;
    const [recorded] = yield* sql<{ at: number }>`
      SELECT ${baseline(sql)}::float8 AS at`;
    if (recorded?.at !== now) {
      return yield* Effect.fail("audit");
    }
    const next = yield* history;
    yield* sql`UPDATE access_directory SET document=${JSON.stringify({ ...state, enrollmentDigest: next })} WHERE singleton`;
    yield* check(lease);
    return "complete" as const;
  });
