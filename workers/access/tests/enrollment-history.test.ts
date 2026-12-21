import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { readDaily } from "../src/daily.ts";
import { history, recordCounts } from "../src/enrollment.ts";
import { issue, login, verify } from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import { store } from "../src/store.ts";
import type { Policy } from "../src/trust.ts";
import { postgres } from "./postgres.ts";

const policy: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  deviceEndpoint: "device",
  tokenEndpoint: "token",
  jwksUri: "keys",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "staff", team: "blue" }],
  admins: [],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};

const day = 86_400_000;
const windowAt = (i: number) => ({ from: i * day, to: (i + 1) * day });
const windows = [0, 1, 2, 3].map(windowAt);
const fixture = Effect.gen(function* setup() {
  yield* createLeaseTable;
  const token = yield* acquire("example", "owner", 60_000);
  const directory = store(policy, Effect.void);
  const sql = yield* SqlClient.SqlClient;
  const read = readDaily({ windows }, token);
  return { sql, directory, read };
});

const join = (tx: Transaction) => {
  tx.state.users = [
    { id: "one", active: true, userName: "one", externalId: "one" },
  ];
  tx.state.groups = [
    {
      id: "staff",
      externalId: "staff",
      displayName: "staff",
      members: ["one"],
    },
  ];
  tx.state.revision += 1;
};

const run = async (
  program: Effect.Effect<void, unknown, SqlClient.SqlClient>
) => {
  await Effect.runPromise(program.pipe(Effect.provide(postgres), privateSql));
};

test("empty and unmapped directories have no earlier observations, even after restart", async () => {
  await run(
    Effect.gen(function* empty() {
      const { sql, directory, read } = yield* fixture;
      const unmapped = store({ ...policy, teams: [] }, Effect.void);
      yield* unmapped.initialize;
      const expected = {
        verified: true,
        days: windows.map((range) => ({ ...range, total: null })),
      };
      assert.deepEqual(yield* read, expected);
      yield* sql`UPDATE access_directory SET document=(document::jsonb-'enrollmentDigest')::text`;
      yield* unmapped.initialize;
      assert.deepEqual(yield* read, expected);
      yield* directory.initialize;
      yield* directory.initialize;
      assert.deepEqual(yield* read, expected);
      assert.deepEqual(
        yield* sql`SELECT team, enrolled FROM access_enrollment`,
        [{ team: "blue", enrolled: 0 }]
      );
    })
  );
});

test("same-millisecond changes, quiet days and later mappings keep earlier closes", async () => {
  await run(
    Effect.gen(function* observations() {
      const { sql, read } = yield* fixture;
      const unmapped = store({ ...policy, teams: [] }, Effect.void);
      yield* unmapped.initialize;
      const tx: Transaction = {
        policy,
        now: day,
        audit: [],
        state: {
          users: [],
          groups: [],
          counters: [],
          credentials: [],
          revision: 0,
        },
      };
      const record = Effect.gen(function* change() {
        const [row] = yield* sql<{
          value: string;
        }>`SELECT document::jsonb->>'enrollmentDigest' AS value FROM access_directory`;
        const next = yield* recordCounts(tx, row?.value);
        assert.notEqual(next, null);
        yield* sql`UPDATE access_directory SET document=jsonb_set(document::jsonb,'{enrollmentDigest}',to_jsonb(${next}::text))::text`;
      });
      yield* sql.withTransaction(record);
      join(tx);
      yield* sql.withTransaction(record);
      tx.now = 3 * day;
      tx.policy = {
        ...policy,
        teams: [...policy.teams, { group: "extra", team: "red" }],
      };
      tx.state.users = [];
      yield* sql.withTransaction(record);
      assert.deepEqual(
        (yield* read).days.map((row) => row.total),
        [null, 1, 1, 0]
      );
      assert.deepEqual(
        yield* sql`SELECT count(*)::int AS n FROM access_enrollment`,
        [{ n: 3 }]
      );
      tx.now = 4 * day;
      join(tx);
      yield* sql.withTransaction(record);
      // The earlier and later observations still exist. Without the
      // checksum the quiet-day rule would carry the wrong count forward.
      yield* sql`DELETE FROM access_enrollment WHERE at_ms=${3 * day}::bigint`;
      assert.equal((yield* Effect.flip(read)).reason, "incomplete_history");
    })
  );
});

test.each(["deleted", "changed", "legacy"])(
  "a %s history stays unavailable through key use and restart",
  async (fault) => {
    await run(
      Effect.gen(function* damaged() {
        const { sql, directory, read } = yield* fixture;
        yield* directory.initialize;
        yield* directory.transact(join);
        const { session } = yield* directory.transact((tx) =>
          login(tx, "one", tx.state.revision)
        );
        const { key } = yield* directory.transact((tx) =>
          issue(tx, session, "short", false)
        );
        yield* read;
        if (fault === "deleted") {
          yield* sql`DELETE FROM access_enrollment`;
        } else if (fault === "changed") {
          yield* sql`UPDATE access_enrollment SET enrolled=7`;
        } else {
          yield* sql`UPDATE access_directory SET document=(document::jsonb-'enrollmentDigest')::text`;
        }
        assert.equal((yield* Effect.flip(read)).reason, "incomplete_history");
        yield* directory.initialize;
        if (fault === "legacy") {
          // A restored legacy marker survives even if all change rows
          // disappear. An empty table cannot restart this history.
          assert.deepEqual(
            yield* sql`SELECT document::jsonb->>'enrollmentDigest' AS marker FROM access_directory`,
            [{ marker: "unverified" }]
          );
          yield* sql`DELETE FROM access_enrollment`;
          yield* directory.initialize;
        }
        yield* directory.transact(join);
        yield* directory.transact((tx) => verify(tx, key, "verify"));
        assert.deepEqual(yield* sql`SELECT * FROM verified_enrollment`, []);
        assert.equal((yield* Effect.flip(read)).reason, "incomplete_history");
      })
    );
  }
);

test.each([
  { cutoff: day, expected: [null, 3, 3, 4] },
  { cutoff: day + 1, expected: [null, null, 3, 4] },
])(
  "only full days starting at or after $cutoff use the fresh count",
  async ({ cutoff, expected }) => {
    await run(
      Effect.gen(function* fullDays() {
        const { sql, directory, read } = yield* fixture;
        yield* directory.initialize;
        yield* sql`DELETE FROM access_enrollment`;
        yield* sql`INSERT INTO access_enrollment VALUES
        ('former', 1, 50), ('blue', 1, 7),
        ('blue', ${cutoff}::bigint, 3), ('blue', ${3 * day}::bigint, 4)`;
        yield* sql`INSERT INTO access_audit (at_ms,actor,action,target)
        VALUES (${cutoff}::bigint, 'admin', 'enrollment.rebaseline', 'usage')`;
        const checksum = yield* history;
        yield* sql`UPDATE access_directory SET document=jsonb_set(document::jsonb,'{enrollmentDigest}',to_jsonb(${checksum}::text))::text`;
        assert.deepEqual(
          (yield* read).days.map(({ total }) => total),
          expected
        );
        const changes = sql`SELECT team, enrolled FROM verified_enrollment ORDER BY at_ms`;
        assert.deepEqual(yield* changes, [
          { team: "blue", enrolled: 3 },
          { team: "blue", enrolled: 4 },
        ]);
        yield* sql`DELETE FROM access_audit WHERE action='enrollment.rebaseline'`;
        assert.deepEqual(yield* changes, []);
        assert.equal((yield* Effect.flip(read)).reason, "incomplete_history");
      })
    );
  }
);
