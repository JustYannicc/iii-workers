import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { sender } from "../src/delivery.ts";
import { initialize } from "../src/incidents.ts";
import { Notice } from "../src/notice.ts";
import { acknowledge, claim, enqueue } from "../src/outbox.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

// Run the sender with the previous decoder. The inventory schema is
// unchanged and the old receiver rejects every other kind before posting.
const deliver = sender(Notice.members[0]);

const target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message" as const,
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/check",
  providers: ["example"],
};

test("an older sender retries the seal notice without blocking another incident", async () => {
  const db = await startPostgres();
  onTestFinished(async () => {
    await db.close();
  });
  let posts = 0;
  const receiver = testLayer({
    name: "watch",
    intercept: () => {
      posts += 1;
      return Effect.succeed({
        ok: true,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  await Effect.runPromise(
    Effect.gen(function* rollback() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const now = Date.now() + 60_000;
      const take = sql.withTransaction(
        claim({ now, notices: true, owner: "sender", leaseMs: 30_000 })
      );
      yield* enqueue({
        at: now - 2,
        incidentId: randomUUID(),
        dedupeKey: "notice:seal",
        kind: "incident",
        payload: {
          action: "opened",
          kind: "usage_seals",
          severity: "warning",
          provider: "pool",
          since: Date.UTC(2025, 0, 1),
        },
      });
      const first = yield* take;
      assert.ok(first);
      const result = yield* deliver(first, target);
      assert.deepEqual(result, { kind: "failed", failure: "transient" });
      assert.equal(posts, 0);
      assert.equal(
        yield* sql.withTransaction(acknowledge({ ...first, now, result })),
        true
      );
      yield* enqueue({
        at: now - 1,
        incidentId: randomUUID(),
        dedupeKey: "notice:heartbeat",
        kind: "incident",
        payload: {
          action: "opened",
          kind: "heartbeat",
          severity: "critical",
          provider: "pool",
          reset: null,
          additional: null,
          guidanceUntil: null,
        },
      });
      const next = yield* take;
      assert.ok(next);
      assert.notEqual(next.incidentId, first.incidentId);
      assert.equal((yield* deliver(next, target)).kind, "sent");
      assert.equal(posts, 1);
    }).pipe(Effect.provide(Layer.merge(receiver, pgliteClient(db))))
  );
});
