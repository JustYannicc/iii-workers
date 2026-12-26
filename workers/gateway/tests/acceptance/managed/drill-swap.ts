// A credential swap on an account with a live stream. The request enters the
// real pools worker and the write enters its real vault socket.
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { Run } from "./context.ts";
import { logical, marker } from "./drill-lib.ts";
import type { Logical } from "./drill-lib.ts";
import {
  observe,
  readPutEvents,
  requestCompletionAt,
  swapCredential,
  waitForDraining,
  waitForVaultPaused,
} from "./drill-swap-vault.ts";
import type { Observed } from "./drill-swap-vault.ts";
import { query } from "./pg.ts";
import { POOL } from "./pools.ts";
import { timeoutSwap, crashSwap } from "./swap-recovery.ts";

const selectedAccount = (turn: Logical) => {
  const [entry] = turn.transmissions;
  return entry === undefined
    ? ""
    : Schema.decodeUnknownSync(Schema.Struct({ account: Schema.String }))(entry)
        .account;
};

const baselineForSwap = async (run: Run, socket: string, key: string) => {
  const baseline = await logical(run, socket, key, marker("swap-pin"));
  const account = selectedAccount(baseline);
  const oldSecret = run.files.accountSecrets[account];
  run.check(
    "baseline selects a configured account with a known synthetic credential",
    oldSecret !== undefined && baseline.answer.status === 200,
    { account, answer: baseline.answer.status }
  );
  return { account, baseline, oldSecret };
};

const checkDraining = (
  run: Run,
  account: string,
  drain: { readonly phase: string; readonly outcome: string | null },
  during: Logical
) => {
  run.check(
    "rotation records draining while the stream is live",
    drain.phase === "draining" && drain.outcome === null,
    drain
  );
  run.check(
    "new traffic avoids the account while its credential is draining",
    during.answer.status === 200 &&
      during.transmissions.length === 1 &&
      selectedAccount(during) !== account,
    {
      heldAccount: account,
      status: during.answer.status,
      routedAccount: selectedAccount(during),
    }
  );
};

const checkBeforePut = (
  run: Run,
  live: Logical,
  account: string,
  pending:
    | { readonly phase: string; readonly outcome: string | null }
    | undefined,
  providerCompletedAt: number | undefined,
  pausedAt: number,
  putsBefore: number,
  putsWhilePaused: number
) => {
  const pass =
    live.answer.status === 200 &&
    live.answer.end === "complete" &&
    live.answer.sawDone &&
    selectedAccount(live) === account &&
    pending?.phase === "pending" &&
    pending.outcome === null &&
    providerCompletedAt !== undefined &&
    pausedAt >= providerCompletedAt &&
    putsWhilePaused === putsBefore;
  run.check(
    "the vault reaches pending only after the stream ends, before its put",
    pass,
    {
      status: live.answer.status,
      end: live.answer.end,
      providerCompletedAt,
      pausedAt,
      journal: pending,
      putsBefore,
      putsWhilePaused,
    }
  );
};

const checkApplied = (
  run: Run,
  answer: { readonly status: number; readonly body: string },
  final:
    | { readonly phase: string; readonly outcome: string | null }
    | undefined,
  writesBefore: number,
  writesAfter: number,
  latestWriteAt: number | undefined,
  pausedAt: number
) => {
  const applied =
    answer.status === 200 &&
    answer.body === "swapped" &&
    final?.phase === "pending" &&
    final.outcome === "applied" &&
    writesAfter === writesBefore + 1 &&
    (latestWriteAt ?? 0) >= pausedAt;
  run.check(
    "rotation applies after the live hold settles and the write completes",
    applied,
    {
      status: answer.status,
      journal: final,
      writesBefore,
      writesAfter,
      pausedAt,
    }
  );
  return applied;
};

