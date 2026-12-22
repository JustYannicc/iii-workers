// The directory history marker against the real store and SQL. A write that
// rolls back after its row update changes nothing, so the history must stay;
// any committed change, ours or another process's, must start a new one.
import assert from "node:assert/strict";

import { Data, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { directoryEvidence } from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import { store } from "../src/store.ts";
import type { Fence } from "../src/store.ts";
import type { Policy } from "../src/trust.ts";
import { postgres } from "./postgres.ts";

const policy: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  deviceEndpoint: "https://example.org/device",
  tokenEndpoint: "https://example.org/token",
  jwksUri: "https://example.org/jwks",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "group-a", team: "team-a" }],
  admins: [],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};

class LeaseLost extends Data.TaggedError("LeaseLost") {}

// The store passes its fence before the row read and again just before the
// commit. Once armed, the second pass of the next transaction fails.
const leaseFence = () => {
  let passes: number | undefined;
  const fence: Fence = Effect.suspend(() => {
    if (passes === undefined) {
      return Effect.void;
    }
    passes += 1;
    if (passes < 2) {
      return Effect.void;
    }
    passes = undefined;
    return Effect.fail(new LeaseLost());
  });
  const arm = () => {
    passes = 0;
  };
  return { fence, arm };
};

// Changes the stored document, so the row is updated, and queues an audit
// record. A membership change also adds a synthetic person.
const write = (membership: boolean) => (tx: Transaction) => {
  tx.state.counters.push({
    owner: `owner-${tx.state.counters.length + 1}`,
    minute: Math.floor(tx.now / 60_000),
    count: 1,
  });
  if (membership) {
    const next = tx.state.users.length + 1;
    tx.state.users.push({
      id: `user-${next}`,
      externalId: `external-${next}`,
      userName: `person-${next}`,
      active: true,
    });
    tx.state.revision += 1;
  }
  tx.audit.push({ actor: "test", action: "test", target: "test" });
};

const seed = (tx: Transaction) => {
  tx.state.users = [
    {
      id: "user-1",
      externalId: "external-1",
      userName: "person-1",
      active: true,
    },
  ];
  tx.state.groups = [
    {
      id: "group-1",
      externalId: "group-a",
      displayName: "group-a",
      members: ["user-1"],
    },
  ];
  tx.state.revision += 1;
};

const prepared = Effect.gen(function* prepare() {
  const lease = leaseFence();
  const directory = store(policy, lease.fence);
  yield* directory.initialize;
  yield* directory.transact(seed);
  const evidence = directory.transact((tx) => directoryEvidence(tx));
  return { lease, directory, evidence };
});

const sqlStep = (statement: string) =>
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(statement);
  });

const run = async <A>(
  program: Effect.Effect<A, unknown, SqlClient.SqlClient>
) =>
  await Effect.runPromise(program.pipe(Effect.provide(postgres), privateSql));

interface Fault {
  name: string;
  arrange: (
    arm: () => void
  ) => Effect.Effect<void, unknown, SqlClient.SqlClient>;
  restore: Effect.Effect<void, unknown, SqlClient.SqlClient>;
}

const faults: Fault[] = [
  {
    name: "the database suppresses the update",
    arrange: () =>
      Effect.gen(function* suppress() {
        yield* sqlStep(
          "CREATE FUNCTION suppress() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$"
        );
        yield* sqlStep(
          "CREATE TRIGGER suppress BEFORE UPDATE ON access_directory FOR EACH ROW EXECUTE FUNCTION suppress()"
        );
      }),
    restore: sqlStep("DROP TRIGGER suppress ON access_directory"),
  },
  {
    name: "a later statement fails",
    arrange: () =>
      sqlStep(
        "ALTER TABLE access_audit ADD CONSTRAINT refuse_audit CHECK (false) NOT VALID"
      ),
    restore: sqlStep("ALTER TABLE access_audit DROP CONSTRAINT refuse_audit"),
  },
  {
    name: "the lease is lost before the commit",
    arrange: (arm) => Effect.sync(arm),
    restore: Effect.void,
  },
  {
    name: "the commit itself fails",
    arrange: () =>
      Effect.gen(function* deferred() {
        yield* sqlStep(
          "CREATE FUNCTION refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$"
        );
        yield* sqlStep(
          "CREATE CONSTRAINT TRIGGER refuse_commit AFTER INSERT ON access_audit DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_commit()"
        );
      }),
    restore: sqlStep("DROP TRIGGER refuse_commit ON access_audit"),
  },
];

for (const fault of faults) {
  test(`keeps the history when ${fault.name} after the row update`, async () => {
    const outcome = await run(
      Effect.gen(function* rolledBack() {
        const { lease, directory, evidence } = yield* prepared;
        const before = yield* evidence;
        yield* fault.arrange(lease.arm);
        const failure = yield* Effect.flip(directory.transact(write(true)));
        yield* fault.restore;
        const after = yield* evidence;
        const again = yield* evidence;
        return { before, failure, after, again };
      })
    );
    assert.equal(outcome.failure.status, 503);
    assert.equal(outcome.failure.code, "unavailable");
    assert.deepEqual(outcome.after, outcome.before);
    assert.deepEqual(outcome.again, outcome.before);
  });
}

test("keeps the history across a committed write that changes no one", async () => {
  const outcome = await run(
    Effect.gen(function* committed() {
      const { directory, evidence } = yield* prepared;
      const before = yield* evidence;
      yield* directory.transact(write(false));
      return { before, after: yield* evidence };
    })
  );
  assert.deepEqual(outcome.after, outcome.before);
});

test("starts a new history after a committed membership change", async () => {
  const outcome = await run(
    Effect.gen(function* committed() {
      const { directory, evidence } = yield* prepared;
      const before = yield* evidence;
      yield* directory.transact(write(true));
      return { before, after: yield* evidence };
    })
  );
  assert.equal(
    outcome.after.directoryRevision,
    outcome.before.directoryRevision + 1
  );
  assert.notEqual(
    outcome.after.directoryHistory,
    outcome.before.directoryHistory
  );
});

// Another process on the same database has its own store. Its write is a row
// version this store never wrote, even straight after a rollback of ours.
for (const membership of [false, true]) {
  test(`starts a new history when another process commits after our rollback (membership change: ${membership})`, async () => {
    const outcome = await run(
      Effect.gen(function* other() {
        const { lease, directory, evidence } = yield* prepared;
        const before = yield* evidence;
        lease.arm();
        yield* Effect.flip(directory.transact(write(true)));
        yield* store(policy, Effect.void).transact(write(membership));
        return { before, after: yield* evidence };
      })
    );
    assert.equal(
      outcome.after.directoryRevision,
      outcome.before.directoryRevision + (membership ? 1 : 0)
    );
    assert.notEqual(
      outcome.after.directoryHistory,
      outcome.before.directoryHistory
    );
  });
}
