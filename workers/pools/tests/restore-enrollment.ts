import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { readDaily } from "../../access/src/daily.ts";
import { login } from "../../access/src/keys.ts";
import { rebaseline } from "../../access/src/rebaseline.ts";
import { store } from "../../access/src/store.ts";
import type { Policy } from "../../access/src/trust.ts";
import type { prepare } from "./setup-logins.ts";

type Database = Awaited<ReturnType<typeof prepare>>;

// Run the shipped entry against a restored, unverified directory.
export const restoreEnrollment = async (
  db: Database,
  dir: string,
  token: Generation,
  original: Policy
) => {
  const policy = { ...original, admins: ["fixture"] };
  const directory = store(policy, check(token));
  const asAccess = async <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>
  ) => await db.run("pool_access", effect, "restored");
  const query = async (text: string) =>
    await db.query("pool_access", text, "restored");
  await asAccess(directory.initialize);
  const actor = randomUUID();
  const { session, member, expired } = await asAccess(
    directory.transact((tx) => {
      tx.state.users = [
        { id: actor, active: true, userName: "example", externalId: "example" },
      ];
      tx.state.groups = [
        {
          id: randomUUID(),
          members: [actor],
          externalId: "fixture",
          displayName: "fixture",
        },
      ];
      tx.state.revision += 1;
      const issue = () =>
        login(tx, "example", tx.state.revision, "admin").session;
      const stale = issue();
      const old = tx.state.credentials.at(-1);
      assert.ok(old);
      old.expiresAt = tx.now - 1;
      old.issued = old.expiresAt - 900_000;
      return {
        session: issue(),
        member: login(tx, "example", tx.state.revision).session,
        expired: stale,
      };
    })
  );
  const config = path.join(dir, "enrollment.json");
  const invoke = (input: string, pool = token.pool, role = "pool_access") => {
    const url = new URL(readFileSync(path.join(dir, role), "utf-8"));
    url.pathname = "/restored";
    writeFileSync(
      config,
      JSON.stringify({
        databaseUrl: url.href,
        policy,
        scimDigest: "a".repeat(64),
      }),
      { mode: 0o600 }
    );
    const result = spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "../src/setup/database.ts"),
        "rebaseline-enrollment",
      ],
      {
        env: { POOL_NAME: pool, ACCESS_CONFIG_FILE: config },
        input,
        encoding: "utf-8",
        timeout: 20_000,
      }
    );
    assert.ok(!result.stdout.includes(input) && !result.stderr.includes(input));
    return result;
  };
  const state = async () =>
    await query(
      "SELECT xmin::text, document::jsonb->>'enrollmentDigest' AS marker, (SELECT count(*) FROM access_enrollment) AS rows FROM access_directory"
    );
  const before = await state();
  for (const invalid of [
    invoke(expired),
    invoke(member),
    invoke(session, "wrong"),
  ]) {
    assert.equal(invalid.status, 1);
    assert.equal(invalid.signal, null);
    assert.equal(invalid.error, undefined);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "Enrollment rebaseline refused.\n");
  }
  const wrongRole = invoke(session, token.pool, "pool_writer");
  assert.equal(wrongRole.status, 1);
  assert.equal(wrongRole.stdout, "");
  assert.equal(
    wrongRole.stderr,
    "rebaseline-enrollment failed. Check the private files, database role and prerequisites.\n"
  );
  assert.deepEqual(await state(), before);
  const audits = async () =>
    await query(
      "SELECT action,actor FROM access_audit WHERE action LIKE 'enrollment.%' ORDER BY sequence"
    );
  const refusals = Array.from({ length: 3 }, () => ({
    action: "enrollment.refused",
    actor,
  }));
  assert.deepEqual(await audits(), refusals);
  const first = invoke(session);
  assert.equal(first.status, 0);
  assert.equal(first.stdout, "rebaseline-enrollment complete\n");
  const verified = await state();
  assert.notDeepEqual(verified, before);
  const again = invoke(session);
  assert.equal(again.status, 1);
  assert.equal(again.stderr, "Enrollment is already verified.\n");
  assert.deepEqual(await state(), verified);
  assert.deepEqual(await audits(), [
    ...refusals,
    { action: "enrollment.rebaseline", actor },
  ]);
  const read = readDaily({ windows: [{ from: 0, to: 86_400_000 }] }, token);
  const result = await asAccess(read);
  assert.equal(result.days[0]?.total, null);
  await query("DELETE FROM access_audit WHERE action='enrollment.rebaseline'");
  const failure = await asAccess(Effect.flip(read));
  assert.equal(failure.reason, "incomplete_history");
  // Even a mismatched checksum can start afresh. It cannot make the
  // retained rows before this operation count toward Usage.
  assert.equal(invoke(session).status, 0);
  await query("DELETE FROM access_enrollment");
  await raceRevision(db, token, policy, session);
  assert.equal(invoke(session).status, 0);
  assert.deepEqual(
    await query(
      "SELECT enrolled FROM access_enrollment JOIN access_audit USING (at_ms) WHERE action='enrollment.rebaseline' ORDER BY sequence DESC LIMIT 1"
    ),
    [{ enrolled: 2 }]
  );
  const recovered = await asAccess(read);
  assert.equal(recovered.days[0]?.total, null);
};

// Pause a membership revision after it has written the unverified history,
// before commit. Recovery must wait and use the new directory and counts.
const raceRevision = async (
  db: Database,
  token: Generation,
  policy: Policy,
  session: string
) => {
  const competing = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      sql`SET LOCAL lock_timeout='100ms'`.pipe(
        Effect.andThen(rebaseline(token.pool, policy, session))
      )
    )
  );
  let calls = 0;
  const fence = Effect.gen(function* pauseRevision() {
    yield* check(token);
    calls += 1;
    if (calls === 2) {
      const error = yield* Effect.promise(
        async () =>
          await db.run("pool_access", Effect.flip(competing), "restored")
      );
      assert.ok(SqlError.isSqlError(error));
      assert.equal(error.reason._tag, "LockTimeoutError");
    }
  });
  const revision = store(policy, fence).transact(({ state }) => {
    const id = randomUUID();
    state.users.push({
      id,
      active: true,
      userName: "second",
      externalId: "second",
    });
    const [team] = state.groups;
    assert.ok(team);
    team.members.push(id);
    state.revision += 1;
  });
  await db.run("pool_access", revision, "restored");
  assert.equal(calls, 2);
};
