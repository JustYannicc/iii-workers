// Exercise both sides of the durable write intent. A drain that times out
// must not write. A write whose owner dies in flight must not be retried.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Run } from "./context.ts";
import { logical, marker, transmissions } from "./drill-lib.ts";
import {
  observe,
  readPutEvents,
  swapCredential,
  waitForVaultPaused,
} from "./drill-swap-vault.ts";
import { query } from "./pg.ts";
import type { PoolsInstance } from "./pools.ts";
import { POOL } from "./pools.ts";
import { until } from "./processes.ts";

const journal = async (run: Run, account: string) => {
  const [row] = await query<{ phase: string; outcome: string | null }>(
    run.db,
    "SELECT phase,outcome FROM pool_account_audit WHERE pool=$1 AND account=$2 ORDER BY started_at DESC LIMIT 1",
    [POOL, account]
  );
  return row;
};

const rotate = async (run: Run, owner: PoolsInstance, account: string) => {
  const expected = run.files.accountSecrets[account];
  assert.ok(expected !== undefined);
  return await swapCredential(
    run,
    owner.socket,
    account,
    expected,
    randomBytes(48).toString("base64url")
  );
};

export const timeoutSwap = async (
  run: Run,
  owner: PoolsInstance,
  key: string
) => {
  const mark = marker("timeout");
  const writes = readPutEvents(run).length;
  run.setFaults([
    { id: mark, marker: mark, fault: "slow", chunks: 32, delayMs: 220 },
  ]);
  const ready = Promise.withResolvers<undefined>();
  const live = logical(run, owner.socket, key, mark, {
    stream: true,
    onChunk: (n) => {
      if (n === 2) {
        ready.resolve(undefined);
      }
    },
  });
  await Promise.race([ready.promise, live]);
  const account = transmissions(run).find(
    (tx) => tx.marker === mark && tx.outcome === "first_byte"
  )?.account;
  assert.ok(account !== undefined, "no live account to drain");
  const answer = await rotate(run, owner, account);
  const at = Date.now();
  const row = await journal(run, account);
  const stream = await live;
  run.setFaults([]);
  run.check(
    "drain timeout abandons rotation without writing while the caller keeps streaming",
    answer.status === 409 &&
      answer.body ===
        JSON.stringify({ status: "not_rotated", reason: "drain_timeout" }) &&
      row?.phase === "abandoned" &&
      row.outcome === "abandoned" &&
      stream.answer.sawDone &&
      stream.answer.end === "complete" &&
      stream.answer.chunks.some((c) => c.at > at) &&
      readPutEvents(run).length === writes,
    { account, status: answer.status, row }
  );
};

export const crashSwap = async (
  run: Run,
  owner: PoolsInstance,
  account: string,
  key: string
) => {
  const pause = path.join(run.runDir, "vault-pause");
  rmSync(path.join(run.runDir, "vault-paused"), { force: true });
  const writes = () =>
    readPutEvents(run).filter((event) => event.name === `pool.${account}`)
      .length;
  const before = writes();
  writeFileSync(pause, "pause", { mode: 0o600 });
  const result = observe(rotate(run, owner, account));
  try {
    await waitForVaultPaused(run);
    const row = await journal(run, account);
    assert.ok(
      row?.phase === "pending" && row.outcome === null && writes() === before,
      "expected pending before owner exit"
    );
    assert.ok(owner.process.signal("SIGKILL"));
    await owner.process.stop();
  } finally {
    rmSync(pause, { force: true });
  }
  const response = await result;
  await until(
    "in-flight vault write",
    () => (writes() > before ? true : undefined),
    10_000
  );
  await until(
    "dead owner's lease expiry",
    async () => {
      const lease = await run.lease();
      return lease?.expired === true ? true : undefined;
    },
    35_000
  );
  const successor = await run.launch("recovery");
  await run.ready(successor);
  const recovered = await journal(run, account);
  const probe = await logical(run, successor.socket, key, marker("recovered"));
  const [sent] = probe.transmissions;
  run.check(
    "replacement quarantines the uncertain slot and never repeats the in-flight write",
    !response.ok &&
      recovered?.outcome === "uncertain" &&
      writes() === before + 1 &&
      probe.answer.status === 200 &&
      probe.transmissions.length === 1 &&
      sent?.account !== undefined &&
      sent.account !== account,
    { account, recovered, writes: writes() - before, routed: sent?.account }
  );
};
