import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Run } from "./context.ts";
import { allRows, chatBody, logical, marker } from "./drill-lib.ts";
import {
  observe,
  postSocket,
  readPutEvents,
  swapCredential,
  vaultRequest,
} from "./drill-swap-vault.ts";
import { query } from "./pg.ts";
import { POOL, send } from "./pools.ts";
import type { PoolsInstance } from "./pools.ts";
import { until } from "./processes.ts";
import { observeRenewal, prepareSampling } from "./renewal-watch.ts";

const journal = async (run: Run, account: string) => {
  const rows = await query<{
    phase: string;
    outcome: string | null;
    tagged: boolean;
    reconciled: boolean;
    resolved: boolean;
  }>(
    run.db,
    `SELECT phase,outcome,claim_digest LIKE 'pool-v1.commit.%' AS tagged,
      reconciled_at IS NOT NULL AS reconciled, resolved_at IS NOT NULL AS resolved
      FROM pool_account_audit WHERE pool=$1 AND account=$2 AND operation='refresh'`,
    [POOL, account]
  );
  assert.equal(rows.length, 1, "one refresh intent per account");
  const [row] = rows;
  assert.ok(row);
  return row;
};

const writes = (run: Run, account: string) =>
  readPutEvents(run).filter((event) => event.name === `pool.${account}`).length;

// Stand in for the proxy and issuer. The writer sees only opaque values.
// A claim identifies the slot, but contains neither old nor new grant.
const claim = async (run: Run, owner: PoolsInstance, account: string) => {
  const initial = run.files.accountSecrets[account];
  assert.ok(initial !== undefined);
  const identity = randomBytes(48).toString("base64url");
  const response = await swapCredential(
    run,
    owner.socket,
    account,
    initial,
    identity,
    "claim"
  );
  assert.ok(
    response.status === 200 && response.body === "swapped",
    "claim refused"
  );
  const row = await journal(run, account);
  assert.ok(
    row.phase === "claimed" &&
      row.outcome === null &&
      !row.tagged &&
      writes(run, account) === 2,
    "claim was not durable"
  );
  return identity;
};

const kill = async (owner: PoolsInstance) => {
  assert.ok(owner.writer.kill());
  await owner.process.stop();
};

const interruptCommit = async (
  run: Run,
  owner: PoolsInstance,
  identity: string,
  replacement: string
) => {
  const hold = path.join(run.runDir, "hold-readback");
  writeFileSync(hold, "pause");
  const result = observe(
    swapCredential(run, owner.socket, "a2", identity, replacement, "commit")
  );
  try {
    await until(
      "replacement-read",
      () =>
        existsSync(path.join(run.runDir, "reading-replacement"))
          ? true
          : undefined,
      10_000,
      20
    );
    const row = await journal(run, "a2");
    assert.ok(
      row.phase === "pending" &&
        row.tagged &&
        row.outcome === null &&
        writes(run, "a2") === 3,
      "commit not pending at readback"
    );
    await kill(owner);
  } finally {
    rmSync(hold, { force: true });
  }
  const response = await result;
  assert.ok(!response.ok, "commit unexpectedly acknowledged");
};

const restart = async (run: Run, label: string, identity: string) => {
  await until(
    "lease-expiry",
    async () => {
      const lease = await run.lease();
      return lease?.expired === true ? true : undefined;
    },
    35_000
  );
  const since = Date.now();
  const owner = await run.launch(label);
  const dir = path.join(run.runDir, "provider");
  const proof = path.join(dir, "readback-result");
  rmSync(proof, { force: true });
  writeFileSync(
    path.join(dir, "readback.json"),
    JSON.stringify({
      account: "a1",
      socket: owner.socket,
      digest: createHash("sha256").update(identity).digest("hex"),
    })
  );
  await run.ready(owner);
  const row = await journal(run, "a1");
  const read = await vaultRequest(
    run.files.proxyKey,
    owner.socket,
    "a1",
    "",
    "",
    {}
  );
  run.check(
    "claim survived and only a readiness probe can read it",
    readFileSync(proof, "utf-8") === "true" &&
      read.status === 403 &&
      row.phase === "claimed" &&
      row.outcome === "uncertain" &&
      !row.reconciled &&
      row.resolved &&
      writes(run, "a1") === 2,
    row
  );
  return { owner, since };
};

