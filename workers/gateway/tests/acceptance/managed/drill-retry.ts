// A retry is a new attempt. A definite 429 may retry once, while uncertain
// provider work is never sent again and is charged conservatively.
import { Schema } from "effect";

import { chargeChecks } from "./charges.ts";
import type { Run } from "./context.ts";
import {
  allRows,
  common,
  logical,
  marker,
  summary,
  transmissions,
} from "./drill-lib.ts";
import type { Logical } from "./drill-lib.ts";
import { query } from "./pg.ts";
import type { PoolsInstance } from "./pools.ts";
import { send } from "./pools.ts";
import { sleep } from "./processes.ts";

const ACCOUNTS = new Set(["a1", "a2"]);

interface CaseResult {
  readonly name: string;
  readonly receipt: Schema.JsonObject;
}

const remember = (cases: CaseResult[], name: string, result: Logical) => {
  cases.push({ name, receipt: summary(result) });
};

const baseline = async (run: Run, socket: string, key: string) => {
  const result = await logical(run, socket, key, marker("ok"));
  common(run, "ok", result);
  run.check(
    "ok: one ok row, caller complete",
    result.rows.length === 1 &&
      result.rows[0]?.turn.status === "ok" &&
      result.answer.status === 200
  );
  return result;
};

const retry429 = async (run: Run, socket: string, key: string) => {
  const mark = marker("retry");
  run.setFaults([{ id: "r429", marker: mark, fault: "reject429", once: true }]);
  const result = await logical(run, socket, key, mark);
  run.setFaults([]);
  common(run, "retry429", result);
  const statuses = result.rows
    .map((row) => `${row.turn.status}:${row.turn.final}`)
    .toSorted();
  run.check(
    "retry429: two attempt rows, throttled non-final and ok final",
    statuses.join(",") === "ok:true,throttled:false",
    statuses
  );
  const accounts = result.transmissions.map((item) => item.account ?? "");
  run.check(
    "retry429: two transmissions on two different accounts, the first rejected",
    result.transmissions.length === 2 &&
      new Set(accounts).size === 2 &&
      accounts.every((account) => ACCOUNTS.has(account)) &&
      result.transmissions[0]?.outcome === "rejected_429",
    accounts
  );
  run.check(
    "retry429: caller gets the retried answer",
    result.answer.status === 200 && result.answer.end === "complete"
  );
  return { result, rejectedAccount: result.transmissions[0]?.account ?? "" };
};

const uncertainProviderFailure = async (
  run: Run,
  socket: string,
  key: string,
  label: "after" | "before"
) => {
  const mark = marker(label);
  const fault = label === "after" ? "after_first_byte" : "before_first_byte";
  run.setFaults([{ id: label, marker: mark, fault, once: true }]);
  const result = await logical(run, socket, key, mark, {
    stream: label === "after",
  });
  run.setFaults([]);
  common(run, label, result);
  run.check(
    `${label}: one transmission, no blind replay`,
    result.transmissions.length === 1,
    result.transmissions.map((item) => item.outcome)
  );
  const failed =
    result.rows.length === 1 &&
    ["failed", "interrupted"].includes(String(result.rows[0]?.turn.status));
  const callerFailed =
    label === "after"
      ? result.answer.status === 200 &&
        result.answer.bytes > 0 &&
        !result.answer.sawDone &&
        result.answer.end !== "complete"
      : result.answer.status >= 500;
  run.check(
    `${label}: one final failure and caller refusal`,
    failed && callerFailed,
    {
      answer: { status: result.answer.status, end: result.answer.end },
      rows: result.rows.map((row) => ({
        status: row.turn.status,
        final: row.turn.final,
      })),
    }
  );
  return result;
};

