import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import type { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { acquire, check, fenced } from "iii-effect-adapters/generation";
import { test, vi } from "vitest";

import { liveHolds } from "../src/routing/drain.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { parseInference } from "../src/team/request.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgresWithFaults } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

// The writer's sleeps wait for the test's clock, so the next try starts only
// once the test has looked at what the lost one left.
const loseAdmission = Effect.fnUntraced(function* loseAdmissionCommit(
  arm: (armed: () => boolean) => void,
  lost: () => boolean
) {
  const observed = vi.spyOn(dispatch, "authorization");
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      observed.mockRestore();
    })
  );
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
  const begin = vi.spyOn(services.outbox, "begin");
  arm(() => begin.mock.calls.length > 0);
  const request = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"version","stream":true}'),
    false
  );
  assert.ok(request);
  const turn = yield* Effect.forkChild(
    Effect.promise(async (signal) => {
      const caller = await active.door.authorize(accessKey(), signal);
      return await Promise.allSettled([
        caller.dispatch(request, {
          signal,
          write: async () => {
            await Promise.resolve();
          },
        }),
      ]);
    })
  );
  yield* waitFor("the admission's COMMIT lost its answer", lost);
  const ticket = begin.mock.calls[0]?.[0];
  assert.ok(ticket);
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(yield* sql`SELECT delivery, ready FROM gateway_outbox`, [
    { delivery: ticket.id, ready: false },
  ]);
  assert.equal(services.stopped(), false);
  assert.deepEqual(proxy.attempts, []);
  return { active, begin, config, proxy, services, sql, ticket, turn, vault };
});

// Wait until the next try is asleep, or moving the clock would miss it.
const again = Effect.fnUntraced(function* nextTry(clock: TestClock.TestClock) {
  const at = clock.currentTimeMillisUnsafe() + 250;
  yield* waitFor("the next try is due", () =>
    clock.stateUnsafe().sleeps.some(([due]) => due === at)
  );
  yield* clock.adjust(250);
});

const losingOne = () => {
  let armed: (() => boolean) | undefined;
  let lost = false;
  return {
    database: postgresWithFaults({
      loseCommit: () => {
        if (lost || armed?.() !== true) {
          return false;
        }
        lost = true;
        return true;
      },
    }),
    lose: Effect.suspend(() =>
      loseAdmission(
        (when) => {
          armed = when;
        },
        () => lost
      )
    ),
  };
};

test("an admission whose COMMIT lost its answer is found again and sent once", async () => {
  const { database, lose } = losingOne();
  await Effect.runPromise(
    Effect.gen(function* found() {
      const { active, begin, proxy, services, sql, ticket, turn } = yield* lose;
      yield* again(active.scheduler);
      yield* waitFor("the request is sent", () => proxy.attempts.length > 0);
      yield* waitFor("the answer begins", () => proxy.answering());
      proxy.resume();
      const [settled] = yield* Fiber.join(turn);
      assert.equal(settled?.status, "fulfilled");
      assert.equal(begin.mock.calls.length, 1);
      assert.equal(proxy.attempts.length, 1);
      assert.equal(services.stopped(), false);
      assert.deepEqual(
        yield* sql`SELECT turn->>'status' AS status FROM gateway_outbox WHERE delivery=${ticket.id}
          UNION ALL SELECT turn->>'status' FROM ledger_attempts WHERE delivery=${ticket.id}`,
        [{ status: "ok" }]
      );
      assert.equal(
        yield* fenced(active.token, liveHolds(active.token, "one")),
        0
      );
      yield* Fiber.interrupt(active.service);
    }).pipe(Effect.scoped, Effect.provide(database))
  );
});

test("a lost admission COMMIT stops a writer that lost its lease and its successor recovers without replay", async () => {
  const { database, lose } = losingOne();
  await Effect.runPromise(
    Effect.gen(function* unanswered() {
      const { active, begin, config, proxy, services, sql, ...rest } =
        yield* lose;
      const { ticket, turn, vault } = rest;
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
      yield* again(active.scheduler);
      yield* active.stopped;
      const [settled] = yield* Fiber.join(turn);
      assert.equal(settled?.status, "rejected");
      assert.equal(services.stopped(), true);
      assert.equal(begin.mock.calls.length, 1);
      assert.deepEqual(proxy.attempts, []);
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
});
