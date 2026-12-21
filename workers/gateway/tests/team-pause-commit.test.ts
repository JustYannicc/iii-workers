import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, check, fenced } from "iii-effect-adapters/generation";
import { test, vi } from "vitest";

import { liveHolds } from "../src/routing/drain.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { parseInference } from "../src/team/request.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgresWithFaults } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

test("a lost admission COMMIT stops even a tolerant writer and its successor recovers without replay", async () => {
  const observed = vi.spyOn(dispatch, "authorization");
  let armed: (() => boolean) | undefined;
  let lost = false;
  const database = postgresWithFaults({
    loseCommit: () => {
      if (lost || armed?.() !== true) {
        return false;
      }
      lost = true;
      return true;
    },
  });
  try {
    await Effect.runPromise(
      Effect.gen(function* unanswered() {
        const sql = yield* SqlClient.SqlClient;
        const config = {
          ...configFor(yield* directory),
          ttlMs: 30_000,
          renewMs: 5000,
          pauseMs: 10_000,
        };
        const proxy = yield* proxySocket(config);
        const vault = yield* vaultFixture;
        const active = yield* owner(config, vault, 1);
        const services = observed.mock.calls[0]?.[0];
        assert.ok(services);
        // Only the single-session fixture's next COMMIT after begin can
        // acknowledge this admission. Leave every real method in place.
        const began = vi.spyOn(services.outbox, "begin");
        armed = () => began.mock.calls.length > 0;
        const request = parseInference(
          "/v1/responses",
          Buffer.from('{"model":"version","stream":true}'),
          false
        );
        assert.ok(request);
        yield* Effect.promise(async (signal) => {
          const caller = await active.door.authorize(accessKey(), signal);
          await assert.rejects(
            caller.dispatch(request, {
              signal,
              write: async () => {
                await Promise.reject(new Error("unexpected output"));
              },
            })
          );
        });
        yield* active.stopped;
        assert.equal(lost, true);
        assert.equal(services.stopped(), true);
        assert.equal(began.mock.calls.length, 1);
        const ticket = began.mock.calls[0]?.[0];
        assert.ok(ticket);
        assert.deepEqual(proxy.attempts, []);
        assert.deepEqual(
          yield* sql`SELECT delivery, ready FROM gateway_outbox`,
          [{ delivery: ticket.id, ready: false }]
        );
        const next = {
          ...config,
          owner: randomUUID(),
          vaultSocket: `${yield* directory}/vault`,
          socksSocket: `${yield* directory}/next`,
        };
        assert.ok(
          yield* Effect.isFailure(acquire(next.pool, next.owner, next.ttlMs))
        );
        yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()`;
        const replacement = yield* owner(next, vault, 2);
        assert.ok(yield* Effect.isFailure(check(active.token)));
        assert.equal(
          yield* fenced(replacement.token, liveHolds(replacement.token, "one")),
          0
        );
        assert.deepEqual(
          yield* sql`SELECT delivery, turn->>'status' AS status FROM ledger_attempts`,
          [{ delivery: ticket.id, status: "interrupted" }]
        );
        assert.deepEqual(yield* sql`SELECT delivery FROM gateway_outbox`, []);
        assert.deepEqual(proxy.attempts, []);
        yield* Fiber.interrupt(replacement.service);
      }).pipe(Effect.scoped, Effect.provide(database))
    );
  } finally {
    observed.mockRestore();
  }
});
