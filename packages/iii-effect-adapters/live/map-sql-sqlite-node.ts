// Proof on the engine in III_URL: `@effect/sql-sqlite-node` used directly inside a served worker.
// A function keeps a counter in a SQLite file of its own (a temp file, removed at the end), called
// through the engine, concurrently. Needs no `database` worker; leaves nothing on the engine.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { SqliteClient } from "@effect/sql-sqlite-node";
import { Effect, Exit, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer as worker,
  serve,
} from "iii-effect";

const NAME = `effx-sql-${process.pid}`;
const folder = mkdtempSync(path.join(tmpdir(), "effx-sql-sqlite-node-"));
const filename = path.join(folder, "tally.db");
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const tally = defineFunction({
  description: "Adds one to a named counter in the worker's own SQLite file.",
  id: `${NAME}::tally`,
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ value: Schema.Int }),
});

const tallyLive = implement(tally, ({ name }) =>
  Effect.gen(function* tallyHandler() {
    const log = yield* EvlogLogger;
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      value: number;
    }>`INSERT INTO counters (name, value) VALUES (${name}, 1) ON CONFLICT (name) DO UPDATE SET value = value + 1 RETURNING value`;
    log.set({ tally: { name, value: row?.value } });
    return { value: row?.value ?? 0 };
  }).pipe(Effect.orDie)
);

const migrate = Layer.effectDiscard(
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) =>
      sql`CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)`
  )
);

const live = serve(tallyLive).pipe(
  Layer.provide(migrate),
  Layer.provideMerge(SqliteClient.layer({ filename })),
  Layer.provideMerge(
    worker({
      description: "Live check of @effect/sql-sqlite-node inside a worker.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

const main = Effect.gen(function* main() {
  const values = yield* Effect.forEach(
    Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? "a" : "b")),
    (name) => call(tally, { name }),
    { concurrency: "unbounded" }
  );
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    name: string;
    value: number;
  }>`SELECT name, value FROM counters ORDER BY name`;
  check(
    "20 concurrent calls through the engine, each one write to the worker's own file",
    values.length === 20 &&
      JSON.stringify(rows) ===
        '[{"name":"a","value":10},{"name":"b","value":10}]',
    JSON.stringify(rows)
  );
});

const exit = await Effect.runPromiseExit(main.pipe(Effect.provide(live)));
rmSync(folder, { force: true, recursive: true });
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
