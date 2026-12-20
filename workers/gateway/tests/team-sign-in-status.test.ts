import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import {
  signInJournalState,
  signInStatus,
} from "../src/team/sign-in-status.ts";
import { postgres } from "./team-postgres.ts";

const actor = randomUUID();
const slot = { account: "slot", provider: "codex" };
const read = async (
  journal: "uncertain" | "absent" | "applied",
  pending: boolean | "unknown",
  connected: boolean,
  account = slot.account,
  admin = true
) => {
  const calls: string[] = [];
  const handler = signInStatus(
    {
      verifySession: async () =>
        await Promise.resolve({
          admin,
          caller: actor,
          credential: randomUUID(),
          team: "team",
          maxConcurrent: 1,
          expiresAt: Date.now() + 60_000,
          entitlements: [],
        }),
    },
    [slot],
    async () => {
      calls.push("journal");
      return await Promise.resolve(journal);
    },
    {
      pending: async () => {
        calls.push("pending");
        if (pending === "unknown") {
          throw new Error("unavailable");
        }
        return await Promise.resolve(pending);
      },
      inventory: async () => {
        calls.push("inventory");
        return await Promise.resolve([
          { ...slot, connected },
          { ...slot, account: "other", connected: true },
        ]);
      },
    }
  );
  const reply = await handler({
    handle: randomUUID(),
    path: "/pool/v1/sign-in/status",
    actor,
    signal: AbortSignal.timeout(1000),
    body: { account },
  });
  return { reply, calls };
};

test("a held slot wins over pending and inventory, unknown pending is never a success", async () => {
  const uncertain = { status: 200, body: { state: "uncertain" } };
  assert.deepEqual(await read("uncertain", true, true), {
    reply: uncertain,
    calls: ["journal"],
  });
  assert.deepEqual(await read("applied", "unknown", true), {
    reply: uncertain,
    calls: ["journal", "pending"],
  });
  assert.deepEqual(await read("absent", true, true), {
    reply: { status: 200, body: { state: "pending" } },
    calls: ["journal", "pending"],
  });
});

test("only matching applied and connected evidence reports a connection", async () => {
  assert.deepEqual(await read("applied", false, true), {
    reply: { status: 200, body: { state: "connected" } },
    calls: ["journal", "pending", "inventory"],
  });
  const disconnected = { status: 200, body: { state: "disconnected" } };
  const offline = await read("applied", false, false);
  assert.deepEqual(offline.reply, disconnected);
  const absent = await read("absent", false, true);
  assert.deepEqual(absent.reply, disconnected);
  assert.deepEqual(await read("applied", false, true, "other"), {
    reply: { status: 400, body: { error: "invalid_request" } },
    calls: [],
  });
  assert.deepEqual(await read("applied", false, true, slot.account, false), {
    reply: { status: 403, body: { error: "access_denied" } },
    calls: [],
  });
});

test("open claims and unreconciled outcomes take priority over the last sign-in", async () => {
  await Effect.runPromise(
    Effect.gen(function* inspect() {
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const audit = yield* accountAudit(token);
      const { account } = slot;
      const state = signInJournalState(token, account);
      assert.equal(yield* state, "absent");
      yield* audit.perform(
        account,
        "account.sign_in",
        Effect.succeed("applied")
      );
      assert.equal(yield* state, "applied");
      const sql = yield* SqlClient.SqlClient;
      const id = randomUUID();
      yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase)
      VALUES(${id},${token.pool},${token.generation},${account},'refresh','claimed')`;
      assert.equal(yield* state, "uncertain");
      yield* sql`UPDATE pool_account_audit SET outcome='uncertain',resolved_at=clock_timestamp() WHERE id=${id}`;
      assert.equal(yield* state, "uncertain");
      yield* sql`UPDATE pool_account_audit SET reconciled_at=clock_timestamp() WHERE id=${id}`;
      assert.equal(yield* state, "applied");
      yield* Effect.ignore(
        audit.perform(account, "account.sign_in", Effect.succeed("failed"))
      );
      assert.equal(yield* state, "absent");
    }).pipe(Effect.provide(postgres))
  );
});
