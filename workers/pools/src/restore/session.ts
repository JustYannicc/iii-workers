import { Data, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const logins = {
  pool_owner: count,
  pool_writer: count,
  pool_access: count,
  pool_watch: count,
  pool_ledger: count,
  pool_tools: count,
  pool_sampler: count,
};
const observation = Schema.Struct({
  sessions: count,
  ...logins,
  prepared: count,
  now: count,
});
const observed = Schema.is(observation);

export class IsolationHold extends Data.TaggedError("IsolationHold")<{
  phase: "before" | "after";
  counts: typeof observation.Type;
}> {
  line() {
    const { sessions, prepared } = this.counts;
    const fields = [`isolation ${this.phase}`, `sessions=${sessions}`];
    let other = sessions;
    for (const role of Struct.keys(logins)) {
      fields.push(`${role}=${this.counts[role]}`);
      other -= this.counts[role];
    }
    fields.push(`other=${other}`, `prepared=${prepared}`);
    return fields.join(" ");
  }
}

// Count even backends without a visible login. Never fetch session details.
export const isolated = (phase: "before" | "after") =>
  Effect.gen(function* checkIsolation() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SELECT pg_stat_clear_snapshot()`;
    const [row] = yield* sql`SELECT
      count(*)::int AS sessions,
      count(*) FILTER (WHERE usename='pool_owner')::int AS pool_owner,
      count(*) FILTER (WHERE usename='pool_writer')::int AS pool_writer,
      count(*) FILTER (WHERE usename='pool_access')::int AS pool_access,
      count(*) FILTER (WHERE usename='pool_watch')::int AS pool_watch,
      count(*) FILTER (WHERE usename='pool_ledger')::int AS pool_ledger,
      count(*) FILTER (WHERE usename='pool_tools')::int AS pool_tools,
      count(*) FILTER (WHERE usename='pool_sampler')::int AS pool_sampler,
      (SELECT count(*)::int FROM pg_prepared_xacts WHERE database=current_database()) AS prepared,
      floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now
      FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`;
    if (!observed(row)) {
      return yield* Effect.fail("database_read_failed");
    }
    if (row.sessions || row.prepared) {
      return yield* Effect.fail(new IsolationHold({ phase, counts: row }));
    }
    return row.now;
  });
