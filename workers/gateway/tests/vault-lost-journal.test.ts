// An account whose journal is gone is blocked, and the proxy has to drop its record
// at once. An answer that only says "not now" would let it keep the record for a while.
import "iii-effect/private";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingMessage } from "node:http";

import { Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const readRecord = (config: TeamConfig) =>
  Effect.promise(async () => {
    const answered = Promise.withResolvers<IncomingMessage>();
    const asked = request(
      {
        socketPath: config.vaultSocket,
        agent: false,
        path: "/vault",
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          authorization: `Bearer ${Redacted.value(config.credentials)}`,
        },
      },
      answered.resolve
    );
    asked.on("error", answered.reject);
    asked.end(JSON.stringify({ account: "one", expected: "", value: "" }));
    const response = await answered.promise;
    response.resume();
    return {
      status: response.statusCode,
      unsure: response.headers["x-pool-unsure"],
    };
  });

test("a record whose journal is gone is refused for good, not for the moment", async () => {
  await Effect.runPromise(
    Effect.gen(function* lostJournal() {
      const config = {
        ...configFor(yield* directory),
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
      };
      yield* proxySocket(config);
      const active = yield* owner(config, yield* vaultFixture, 1);
      // By now the pool remembers where the journal is.
      assert.deepEqual(yield* readRecord(config), {
        status: 200,
        unsure: undefined,
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE pool_account_audit RENAME TO elsewhere`;
      const gone = { status: 403, unsure: undefined };
      assert.deepEqual(yield* readRecord(config), gone);
      assert.deepEqual(yield* readRecord(config), gone);
      // Nor may a question behind it, which PostgreSQL refuses now, hide that.
      yield* sql`ALTER TABLE events_admin_outbox RENAME TO outbox_elsewhere`;
      assert.deepEqual(yield* readRecord(config), gone);
      yield* sql`ALTER TABLE outbox_elsewhere RENAME TO events_admin_outbox`;
      yield* sql`ALTER TABLE elsewhere RENAME TO pool_account_audit`;
      assert.equal((yield* readRecord(config)).status, 200);
      yield* Fiber.interrupt(active.service);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
