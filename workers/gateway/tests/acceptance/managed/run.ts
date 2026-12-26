// Run outside Vitest. Each invocation owns its engine, workers, cluster and receipt.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { scan } from "./canary.ts";
import { openRun, repo } from "./context.ts";
import type { Run, Assertion } from "./context.ts";
import { adminDrill } from "./drill-admin.ts";
import { drainDrill } from "./drill-drain.ts";
import { grantDrill } from "./drill-grant.ts";
import { leaseDrill } from "./drill-lease.ts";
import { logical } from "./drill-lib.ts";
import { personalDrill } from "./drill-personal.ts";
import { renewalDrill } from "./drill-renewal.ts";
import { retryDrill } from "./drill-retry.ts";
import { swapDrill } from "./drill-swap.ts";
import { teamDrill } from "./drill-team.ts";
import { failedStep, stopAll } from "./processes.ts";
import type { Step } from "./processes.ts";
import { survivors } from "./survivors.ts";

const up = async (run: Run) => {
  const a = await run.launch("a");
  await run.ready(a);
  const key = await run.access.signIn({ subject: "member-up", team: "t-up" });
  const { answer, rows, transmissions } = await logical(
    run,
    a.socket,
    key,
    "bring-up"
  );
  run.check(
    "one request completes through the managed socket",
    answer.status === 200 &&
      answer.end === "complete" &&
      answer.bytes > 0 &&
      transmissions.length === 1,
    answer
  );
  const [row] = rows;
  run.check(
    "one successful Ledger entry for the signed-in team",
    rows.length === 1 &&
      row?.where === "ledger" &&
      row.turn.team === "t-up" &&
      row.turn.status === "ok" &&
      row.turn.final,
    rows
  );
};

export const drills = {
  up,
  d1: teamDrill,
  d3: personalDrill,
  d4: swapDrill,
  d5: retryDrill,
  d5b: leaseDrill,
  grant: grantDrill,
  renewal: renewalDrill,
  drain: drainDrill,
  admin: adminDrill,
};

export const verdict = (
  assertions: readonly Assertion[],
  errors: readonly string[]
) => {
  if (
    errors.length > 0 ||
    assertions.length === 0 ||
    assertions.some((a) => !a.pass && !a.knownLimit)
  ) {
    return "fail";
  }
  return assertions.every((a) => a.pass) ? "pass" : "expected_failure";
};

const finish = (
  run: Run | undefined,
  runDir: string,
  sockDir: string,
  errors: string[]
) => {
  const record = (phase: string, error: string) => {
    errors.push(`${phase}: ${error}`);
  };
  const inspection = survivors([runDir, sockDir]);
  const clean =
    inspection.complete && inspection.stopped === 0 && inspection.running === 0;
  if (!clean) {
    record("survivors", "inspection incomplete or process survived");
  }
  if (run) {
    try {
      const canary = scan(runDir, { ...run.canaries, ...run.issued });
      run.check(
        "no canary in logs, traces, tables or local output",
        canary.files > 0 && canary.leaks.length === 0,
        canary
      );
    } catch {
      record("scan", "could not inspect all output");
    }
  }
  const result = verdict(run?.assertions ?? [], errors);
  return { inspection, clean, result };
};

const checkWriters = (
  run: Run | undefined,
  exits: Awaited<ReturnType<typeof stopAll>>
) => {
  if (run) {
    run.check("at least one Pools process ran", run.instances.length > 0);
    for (const { process: child, writer } of run.instances) {
      const exit = exits[`${child.name}#${child.pid}`];
      const result = exit && writer.verdict(exit);
      run.check(
        `${child.name} exit and operator snapshot`,
        result?.pass === true,
        result
      );
    }
  }
};

// CI keeps the drill's output and receipt private, so a failed wait is named on
// the run's summary page. A step is a name of steps.json.
const summarise = (name: string, step: Step | undefined) => {
  const { GITHUB_STEP_SUMMARY } = process.env;
  if (
    step !== undefined &&
    GITHUB_STEP_SUMMARY !== undefined &&
    GITHUB_STEP_SUMMARY !== ""
  ) {
    appendFileSync(
      GITHUB_STEP_SUMMARY,
      `- \`${name}\` waited in vain for: ${step}\n`
    );
  }
};

