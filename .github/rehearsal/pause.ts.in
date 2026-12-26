// Linux runner only. Descriptor 3 carries fixed labels and measurements.
// The general worker output, request data and service logs stay disposable.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeSync,
} from "node:fs";
import { request } from "node:http";
import { loadavg } from "node:os";
import path from "node:path";

import { scan } from "../managed/canary.ts";
import { openRun } from "../managed/context.ts";
import type { Run } from "../managed/context.ts";
import {
  allRows,
  chatBody,
  logical,
  transmissions,
} from "../managed/drill-lib.ts";
import { query } from "../managed/pg.ts";
import { waitReady } from "../managed/pools.ts";
import type { PoolsInstance } from "../managed/pools.ts";
import { sleep, stopAll, until } from "../managed/processes.ts";
import { survivors } from "../managed/survivors.ts";

type Measure =
  | string
  | number
  | boolean
  | null
  | undefined
  | Readonly<Record<string, number | boolean>>;
const report = (data: Readonly<Record<string, Measure>>) => {
  writeSync(3, `${JSON.stringify(data)}\n`);
};

interface Pool {
  run: Run;
  writer: PoolsInstance;
  key: string;
}

const verifyTraffic = async ({ run, writer, key }: Pool, label: string) => {
  const turn = await logical(run, writer.socket, key, label);
  const [row] = turn.rows;
  const ok =
    turn.answer.status === 200 &&
    turn.answer.end === "complete" &&
    turn.transmissions.length === 1 &&
    turn.rows.length === 1 &&
    row?.where === "ledger" &&
    row.turn.final &&
    row.turn.status === "ok";
  return { ok, start: turn.answer.startedAt, end: turn.answer.endedAt };
};

const attempt = async (
  { run, writer, key }: Pool,
  label: string,
  delay: number
) => {
  await sleep(delay);
  const start = performance.now();
  const answer = Promise.withResolvers<{
    status: number;
    unavailable: boolean;
    retry: boolean;
  }>();
  const closed = () => {
    answer.resolve({ status: 0, unavailable: false, retry: false });
  };
  const req = request(
    {
      socketPath: writer.socket,
      method: "POST",
      path: "/v1/chat/completions",
      agent: false,
      timeout: 18_000,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        connection: "close",
      },
    },
    (res) => {
      let data = "";
      res.on("data", (chunk: Buffer) => {
        data = (data + chunk.toString("utf-8")).slice(-256);
      });
      res.on("error", closed);
      res.on("end", () => {
        answer.resolve({
          status: res.statusCode ?? 0,
          unavailable:
            res.complete &&
            data === '{"error":{"code":"unavailable","message":"unavailable"}}',
          retry: res.headers["retry-after"] === "1",
        });
      });
    }
  );
  req.on("error", closed);
  req.on("timeout", () => {
    req.destroy();
    closed();
  });
  req.end(JSON.stringify(chatBody(run, label, false)));
  return {
    ...(await answer.promise),
    ms: Math.round(performance.now() - start),
  };
};

const waitForPhase = async (run: Run) =>
  await until(
    "renewal phase",
    async () => {
      const [row] = await query<{ age: number }>(
        run.db,
        "SELECT 30000-floor(extract(epoch FROM expires_at-clock_timestamp())*1000)::int AS age FROM pool_leases"
      );
      return row && row.age >= 4000 && row.age < 4500 ? row.age : undefined;
    },
    20_000,
    50
  );

const verifyAccounting = async (
  run: Run,
  expectedTurns: number,
  seconds: number
) => {
  await run.flushed();
  const rows = await allRows(run);
  const sent = transmissions(run);
  const accounting =
    rows.length === expectedTurns &&
    sent.length === expectedTurns &&
    rows.every(
      (row) =>
        row.where === "ledger" && row.turn.final && row.turn.status === "ok"
    ) &&
    new Set(rows.map((row) => row.delivery)).size === expectedTurns &&
    new Set(sent.map((row) => row.marker)).size === expectedTurns;
  report({ seconds, accounting, rows: rows.length, sends: sent.length });
  return accounting;
};

