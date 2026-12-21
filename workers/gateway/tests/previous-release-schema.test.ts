// release.md: before a rollback, "confirm the previous release can read the
// current schema". This is that check for the account journal: the previous
// release's writer, unmodified, starts, signs in, refreshes and retires on a
// journal this release has used, and this release starts again after it.
//
// The previous writer is `tests/previous-release/proxy/account-audit.ts`,
// byte for byte the file at PREVIOUS below; its sibling modules re-export the
// current ones under the paths it imports, so what is pinned is its own SQL.
// To move the pin at the next release: copy that file from the release
// commit, set PREVIOUS and BLOB to the commit and to
// `git rev-parse <commit>:workers/gateway/src/proxy/account-audit.ts`, and
// add a shim for any new relative import.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { release } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit, journalExclusions } from "../src/proxy/account-audit.ts";
import type { Drain } from "../src/proxy/account-drain.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { accountAudit as previousAudit } from "./previous-release/proxy/account-audit.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";

const PREVIOUS = "239b3045edef0a4289e92df619698b60c0424f62";
const BLOB = "266c594002ab0ab74070cb9180c154ae0bfebfd1";
const other = "two";
const applied = Effect.succeed("applied" as const);
const digest = "b".repeat(64);

test(`the pinned writer is the file at ${PREVIOUS.slice(0, 9)}`, () => {
  const bytes = readFileSync(
    new URL("previous-release/proxy/account-audit.ts", import.meta.url)
  );
  const blob = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(blob, BLOB);
});

const request = {
  account,
  actor: "administrator",
  stopping: () => false,
  pending: Effect.succeed(false),
  cut: () => {},
  forget: Effect.void,
  clear: Effect.void,
  record: () => Effect.void,
};

// Everything the previous writer does to a slot, each confirmed applied.
const writes = (audit: Effect.Success<ReturnType<typeof previousAudit>>) =>
  Effect.gen(function* previousWrites() {
    yield* audit.perform(other, "account.sign_in", applied);
    yield* audit.perform(other, "refresh", applied, { step: "claim", digest });
    yield* audit.perform(other, "refresh", applied, {
      step: "commit",
      digest,
    });
    yield* audit.perform(other, "account.retire", applied);
    yield* audit.perform(other, "account.sign_in", applied);
  });

const rollBackAndForward = (
  token: Generation,
  drain: Drain,
  nextOwner: Effect.Effect<Generation, unknown, SqlClient.SqlClient>
) =>
  Effect.gen(function* rollBackThenForward() {
    const both = { ...drain, accounts: [account, other] };
    yield* release(token);
    const previousOwner = yield* nextOwner;
    // The previous release starts and writes on the other slot as before.
    const previous = yield* previousAudit(previousOwner, both);
    yield* writes(previous);
    yield* release(previousOwner);
    // Roll forward: this release starts again on what the previous one left.
    const forward = yield* nextOwner;
    const current = yield* accountAudit(forward, both);
    assert.equal(yield* current.isAvailable(other), true);
    yield* current.perform(other, "account.sign_in", applied);
    return { current, forward };
  });

test("the previous writer reads and writes a journal this release has started on", async () => {
  await run(
    Effect.gen(function* upgraded() {
      const { token, drain, nextOwner } = yield* arrange(false);
      const { current } = yield* rollBackAndForward(token, drain, nextOwner);
      assert.equal(yield* current.isAvailable(account), true);
    })
  );
});

test("after a completed disconnect the slot stays out on rollback and roll-forward, and no other slot is affected", async () => {
  await run(
    Effect.gen(function* completed() {
      const { audit, token, drain, nextOwner, pool } = yield* arrange(false);
      assert.equal(yield* audit.disconnect?.(request), "disconnected");
      const sql = yield* SqlClient.SqlClient;
      const rows = sql`SELECT phase,outcome FROM pool_account_audit
        WHERE pool=${pool} AND account=${account} ORDER BY started_at`;
      const before = yield* rows;
      const { current, forward } = yield* rollBackAndForward(
        token,
        drain,
        nextOwner
      );
      // The previous writer left the disconnect as it found it. Its vault
      // record is the empty marker, which the previous proxy cannot read and
      // the previous sign-in cannot replace (see the example sidecar).
      assert.deepEqual(yield* rows, before);
      assert.equal(yield* current.available(account), "disconnected");
      assert.deepEqual(
        // Routing reads exclusions under the route lock.
        yield* sql.withTransaction(
          liveHolds(forward, account).pipe(
            Effect.andThen(journalExclusions({ pool }))
          )
        ),
        [{ account, provider: "*" }]
      );
    })
  );
});

test("an interrupted disconnect is a row the previous writer already excludes, and roll-forward completes it", async () => {
  await run(
    Effect.gen(function* interrupted() {
      const { admit, audit, token, drain, nextOwner, poll, pool } =
        yield* arrange(false);
      yield* admit;
      const clearing = yield* Effect.forkChild(
        audit.disconnect?.(request) ?? Effect.die("no disconnect")
      );
      yield* Deferred.await(poll);
      yield* TestClock.adjust(drain.drainMs);
      assert.equal(yield* Fiber.join(clearing), "disconnecting");
      const both = { ...drain, accounts: [account, other] };
      yield* release(token);
      const previousOwner = yield* nextOwner;
      // No unnamed SQL failure: it starts, marks the hold uncertain as it
      // does any interrupted change, and keeps that slot out.
      const previous = yield* previousAudit(previousOwner, both);
      assert.equal(yield* previous.isAvailable(account), false);
      yield* Effect.flip(previous.perform(account, "account.sign_in", applied));
      yield* writes(previous);
      yield* release(previousOwner);
      const forward = yield* nextOwner;
      const current = yield* accountAudit(forward, both);
      assert.equal(yield* current.isAvailable(account), false);
      assert.equal(
        yield* current.disconnect?.({ ...request, account }),
        "disconnected"
      );
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM pool_account_audit
          WHERE pool=${pool} AND account=${account} ORDER BY started_at`,
        [{ phase: "disconnected", outcome: "applied" }]
      );
    })
  );
});