// No other slot offers this model. A prior routing pin cannot hide
// accidental admission of the interrupted slot.
const probeSlot = async (
  run: Run,
  owner: PoolsInstance,
  key: string,
  held: boolean
) => {
  const mark = marker("renewal-slot");
  const earlier = await allRows(run);
  const before = new Set(earlier.map((row) => row.delivery));
  const added = async () => {
    const rows = await allRows(run);
    return rows.filter((row) => !before.has(row.delivery));
  };
  const answer = await send(owner.socket, {
    path: "/v1/chat/completions",
    key,
    body: {
      ...chatBody(run, mark, false),
      model: "held-model",
      prompt_cache_key: mark,
    },
  });
  if (held) {
    // A refusal gets its record about a second later. The next request must not
    // take it for one of its own.
    await until(
      "refusal-recorded",
      async () => {
        const rows = await added();
        return rows.length > 0 ? true : undefined;
      },
      30_000
    );
  }
  await run.flushed();
  const requests = run.transmissions().filter((row) => row.marker === mark);
  run.check(
    held
      ? "held slot refuses before dispatch"
      : "slot serves before the interrupted exchange",
    held
      ? answer.inventoryRefusal && requests.length === 0
      : answer.status === 200 &&
          requests.length === 1 &&
          requests[0]?.account === "a1",
    { status: answer.status, dispatches: requests.length }
  );
  if (held) {
    const rows = await added();
    run.check(
      "the held slot's refusal has one record of its own",
      rows.length === 1 &&
        rows[0]?.turn.model === "held-model" &&
        rows[0].turn.status === "failed" &&
        rows[0].turn.final,
      rows.map(({ turn }) => ({ model: turn.model, status: turn.status }))
    );
  }
};

const serving = async (run: Run, owner: PoolsInstance, key: string) => {
  await probeSlot(run, owner, key, true);
  const request = await logical(
    run,
    owner.socket,
    key,
    marker("after-renewal")
  );
  run.check(
    "only the serving peer receives the request, once",
    request.answer.status === 200 &&
      request.transmissions.length === 1 &&
      request.transmissions[0]?.account === "a2" &&
      request.rows.length === 1 &&
      request.rows[0]?.turn.status === "ok"
  );
};

export const renewalDrill = async (run: Run) => {
  const enable = await prepareSampling(run);
  const observeWatch = observeRenewal(run);
  const first = await run.launch("claim");
  await run.ready(first);
  const key = await run.access.signIn({
    subject: "member-renewal",
    team: "t-one",
  });
  await enable();
  await probeSlot(run, first, key, false);
  const identity = await claim(run, first, "a1");
  // A rotating issuer has consumed the original. Lose the response.
  const exchange = async (account: string) => {
    const socket = run.files.env.POOL_PROXY_SOCKET;
    assert.ok(socket !== undefined);
    const reply = await postSocket(
      socket,
      "/fixture/exchange",
      run.files.proxyKey,
      {},
      { account }
    );
    assert.ok(
      reply.status === 200 && reply.body.length === 64,
      "synthetic exchange failed"
    );
    return reply.body;
  };
  await exchange("a1");
  await kill(first);
  const second = await restart(run, "commit", identity);
  await serving(run, second.owner, key);
  await observeWatch(second.since);
  const next = await claim(run, second.owner, "a2");
  const replacement = await exchange("a2");
  await interruptCommit(run, second.owner, next, replacement);
  const final = await restart(run, "recovery", identity);
  const row = await journal(run, "a2");
  const read = await vaultRequest(
    run.files.proxyKey,
    final.owner.socket,
    "a2",
    "",
    "",
    {}
  );
  run.check(
    "confirmed replacement survived without replay",
    row.outcome === "applied" &&
      row.resolved &&
      read.status === 200 &&
      read.body === replacement &&
      writes(run, "a2") === 3,
    row
  );
  await serving(run, final.owner, key);
  await observeWatch(final.since);
  run.check(
    "one exchange per slot, no repeated write or transmission",
    readFileSync(path.join(run.runDir, "provider", "exchanges"), "utf-8") ===
      "a1\na2\n" &&
      writes(run, "a1") === 2 &&
      writes(run, "a2") === 3 &&
      run.transmissions().length === 3
  );
};