const suspend = async (run: Run, seconds: number) => {
  const controller = spawn(
    "python3",
    [
      "-IBS",
      path.join(import.meta.dirname, "pause-cluster.py"),
      run.runDir,
      String(run.cluster.port),
      String(seconds),
    ],
    { timeout: 40_000, stdio: ["ignore", "pipe", "inherit"] }
  );
  let output = "";
  controller.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf-8");
  });
  await once(controller, "close");
  return controller.exitCode === 0 ? output : "";
};
const timing = (observed: string, seconds: number) => {
  const [elapsedMs, resumed] = observed.trim().split(" ").map(Number);
  assert.ok(
    elapsedMs !== undefined &&
      resumed !== undefined &&
      Number.isSafeInteger(resumed) &&
      elapsedMs >= seconds * 1000 &&
      elapsedMs < seconds * 1000 + 1000
  );
  return { elapsedMs, resumed };
};
const trial = async (pool: Pool, seconds: number, expectedTurns: number) => {
  const { run, writer } = pool;
  const before = await run.lease();
  assert.ok(before && !before.expired && before.generation === 1);
  const phaseMs = await waitForPhase(run);
  const [load] = loadavg();
  const start = performance.now();
  let exitMs: number | undefined;
  const exited = () => {
    exitMs = Math.round(performance.now() - start);
  };
  writer.process.child.once("exit", exited);
  const resume = suspend(run, seconds);
  const marker = path.join(run.runDir, `paused-${seconds}`);
  const paused = await until(
    "postmaster stopped",
    () => (existsSync(marker) ? true : undefined),
    5000,
    10
  ).catch(() => false);
  if (!paused) {
    await resume;
    throw new Error("database pause failed");
  }
  const [early, late, observed] = await Promise.all([
    attempt(pool, "early", 200),
    attempt(pool, "late", seconds === 5 ? 3300 : 7000),
    resume,
  ]);
  writer.process.child.off("exit", exited);
  assert.ok(observed);
  const { elapsedMs, resumed } = timing(observed, seconds);
  const caller = [early, late].every(
    (reply) => reply.status === 503 && reply.unavailable && reply.retry
  );
  report({ seconds, phaseMs, elapsedMs, load, early, late, caller });
  const { child } = writer.process;
  let continuity = false;
  if (seconds === 28) {
    continuity =
      child.exitCode === 82 &&
      child.signalCode === null &&
      exitMs !== undefined &&
      Math.abs(exitMs + phaseMs - 25_000) < 1500;
    report({
      seconds,
      continuity,
      exitMs,
      code: child.exitCode,
      signal: child.signalCode,
    });
  } else {
    await waitReady(writer, 30_000);
    const after = await run.lease();
    const response = await verifyTraffic(pool, `resumed-${seconds}`);
    continuity =
      writer.process.running() &&
      after?.generation === before.generation &&
      after.owner === before.owner &&
      !after.expired &&
      response.ok;
    report({
      seconds,
      continuity,
      generation: after?.generation,
      requestMs: response.start - resumed,
      completeMs: response.end - resumed,
    });
  }
  const accounting = await verifyAccounting(run, expectedTurns, seconds);
  return caller && continuity && accounting;
};

const exercise = async () => {
  const { RUNNER_TEMP, PG_BIN, GITHUB_ACTIONS } = process.env;
  assert.equal(GITHUB_ACTIONS, "true");
  assert.ok(RUNNER_TEMP !== undefined && RUNNER_TEMP.length > 0);
  assert.ok(PG_BIN !== undefined && PG_BIN.length > 0);
  const dir = realpathSync(
    mkdtempSync(path.join(RUNNER_TEMP, "managed-pause-"))
  );
  const socket = realpathSync(mkdtempSync("/tmp/pm-"));
  const scope = new AsyncDisposableStack();
  let stage = "setup";
  try {
    const run = await openRun(scope, "pause", dir, socket, PG_BIN);
    const writer = await run.launch("pause");
    await run.ready(writer);
    stage = "baseline";
    const key = await run.access.signIn({ subject: "member-up", team: "t-up" });
    const pool = { run, writer, key };
    const baseline = await verifyTraffic(pool, "baseline");
    assert.ok(baseline.ok);
    stage = "short";
    const short = await trial(pool, 5, 2);
    stage = "tolerated";
    const tolerated = await trial(pool, 10, 3);
    stage = "expiry";
    const expiry = await trial(pool, 28, 3);
    stage = "evidence";
    await stopAll();
    await run.collect();
    const canary = scan(dir, { ...run.canaries, ...run.issued });
    assert.ok(canary.files > 0 && canary.leaks.length === 0);
    report({ short, tolerated, expiry, canary: true });
    if (!(short && tolerated && expiry)) {
      process.exitCode = 1;
    }
  } catch {
    report({ failed: stage });
    process.exitCode = 1;
  } finally {
    await stopAll();
    await scope.disposeAsync();
    const inspection = survivors([dir, socket]);
    report({ inspection });
    assert.ok(
      inspection.complete &&
        inspection.running === 0 &&
        inspection.stopped === 0
    );
    rmSync(dir, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
};

await exercise();