const runDrill = async (
  name: keyof typeof drills,
  evidence: string,
  pgBin: string
) => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf-8",
  }).trim();
  const stamp = new Date().toISOString().replaceAll(/[:.]/gu, "-");
  const parent = path.resolve(evidence, "runs");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const runDir = realpathSync(
    mkdtempSync(path.join(parent, `${name}-${stamp}-`))
  );
  const sockDir = realpathSync(mkdtempSync("/tmp/pm-"));
  const scope = new AsyncDisposableStack();
  const errors: string[] = [];
  let waitedFor: Step | undefined;
  const record = (phase: string, error: Error | string) => {
    if (error instanceof Error) {
      waitedFor ??= failedStep(error);
    }
    errors.push(`${phase}: ${error instanceof Error ? error.message : error}`);
  };
  let run: Run | undefined;
  let detail: object | undefined;
  let exits: Awaited<ReturnType<typeof stopAll>> | undefined;
  try {
    const lease =
      name === "d5" || name === "d5b"
        ? { leaseMs: 6000, renewMs: 2000 }
        : undefined;
    run = await openRun(scope, name, runDir, sockDir, pgBin, lease);
    detail = (await drills[name](run)) ?? undefined;
  } catch (error) {
    record(
      run ? "drill" : "setup",
      error instanceof Error ? error : "unexpected failure"
    );
  }
  try {
    exits = await stopAll();
    checkWriters(run, exits);
    await run?.collect();
  } catch (error) {
    record(
      "shutdown or evidence",
      error instanceof Error ? error : "unexpected failure"
    );
  }
  try {
    await scope.disposeAsync();
  } catch (error) {
    record("cleanup", error instanceof Error ? error : "unexpected failure");
  }
  const { inspection, clean, result } = finish(run, runDir, sockDir, errors);
  const receipt = {
    drill: name,
    head,
    result,
    engine: run?.engine,
    postgres: run?.cluster.version,
    access: run?.access.kind,
    peer: "synthetic host on a private socket",
    // The entry the drill's archive is packed from (installed-writer.ts).
    writer: "workers/pools/src/index.ts",
    packedWriterSha256: run?.packedWriter(),
    entry: "direct managed socket, except the ordinary personal Gateway in d3",
    assertions: run?.assertions,
    detail,
    errors,
    waitedFor,
    exits,
    inspection,
    finishedAt: new Date().toISOString(),
  };
  summarise(name, waitedFor);
  const raw = `${JSON.stringify(receipt, null, 2)}\n`;
  const digest = createHash("sha256").update(raw).digest("hex");
  writeFileSync(path.join(runDir, "receipt.json"), raw);
  writeFileSync(path.join(runDir, "SHA256SUMS"), `${digest}  receipt.json\n`);
  if (clean) {
    rmSync(path.join(runDir, "pg"), { recursive: true, force: true });
    rmSync(sockDir, { recursive: true, force: true });
  }
  process.stdout.write(
    `${result} ${name} ${runDir}/receipt.json ${errors.join(", ")}\n`
  );
  if (result === "expected_failure") {
    return 3;
  }
  return result === "pass" ? 0 : 1;
};

if (import.meta.main) {
  const name = Object.keys(drills).find(
    (key): key is keyof typeof drills => key === process.argv[2]
  );
  const { PROOF_EVIDENCE, PG_BIN } = process.env;
  if (
    !name ||
    PROOF_EVIDENCE === undefined ||
    PG_BIN === undefined ||
    PROOF_EVIDENCE === "" ||
    PG_BIN === ""
  ) {
    throw new Error(
      `Set PROOF_EVIDENCE and PG_BIN and run run.ts ${Object.keys(drills).join("|")}`
    );
  }
  process.exitCode = await runDrill(name, PROOF_EVIDENCE, PG_BIN);
}