const liveSwap = async (
  run: Run,
  socket: string,
  key: string,
  account: string,
  oldSecret: string
) => {
  const mark = marker("swap-live");
  const duringMark = marker("swap-during-drain");
  const nextSecret = "synthetic-swapped-envelope-".padEnd(64, "x");
  const matchingPuts = () =>
    readPutEvents(run).filter((event) => event.name === `pool.${account}`);
  const putsBefore = matchingPuts().length;
  const pauseFile = path.join(run.runDir, "vault-pause");
  const pausedFile = path.join(run.runDir, "vault-paused");
  rmSync(pauseFile, { force: true });
  rmSync(pausedFile, { force: true });
  run.setFaults([
    {
      id: "credential-swap-stream",
      marker: mark,
      account,
      fault: "slow",
      chunks: 12,
      delayMs: 200,
      once: true,
    },
  ]);

  let swap:
    | Promise<Observed<Awaited<ReturnType<typeof swapCredential>>>>
    | undefined;
  let draining:
    | Promise<
        Observed<{ readonly phase: string; readonly outcome: string | null }>
      >
    | undefined;
  let during: Promise<Observed<Logical>> | undefined;
  let paused: Promise<Observed<number>> | undefined;
  const live = await logical(run, socket, key, mark, {
    stream: true,
    settle: false,
    onChunk: (count) => {
      if (count !== 2 || swap !== undefined) {
        return;
      }
      writeFileSync(pauseFile, "pause", { mode: 0o600 });
      swap = observe(
        swapCredential(run, socket, account, oldSecret, nextSecret)
      );
      draining = observe(waitForDraining(run, account));
      during = observe(
        draining.then(async (result) => {
          if (!result.ok) {
            throw new Error("credential drain was not observed");
          }
          return await logical(run, socket, key, duringMark, {
            settle: false,
          });
        })
      );
      paused = observe(waitForVaultPaused(run));
    },
  });

  if (
    swap === undefined ||
    draining === undefined ||
    during === undefined ||
    paused === undefined
  ) {
    run.check("the live request reached the account before rotation", false, {
      chunks: live.answer.chunks.length,
      account,
    });
    return { live };
  }
  run.setFaults([]);
  const [drainResult, duringResult, pausedResult] = await Promise.all([
    draining,
    during,
    paused,
  ]);
  if (!drainResult.ok || !duringResult.ok || !pausedResult.ok) {
    rmSync(pauseFile, { force: true });
    const failed = [drainResult, pausedResult, duringResult].find(
      (result) => !result.ok
    );
    throw new Error("credential swap evidence could not be read", {
      cause: failed?.error,
    });
  }
  const pausedAt = pausedResult.value;
  const pending = await query<{ phase: string; outcome: string | null }>(
    run.db,
    `SELECT phase, outcome FROM pool_account_audit
     WHERE pool = $1 AND account = $2 AND operation = 'account.sign_in'
     ORDER BY started_at DESC LIMIT 1`,
    [POOL, account]
  );
  const providerCompletedAt = requestCompletionAt(run, mark);
  checkDraining(run, account, drainResult.value, duringResult.value);
  checkBeforePut(
    run,
    live,
    account,
    pending[0],
    providerCompletedAt,
    pausedAt,
    putsBefore,
    matchingPuts().length
  );

  rmSync(pauseFile, { force: true });
  const swapResult = await swap;
  if (!swapResult.ok) {
    throw new Error("credential swap failed", { cause: swapResult.error });
  }
  const answer = swapResult.value;
  const final = await query<{ phase: string; outcome: string | null }>(
    run.db,
    `SELECT phase, outcome FROM pool_account_audit
     WHERE pool = $1 AND account = $2 AND operation = 'account.sign_in'
     ORDER BY started_at DESC LIMIT 1`,
    [POOL, account]
  );
  const writesAfter = matchingPuts();
  const applied = checkApplied(
    run,
    answer,
    final[0],
    putsBefore,
    writesAfter.length,
    writesAfter.at(-1)?.at,
    pausedAt
  );
  if (applied) {
    run.files.accountSecrets[account] = nextSecret;
  }
  await run.flushed();
  return {
    live: {
      status: live.answer.status,
      end: live.answer.end,
      chunks: live.answer.chunks.length,
    },
    during: {
      status: duringResult.value.answer.status,
      account: selectedAccount(duringResult.value),
    },
    swap: { status: answer.status, journal: final[0] },
  };
};

export const swapDrill = async (run: Run) => {
  const a = await run.launch("a");
  await run.ready(a);
  const key = await run.access.signIn({
    subject: "member-swap",
    team: "t-swap",
  });
  const setup = await baselineForSwap(run, a.socket, key);
  if (setup.oldSecret === undefined) {
    return {
      baselineAccount: setup.account,
      swap: "blocked: no synthetic credential",
    };
  }
  const swap = await liveSwap(
    run,
    a.socket,
    key,
    setup.account,
    setup.oldSecret
  );
  if (run.assertions.every((item) => item.pass)) {
    await timeoutSwap(run, a, key);
    await crashSwap(run, a, setup.account, key);
  }
  return {
    account: setup.account,
    baseline: setup.baseline.answer.status,
    ...swap,
  };
};
