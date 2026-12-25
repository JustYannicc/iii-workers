// Access's directory: who may use the pool, with which keys, and the enrollment history Usage
// rests on. A key that was withdrawn has to stay withdrawn, and a history that was verified has
// to stay verified, or Usage is lost for good.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Transaction } from "../../../access/src/keys.ts";
import { pool, start } from "./database.ts";
import type { Database } from "./database.ts";
import {
  checkForRestore,
  directory,
  giveUp,
  installed,
  lease,
  people,
  takeOver,
  trust,
} from "./pool.ts";
import type { Release } from "./release.ts";

const day = 86_400_000;
const midnight = start - (start % day);

const session = (release: Release, tx: Transaction, person: number) =>
  release.accessKeys.login(
    tx,
    people[person]?.externalId ?? "",
    tx.state.revision
  ).session;
const administrator = (release: Release, tx: Transaction) =>
  release.accessKeys.login(
    tx,
    people[0]?.externalId ?? "",
    tx.state.revision,
    "admin"
  ).session;

const remove = (release: Release, tx: Transaction, person: number) => {
  const before = structuredClone(tx.state);
  const { id } = people[person] ?? {};
  release.accessDirectory.scim(
    tx.state,
    "DELETE",
    new URL(`https://example.org/scim/v2/Users/${id}`),
    {}
  );
  release.accessKeys.invalidate(tx, before);
};

// The history is damaged and an administrator starts it anew, which changes how it is sealed.
const startHistoryAnew = async (db: Database, release: Release) => {
  await takeOver(db, release);
  const token = await lease(db, release);
  const access = directory(release, token);
  await db.as("pool_access", access.initialize);
  const bearer = await db.as(
    "pool_access",
    access.transact((tx) => administrator(release, tx))
  );
  await db.query(`UPDATE pool_access.access_directory SET document =
    jsonb_set(document::jsonb, '{enrollmentDigest}', '"unverified"')::text`);
  db.at(db.now() + 60_000);
  assert.equal(
    await db.as(
      "pool_access",
      SqlClient.SqlClient.use((sql) =>
        sql.withTransaction(release.rebaseline.rebaseline(pool, trust, bearer))
      )
    ),
    "complete"
  );
  await giveUp(db, release, token);
};

const denied = (release: Release, tx: Transaction, key: string) => {
  assert.throws(() => release.accessKeys.verify(tx, key, "verify"));
};
const caller = (release: Release, tx: Transaction, key: string) =>
  release.accessKeys.verify(tx, key, "verify").caller;

/** `writes` hands out and withdraws keys, `reads` takes over and changes members, `writes` again. */
export const directoryAcross = async (
  writes: Release,
  reads: Release,
  anew: boolean
) => {
  const db = await installed();
  if (anew) {
    await startHistoryAnew(db, writes);
  }
  const turn = async <A>(
    release: Release,
    at: number,
    use: (
      access: ReturnType<typeof directory>
    ) => Effect.Effect<A, unknown, SqlClient.SqlClient>
  ) => {
    await takeOver(db, release);
    db.at(Math.max(at, db.now() + 60_000));
    const token = await lease(db, release);
    const access = directory(release, token);
    const result = await db.as(
      "pool_access",
      access.initialize.pipe(Effect.andThen(use(access)))
    );
    const windows = [1, 2, 3].flatMap((offset) => {
      const from = midnight + offset * day;
      return from + day <= at ? [{ from, to: from + day }] : [];
    });
    const { days, verified } =
      windows.length > 0
        ? await db.as(
            "pool_access",
            release.accessDaily.readDaily({ windows }, token)
          )
        : { days: [], verified: true };
    assert.equal(verified, true);
    await giveUp(db, release, token);
    return { result, enrolled: days.map(({ total }) => total) };
  };
  const { result: keys } = await turn(writes, db.now() + 60_000, (access) =>
    access.transact((tx) => {
      const [first, second, third] = [0, 1, 2].map((person) =>
        writes.accessKeys.issue(
          tx,
          session(writes, tx, person),
          "static",
          false,
          true
        )
      );
      assert.ok(first && second && third && "credential" in third);
      writes.accessKeys.manage(tx, administrator(writes, tx), third.credential);
      denied(writes, tx, third.key);
      return { kept: first.key, leaver: second.key, withdrawn: third.key };
    })
  );
  const taken = await turn(reads, midnight + 2 * day + 60_000, (access) =>
    access.transact((tx) => {
      assert.equal(caller(reads, tx, keys.kept), people[0]?.id);
      assert.equal(caller(reads, tx, keys.leaver), people[1]?.id);
      denied(reads, tx, keys.withdrawn);
      remove(reads, tx, 1);
      denied(reads, tx, keys.leaver);
    })
  );
  assert.deepEqual(taken.enrolled, [3]);
  await checkForRestore(db, reads);
  const back = await turn(writes, midnight + 4 * day + 60_000, (access) =>
    access.transact((tx) => {
      assert.equal(caller(writes, tx, keys.kept), people[0]?.id);
      denied(writes, tx, keys.leaver);
      denied(writes, tx, keys.withdrawn);
    })
  );
  assert.deepEqual(back.enrolled, [3, 2, 2]);
  assert.deepEqual(
    await db.as(
      "pool_watch",
      SqlClient.SqlClient.use(
        (sql) => sql`SELECT verified FROM access_enrollment_status`
      )
    ),
    [{ verified: true }]
  );
};
