// A stream that outlives its owner's lease, with a real successor in both cases.
import type { Run } from "./context.ts";
import { allRows, logical, marker, transmissions } from "./drill-lib.ts";
import type { Logical } from "./drill-lib.ts";
import { query } from "./pg.ts";
import type { PoolsInstance } from "./pools.ts";
import { POOL } from "./pools.ts";
import { sleep } from "./processes.ts";

const STREAM = { chunks: 60, delayMs: 250 };
const SUCCESSOR_POLL_MS = 10;

interface Successor {
  readonly at: number;
  readonly generation: number;
}

const watchSuccessor = (run: Run, from: number) => {
  let cancelled = false;
  const poll = async (): Promise<Successor | null> => {
    if (cancelled) {
      return null;
    }
    const current = await run.lease();
    if (current !== undefined && current.generation > from) {
      return { at: Date.now(), generation: current.generation };
    }
    await sleep(SUCCESSOR_POLL_MS);
    return await poll();
  };
  const seen = poll();
  return { seen, cancel: () => (cancelled = true) };
};

const residual = (l: Logical, at: number | undefined, label: string) => {
  const after =
    at === undefined ? [] : l.answer.chunks.filter((chunk) => chunk.at > at);
  return {
    [`chunksAfter${label}`]: after.length,
    [`bytesAfter${label}`]: after.reduce(
      (total, chunk) => total + chunk.bytes,
      0
    ),
  };
};

const verdicts = async (
  run: Run,
  label: string,
  l: Logical,
  successorAt: number | undefined
) => {
  run.check(
    `${label}: caller sees an interruption`,
    l.answer.status === 200 &&
      l.answer.chunks.length >= 3 &&
      !l.answer.sawDone &&
      (l.answer.end === "aborted" || l.answer.end === "error"),
    { status: l.answer.status, end: l.answer.end }
  );
  const currentRows = await allRows(run);
  const rows = currentRows.filter((row) =>
    l.rows.some((original) => original.delivery === row.delivery)
  );
  const tx = transmissions(run).filter((item) => item.marker === l.marker);
  run.check(
    `${label}: one interrupted row with unknown usage, final`,
    rows.length === 1 &&
      rows[0]?.where === "ledger" &&
      rows[0].turn.status === "interrupted" &&
      rows[0].turn.input === null &&
      rows[0].turn.output === null &&
      rows[0].turn.final,
    rows.map((row) => ({
      where: row.where,
      status: row.turn.status,
      input: row.turn.input,
      output: row.turn.output,
      final: row.turn.final,
    }))
  );
  run.check(
    `${label}: no replay in the stub log`,
    tx.length === 1,
    tx.map((item) => ({ account: item.account, outcome: item.outcome }))
  );
  const sent = transmissions(run).filter(
    (item) =>
      item.seq === tx[0]?.seq &&
      (item.outcome === "chunk" || item.outcome === "closed_by_peer")
  );
  const chunksAfterTakeover =
    successorAt === undefined
      ? null
      : l.answer.chunks.filter((chunk) => chunk.at > successorAt).length;
  return {
    rows: rows.length,
    stubChunksSent: sent.filter((item) => item.outcome === "chunk").length,
    callerChunks: l.answer.chunks.length,
    callerChunksAfterTakeoverObservation: chunksAfterTakeover,
  };
};

const awaitSuccessor = async (watch: ReturnType<typeof watchSuccessor>) => {
  const expired = Promise.withResolvers<null>();
  const timer = setTimeout(() => {
    expired.resolve(null);
  }, 20_000);
  try {
    return await Promise.race([watch.seen, expired.promise]);
  } finally {
    clearTimeout(timer);
  }
};

const takenVariant = async (run: Run, key: string, owner: PoolsInstance) => {
  const lease = await run.lease();
  const initialGeneration = lease?.generation ?? 0;
  const mark = marker("taken");
  run.setFaults([
    { id: "taken", marker: mark, fault: "slow", ...STREAM, once: true },
  ]);
  const watch = watchSuccessor(run, initialGeneration);
  let expiredAt = 0;
  let successorStart: Promise<Replacement | null> | undefined;
  const logicalRequest = await logical(run, owner.socket, key, mark, {
    stream: true,
    timeoutMs: 240_000,
    settle: false,
    onChunk: (number) => {
      if (number === 3 && expiredAt === 0) {
        owner.writer.expect("expired");
        expiredAt = Date.now();
        successorStart = query(
          run.db,
          "UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool=$1",
          [POOL]
        )
          .then(async () => await replacement(run, "b"))
          .catch(() => null);
      }
    },
  }).catch(() => {
    watch.cancel();
    throw new Error("lease-loss stream or takeover failed");
  });
  if (successorStart === undefined) {
    watch.cancel();
    throw new Error("the taken stream never reached its third chunk");
  }
  const started = await successorStart;
  if (started === null) {
    watch.cancel();
    throw new Error("the taken successor failed before starting");
  }
  const successorOwner = started.owner;
  if (successorOwner === undefined) {
    watch.cancel();
    throw new Error("the taken successor was blocked by a stale worker name");
  }
  const successor = await awaitSuccessor(watch);
  watch.cancel();
  run.setFaults([]);
  await run.ready(successorOwner);
  await run.flushed();
  const measured = await verdicts(run, "taken", logicalRequest, successor?.at);
  const result = {
    ...measured,
    expiredAfterMs: expiredAt - logicalRequest.answer.startedAt,
    successorAfterExpiryMs:
      successor === null ? null : successor.at - expiredAt,
    callerEndedAfterSuccessorMs:
      successor === null ? null : logicalRequest.answer.endedAt - successor.at,
    ...residual(logicalRequest, successor?.at, "Successor"),
    ownerExited: !owner.process.running(),
  };
  run.check(
    "taken: a second generation held the lease",
    successor !== null,
    successor
  );
  run.check(
    "taken: no stale provider chunk reached the caller after takeover",
    measured.callerChunksAfterTakeoverObservation === 0,
    measured
  );
  run.check("taken: the stale owner stopped", !owner.process.running());
  run.log(`taken residual ${JSON.stringify(result)}`);
  return result;
};

