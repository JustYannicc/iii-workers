import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { Effect, Schema } from "effect";
import { testLayer } from "iii-effect";
import type { Generation } from "iii-effect-adapters/generation";

import { deliverOne } from "../../gateway/src/team/audit-delivery.ts";
import {
  auditReading,
  auditTransitions,
} from "../../gateway/src/team/audit-health.ts";
import type { prepare } from "./setup-logins.ts";

export const checkAuditGrants = async (
  { query, run }: Awaited<ReturnType<typeof prepare>>,
  token: Generation,
  dir: string
) => {
  const file = path.join(dir, "audit.json");
  const report = auditTransitions(auditReading(token), file);
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ checkedAt: Schema.Int, healthy: Schema.Boolean })
    ),
    { onExcessProperty: "error" }
  );
  const sample = async (healthy: boolean) => {
    rmSync(file, { force: true });
    const change = await run("pool_writer", report);
    const reading = decode(readFileSync(file, "utf-8"));
    assert.equal(reading.healthy, healthy);
    return change;
  };
  // An idle installation must also show that it cannot deliver.
  assert.deepEqual(
    await query("pool_writer", "SELECT * FROM events_admin_outbox"),
    []
  );
  assert.equal(await sample(true), null);
  const without = async (grant: string) => {
    await query(
      "pool_owner",
      `REVOKE ${grant} ON public.events_admin_outbox FROM pool_writer`
    );
    assert.equal(await sample(false), "degraded");
    assert.equal(await sample(false), null);
    await query(
      "pool_owner",
      `GRANT ${grant} ON public.events_admin_outbox TO pool_writer`
    );
    assert.equal(await sample(true), "recovered");
  };
  await without("SELECT");
  await without("UPDATE(attempts)");
  await without("UPDATE(retry_at)");
  await without("DELETE");
  await Promise.all(
    ["operation", "outcome", "occurred_at", "delivery"].map(async (column) => {
      await assert.rejects(
        query(
          "pool_writer",
          `UPDATE events_admin_outbox SET ${column}=DEFAULT WHERE false`
        )
      );
    })
  );
  await Promise.all(
    [
      "SELECT * FROM events_admin_outbox",
      "UPDATE events_admin_outbox SET outcome=DEFAULT WHERE false",
      "DELETE FROM events_admin_outbox WHERE false",
      "INSERT INTO public.events_admin_outbox(operation,outcome) VALUES ('key.revoke','applied')",
      "SELECT * FROM public.events_admin_outbox",
      "UPDATE public.events_admin_outbox SET attempts=0 WHERE false",
      "DELETE FROM public.events_admin_outbox WHERE false",
    ].map(async (statement) => {
      await assert.rejects(query("pool_access", statement));
    })
  );
  await query(
    "pool_access",
    "INSERT INTO events_admin_outbox(operation,outcome) VALUES ('key.revoke','applied')"
  );
  await query(
    "pool_writer",
    "INSERT INTO events_admin_outbox(operation,outcome) VALUES ('model.enable','applied')"
  );
  // Model two sends awaiting receipts. The writer must be able to claim
  // and confirm both producers’ rows under its own login.
  const rows = await query<{
    delivery: string;
    operation: string;
    outcome: string;
    at: number;
  }>(
    "pool_writer",
    `UPDATE events_admin_outbox
    SET retry_at=clock_timestamp()
    RETURNING delivery::text, operation, outcome,
      floor(extract(epoch FROM occurred_at)*1000)::float8 AS at`
  );
  assert.equal(rows.length, 2);
  const lookup = Schema.decodeUnknownSync(
    Schema.Struct({
      where: Schema.Array(
        Schema.Struct({
          field: Schema.Literal("delivery"),
          equals: Schema.String,
        })
      ),
    })
  );
  const engine = testLayer({
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId !== "events::search") {
        return proceed;
      }
      const id = lookup(payload).where[0]?.equals;
      const row = rows.find((entry) => entry.delivery === id);
      assert.ok(row);
      const time = new Date().toISOString();
      return Effect.succeed({
        events: [
          { event: { action: "administration", ...row }, id: "1", time },
        ],
        searchedBackTo: time,
        tookMs: 1,
      });
    },
  });
  const deliver = deliverOne({ token, fresh: () => true }).pipe(
    Effect.provide(engine)
  );
  assert.equal(await run("pool_writer", deliver), 1);
  assert.equal(await run("pool_writer", deliver), 1);
  assert.deepEqual(
    await query("pool_owner", "SELECT * FROM events_admin_outbox"),
    []
  );
  console.log(
    "Both producers checked with synthetic receipts. Denied writes and unhealthy samples checked."
  );
};
