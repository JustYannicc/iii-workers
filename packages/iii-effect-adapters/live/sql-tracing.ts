// Run on a scratch engine with database and tracing enabled. Only a SELECT is issued.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Layer, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { call, defineFunction, layer as worker } from "iii-effect";

import { layer } from "../src/sql-client.ts";

const tree = defineFunction({
  description: "The span tree of one trace.",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Struct({ roots: Schema.Array(Schema.Json) }),
});

const read = Effect.gen(function* read() {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql`SELECT 'statement_marker' AS literal, ${"parameter_marker"} AS bound`;
  assert.equal(row?.literal, "statement_marker");
  assert.equal(row?.bound, "parameter_marker");
  return (yield* Effect.currentSpan).traceId;
}).pipe(Effect.withSpan("sql-tracing"));

const proof = Effect.gen(function* proof() {
  const traceId = yield* read;
  const stored = yield* call(tree, { trace_id: traceId }).pipe(
    Effect.map(({ roots }) => JSON.stringify(roots)),
    Effect.filterOrFail((text) => text.includes("effect.sql.method")),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30 })
  );
  assert.ok(stored.includes("db.system.name"));
  assert.ok(!stored.includes("db.query.text"));
  assert.ok(!stored.includes("statement_marker"));
  assert.ok(!stored.includes("parameter_marker"));
});

const live = layer().pipe(
  Layer.provideMerge(
    worker({
      description: "Checks the SQL attributes stored in a trace.",
      name: `sql-tracing-${process.pid}`,
      version: "0.0.0-live",
    })
  )
);

await Effect.runPromise(proof.pipe(Effect.provide(live)));
console.log(
  "ok    stored SQL span keeps the method and database system without query text or values"
);