interface Replacement {
  readonly owner: PoolsInstance | undefined;
  readonly attempts: number;
  readonly blockedMs: number;
}

const replacement = async (run: Run, label = "c"): Promise<Replacement> => {
  const started = Date.now();
  const attempt = async (number: number): Promise<Replacement> => {
    if (number > 45) {
      return {
        owner: undefined,
        attempts: 45,
        blockedMs: Date.now() - started,
      };
    }
    const prior = await run.lease();
    const candidate = await run.launch(
      number === 1 ? label : `${label}${number}`
    );
    await sleep(4000);
    if (candidate.process.running()) {
      return {
        owner: candidate,
        attempts: number,
        blockedMs: Date.now() - started,
      };
    }
    const refused = candidate.process
      .output()
      .includes("WORKER_NAMESPACE_CONFLICT");
    const after = await run.lease();
    if (!refused || !prior || after?.generation !== prior.generation) {
      throw new Error(
        `successor ${candidate.label} exited without a namespace conflict`
      );
    }
    candidate.writer.expect("conflict");
    run.log(`successor attempt ${number} exited (WORKER_NAMESPACE_CONFLICT)`);
    return await attempt(number + 1);
  };
  return await attempt(1);
};

const pausedVariant = async (run: Run, key: string, owner: PoolsInstance) => {
  const lease = await run.lease();
  const initialGeneration = lease?.generation ?? 0;
  const mark = marker("paused");
  run.setFaults([
    { id: "paused", marker: mark, fault: "slow", ...STREAM, once: true },
  ]);
  let pausedAt = 0;
  const paused = Promise.withResolvers<undefined>();
  const logicalPromise = logical(run, owner.socket, key, mark, {
    stream: true,
    timeoutMs: 240_000,
    settle: false,
    onChunk: (number) => {
      if (number === 3 && pausedAt === 0) {
        pausedAt = Date.now();
        if (!owner.writer.freeze()) {
          paused.reject(new Error("Failed to freeze writer"));
          return;
        }
        paused.resolve(undefined);
      }
    },
  });
  await Promise.race([
    paused.promise,
    logicalPromise.then(() => {
      throw new Error("the paused stream ended before its third chunk");
    }),
  ]);
  await sleep(7000);
  const watch = watchSuccessor(run, initialGeneration);
  const started = Date.now();
  let next: Replacement;
  try {
    next = await replacement(run);
  } catch (error) {
    watch.cancel();
    owner.process.signal("SIGCONT");
    throw error;
  }
  const successorOwner = next.owner;
  if (successorOwner === undefined) {
    watch.cancel();
    owner.process.signal("SIGCONT");
    await logicalPromise;
    run.check(
      "paused: a successor could register within 180 s of the owner stopping",
      false,
      { attempts: next.attempts }
    );
    return { attempts: next.attempts, blockedMs: Date.now() - started };
  }
  const successor = await awaitSuccessor(watch);
  watch.cancel();
  run.registration(next.attempts - 1, Math.max(0, next.blockedMs - 4000));
  const resumedAt = Date.now();
  owner.process.signal("SIGCONT");
  const logicalRequest = await logicalPromise;
  run.check(
    "paused: caller remained connected until resume",
    logicalRequest.answer.endedAt >= resumedAt &&
      pausedAt > 0 &&
      pausedAt < resumedAt,
    { pausedAt, resumedAt, endedAt: logicalRequest.answer.endedAt }
  );
  run.setFaults([]);
  await run.ready(successorOwner);
  await run.flushed();
  const measured = await verdicts(run, "paused", logicalRequest, successor?.at);
  const result = {
    ...measured,
    pausedAfterMs: pausedAt - logicalRequest.answer.startedAt,
    successorAfterPauseMs: successor === null ? null : successor.at - pausedAt,
    callerEndedAfterResumeMs: logicalRequest.answer.endedAt - resumedAt,
    successorBlockedByStaleName: {
      attempts: next.attempts,
      blockedMs: next.blockedMs - 4000,
    },
    ...residual(logicalRequest, successor?.at, "Successor"),
    ...residual(logicalRequest, resumedAt, "Resume"),
    ownerExited: !owner.process.running(),
  };
  run.check(
    "paused: a second generation held the lease while the owner was stopped",
    successor !== null,
    successor
  );
  run.check(
    "paused: no stale provider chunk reached the caller after takeover",
    successor !== null && measured.callerChunksAfterTakeoverObservation === 0,
    measured
  );
  run.log(`paused residual ${JSON.stringify(result)}`);
  await sleep(3000);
  run.check("paused: the resumed owner stopped", !owner.process.running());
  return result;
};

export const leaseDrill = async (run: Run) => {
  const owner = await run.launch("a");
  await run.ready(owner);
  const key = await run.access.signIn({
    subject: "proof-lease-member",
    team: "t-lease",
  });
  const taken = await takenVariant(run, key, owner);
  const successor = run.instances.at(-1);
  if (successor === undefined) {
    throw new Error("the taken variant did not launch a successor");
  }
  const paused = await pausedVariant(run, key, successor);
  return { taken, paused };
};
