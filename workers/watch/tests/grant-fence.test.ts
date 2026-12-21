// The fence every grant write runs in: its own READ COMMITTED transaction on PostgreSQL, the
// lease held, no newer owner, and a failed wait leaves nothing draining. Synthetic data only.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import { beginGrantDrain, drainGrantAttempt } from "../src/grants/drain.ts";
import type { GrantDrain } from "../src/grants/drain.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import { findGrantAttempt } from "../src/grants/store.ts";
import { abandonGrantAttempt } from "../src/grants/transitions.ts";
import {
  account,
  arrangeRouting,
  drainInput,
  onCopy,
} from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((failure) => {
      assert.ok(failure instanceof GrantUnavailable);
      return failure.reason;
    })
  );

test("a write refuses inside a caller's transaction and outside READ COMMITTED", async () => {
  await onCopy(
    template,
    Effect.gen(function* isolation() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      const begin = beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("a", "grant-1")
      );
      assert.equal(yield* refusal(sql.withTransaction(begin)), "store");
      yield* sql`SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
      assert.equal(yield* refusal(begin), "store");
      yield* sql`SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      assert.equal((yield* begin).created, true);
    })
  );
});

test("a write refuses on a client that is not PostgreSQL's own driver, even when its SQL would run", async () => {
  // A PostgreSQL dialect that is not the pg driver may send every statement through the
  // engine, whose traces keep it. The SQL here would succeed; the driver's name alone refuses.
  await onCopy(
    template,
    Effect.gen(function* dialect() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      const relayed = new Proxy(sql, {
        get: (target, key: keyof SqlClient.SqlClient) =>
          key === "driver" ? "relayed" : target[key],
      });
      const begin = beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("a", "grant-1")
      );
      assert.equal(
        yield* refusal(
          begin.pipe(Effect.provideService(SqlClient.SqlClient, relayed))
        ),
        "store"
      );
      assert.equal((yield* begin).created, true);
    })
  );
});

test("a row a newer generation wrote stops this generation's moves", async () => {
  await onCopy(
    template,
    Effect.gen(function* newer() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const mine = yield* beginGrantDrain(
        lease,
        routing.drain,
        drainInput("a", "grant-1")
      );
      yield* beginGrantDrain(
        lease,
        routing.drain,
        drainInput("b", "grant-2", "slot-b")
      );
      yield* sql`UPDATE watch_grant_attempts SET generation = generation + 1
        WHERE account_id = 'slot-b'`;
      assert.equal(
        yield* refusal(abandonGrantAttempt(lease, mine.attempt, 1)),
        "lease"
      );
    })
  );
});

test("a drain whose wait fails abandons its draining row", async () => {
  await onCopy(
    template,
    Effect.gen(function* failedWait() {
      const routing = yield* arrangeRouting();
      yield* routing.admit(account);
      let calls = 0;
      const flaky: GrantDrain = {
        ...routing.drain,
        liveHolds: (lease, slot) =>
          Effect.suspend(() => {
            calls += 1;
            return calls === 1
              ? routing.drain.liveHolds(lease, slot)
              : Effect.fail("route state refused");
          }),
      };
      const failure = yield* refusal(
        drainGrantAttempt(
          routing.lease(),
          flaky,
          drainInput("a", "grant-1"),
          () => 0
        )
      );
      assert.equal(failure, "routing");
      assert.equal(
        yield* findGrantAttempt(
          routing.pool,
          "synthetic-provider",
          account,
          "grant-1"
        ),
        undefined
      );
      assert.equal(yield* routing.admit(account), "admitted");
    })
  );
});
