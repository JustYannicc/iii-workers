import { Effect } from "effect";
import { SqlClient } from "effect/sql";

// One database serves one pool. Keep this optional observation separate
// from the durable usage claim and from the lease's lock-only grants.
export const installSamplingMode = Effect.gen(function* grantMode() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS public.pool_sampling_mode (
    pool text PRIMARY KEY, owner text NOT NULL, generation bigint NOT NULL CHECK (generation > 0),
    mode text NOT NULL CHECK (mode IN ('off','snapshot_only','expected')),
    since_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp()) * 1000),
    singleton boolean NOT NULL UNIQUE DEFAULT true CHECK (singleton)
  )`;
  yield* sql`GRANT SELECT(pool, owner, generation, mode),
    INSERT(pool, owner, generation, mode), UPDATE(owner, generation, mode, since_ms)
    ON public.pool_sampling_mode TO pool_writer`;
  yield* sql`CREATE OR REPLACE VIEW pool_watch.pool_sampling_mode AS
    SELECT pool, owner, generation, mode, since_ms FROM public.pool_sampling_mode`;
  yield* sql`GRANT SELECT ON pool_watch.pool_sampling_mode TO pool_watch`;
});
