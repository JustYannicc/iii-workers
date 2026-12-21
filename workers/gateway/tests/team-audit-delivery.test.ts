import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { Deferred, Effect, Fiber, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { initializeAdminAudit, recordAdminAudit } from "events/admin";
import { testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { test, vi } from "vitest";

import { deliverOne } from "../src/team/audit-delivery.ts";
import { postgres } from "./team-postgres.ts";
import { directory } from "./team-vault-fixture.ts";

const change = { operation: "key.revoke", outcome: "applied" } as const;
const decode = Schema.decodeUnknownSync(
  Schema.Struct({ message: Schema.String })
);

test("only a current owner can remove the matching receipt, even across takeover during search", async () => {
  await Effect.runPromise(
    Effect.gen(function* receipt() {
      const sql = yield* SqlClient.SqlClient;
      const key = `${yield* directory}/key`;
      writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
      vi.stubEnv("EVENTS_ADMIN_KEY_FILE", key);
      yield* createLeaseTable;
      yield* initializeAdminAudit;
      const pool = randomUUID();
      const token = yield* acquire(pool, randomUUID(), 60_000);
      yield* recordAdminAudit(change);
      const pending = sql<{
        delivery: string;
        at: number;
      }>`SELECT delivery::text,
        floor(extract(epoch FROM occurred_at)*1000)::float8 AS at FROM events_admin_outbox`;
      const [row] = yield* pending;
      assert.ok(row);
      const event = { action: "administration", ...change, ...row };
      const due = sql`UPDATE events_admin_outbox SET retry_at=clock_timestamp()`;
      const searching = yield* Deferred.make<undefined>();
      const resolve = yield* Deferred.make<undefined>();
      let hold = false;
      let hit = { ...event, at: row.at + 1 };
      const sent: string[] = [];
      const engine = testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId === "engine::log::info") {
            sent.push(decode(payload).message);
            return Effect.succeed(null);
          }
          if (functionId !== "events::search") {
            return proceed;
          }
          return Effect.gen(function* search() {
            if (hold) {
              yield* Deferred.succeed(searching, undefined);
              yield* Deferred.await(resolve);
            }
            return {
              events: [
                { event: hit, id: "1", time: new Date(hit.at).toISOString() },
              ],
              searchedBackTo: new Date(hit.at).toISOString(),
              tookMs: 1,
            };
          });
        },
      });
      const current = deliverOne({ token, fresh: () => true }).pipe(
        Effect.provide(engine)
      );
      assert.equal(yield* current, 0);
      assert.deepEqual(yield* pending, [row]);
      yield* due;
      assert.equal(yield* current, 0);
      assert.deepEqual(sent, [JSON.stringify(event), JSON.stringify(event)]);
      assert.deepEqual(yield* pending, [row]);
      hit = event;
      hold = true;
      yield* due;
      const old = yield* Effect.forkChild(Effect.exit(current));
      yield* Deferred.await(searching);
      yield* release(token);
      const replacement = yield* acquire(pool, randomUUID(), 60_000);
      yield* Deferred.succeed(resolve, undefined);
      assert.equal((yield* Fiber.join(old))._tag, "Failure");
      assert.deepEqual(yield* pending, [row]);
      yield* due;
      assert.equal(yield* Effect.isFailure(current), true);
      const deliver = (fresh: boolean) =>
        deliverOne({ token: replacement, fresh: () => fresh }).pipe(
          Effect.provide(engine)
        );
      assert.equal(yield* Effect.isFailure(deliver(false)), true);
      assert.equal(yield* deliver(true), 1);
      assert.deepEqual(yield* pending, []);
      assert.equal(sent.length, 2);
    }).pipe(
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      Effect.scoped,
      Effect.provide(postgres)
    )
  );
});