const crashRecovery = async (
  run: Run,
  owner: PoolsInstance,
  socket: string,
  key: string,
  cases: CaseResult[],
  charge: ReturnType<typeof chargeChecks>
) => {
  const mark = marker("crash");
  run.setFaults([
    {
      id: "crash",
      marker: mark,
      fault: "slow",
      chunks: 60,
      delayMs: 250,
      once: true,
    },
  ]);
  let killedAt = 0;
  const killed = Promise.withResolvers<undefined>();
  const pending = logical(run, socket, key, mark, {
    stream: true,
    settle: false,
    onChunk: (number) => {
      if (number === 2 && killedAt === 0) {
        killedAt = Date.now();
        if (!owner.writer.kill()) {
          killed.reject(new Error("Failed to kill streaming writer"));
          return;
        }
        killed.resolve(undefined);
      }
    },
  });
  await Promise.race([
    killed.promise,
    pending.then(() => {
      throw new Error("the crash stream ended before its owner was killed");
    }),
  ]);
  const result = await pending;
  run.setFaults([]);
  run.check(
    "crash: owner killed mid-stream, caller stream broken",
    killedAt > 0 && !result.answer.sawDone,
    { end: result.answer.end }
  );
  const pendingBeforeRecovery = result.rows.map((row) => ({
    where: row.where,
    status: row.turn.status,
  }));
  await sleep(7500);
  const successor = await run.launch("b");
  await run.ready(successor);
  await run.flushed();
  await charge("recovered interruption", result);
  const recovered = await logical(
    run,
    successor.socket,
    key,
    marker("noop-probe")
  );
  await charge("first request after recovery", recovered);
  const currentRows = await allRows(run);
  const crashRows = currentRows.filter((row) =>
    result.rows.some((original) => original.delivery === row.delivery)
  );
  const crashTransmissions = transmissions(run).filter(
    (item) => item.marker === mark
  );
  const crashEvidence = Schema.decodeUnknownSync(Schema.JsonObject)({
    killedAfterMs: killedAt - result.answer.startedAt,
    pendingBeforeRecovery,
    rows: crashRows.map((row) => ({
      where: row.where,
      status: row.turn.status,
      final: row.turn.final,
      input: row.turn.input,
      output: row.turn.output,
    })),
    transmissions: crashTransmissions.map((item) => ({
      account: item.account ?? null,
      outcome: item.outcome ?? null,
      path: item.path ?? null,
    })),
  });
  run.check(
    "crash: successor records the attempt once, interrupted, usage unknown, final",
    crashRows.length === 1 &&
      crashRows[0]?.where === "ledger" &&
      crashRows[0].turn.status === "interrupted" &&
      crashRows[0].turn.input === null &&
      crashRows[0].turn.output === null &&
      crashRows[0].turn.final,
    crashEvidence
  );
  run.check(
    "crash: no resend after recovery",
    crashTransmissions.filter((item) => item.path !== undefined).length === 1,
    crashTransmissions.length
  );
  common(run, "afterRecovery", recovered);
  run.check(
    "afterRecovery: the successor serves",
    recovered.answer.status === 200
  );
  remember(cases, "crash", {
    ...result,
    rows: crashRows,
    transmissions: crashTransmissions,
  });
  remember(cases, "afterRecovery", recovered);
};

const verifyDelivery = async (run: Run, logicalRequests: number) => {
  const { ledger, outbox } = await run.deliveries();
  const ids = ledger.map((row) => row.delivery);
  const finalRows = ledger.filter((row) => row.turn.final);
  run.check(
    "every attempt row delivered once, with nothing pending",
    new Set(ids).size === ids.length && outbox.length === 0,
    { ledgerRows: ids.length, pending: outbox.length }
  );
  run.check(
    "exactly one final row per logical request on the router side",
    finalRows.length === logicalRequests,
    { finals: finalRows.length, logicalRequests }
  );

  const first = await query<{ delivery: string }>(
    run.db,
    "SELECT delivery::text FROM ledger_attempts ORDER BY delivery LIMIT 1"
  );
  await query(
    run.db,
    "INSERT INTO gateway_outbox(delivery,bucket,turn,ready) SELECT delivery,bucket,turn,true FROM ledger_attempts WHERE delivery=$1::uuid",
    [first[0]?.delivery]
  );
  await run.flushed();
  const afterRedelivery = await run.deliveries();
  const successor = run.instances.at(-1);
  if (successor === undefined) {
    throw new Error("retry drill has no live pool owner");
  }
  const ready = await send(successor.socket, {
    method: "GET",
    path: "/readyz",
    timeoutMs: 5000,
  });
  run.check(
    "identical redelivery is dropped by deliveryId and the pool stays ready",
    afterRedelivery.ledger.length === ids.length &&
      new Set(afterRedelivery.ledger.map((row) => row.delivery)).size ===
        ids.length &&
      afterRedelivery.outbox.length === 0 &&
      ready.status === 200,
    {
      ledgerRows: afterRedelivery.ledger.length,
      pending: afterRedelivery.outbox.length,
      readyz: ready.status,
    }
  );
};

export const retryDrill = async (run: Run) => {
  const owner = await run.launch("a");
  await run.ready(owner);
  const key = await run.access.signIn({
    subject: "proof-retry-member",
    team: "t-retry",
  });
  const cases: CaseResult[] = [];
  const charge = chargeChecks(run);
  const baselineResult = await baseline(run, owner.socket, key);
  await charge("baseline", baselineResult);
  remember(cases, "baseline", baselineResult);
  const retryResult = await retry429(run, owner.socket, key);
  await charge("retry429", retryResult.result);
  remember(cases, "retry429", retryResult.result);
  const after = await uncertainProviderFailure(run, owner.socket, key, "after");
  await charge("afterFirstByte", after);
  remember(cases, "afterFirstByte", after);
  const before = await uncertainProviderFailure(
    run,
    owner.socket,
    key,
    "before"
  );
  await charge("beforeFirstByte", before);
  remember(cases, "beforeFirstByte", before);
  await crashRecovery(run, owner, owner.socket, key, cases, charge);
  await verifyDelivery(run, 6);
  await charge("identical delivery");
  return { cases };
};
