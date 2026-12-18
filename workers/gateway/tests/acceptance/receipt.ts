import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { portsFree } from "./ports.ts";
import type { Receipt } from "./ports.ts";
import type { WorkerExit } from "./scratch.ts";

export const workerFailure = ({
  code,
  signal,
  sentTerm,
  forced,
}: WorkerExit) => {
  if (forced) {
    return "worker was force-killed";
  }
  if (!sentTerm) {
    return `worker exited before stop with ${code}/${signal}`;
  }
  return code === 0 && signal === null
    ? undefined
    : `worker exited with ${code}/${signal}`;
};

export const writeReceipt = (file: string, receipt: Receipt) => {
  writeFileSync(file, JSON.stringify(receipt, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
};

const failures = (
  receipt: Receipt,
  final: { invalid: boolean; incomplete: boolean },
  ready: boolean
) => {
  const issues: string[] = [];
  if (receipt.verdict !== "exited") {
    issues.push(`The test daemon ${receipt.verdict}`);
  } else if (!ready) {
    issues.push("The test daemon did not complete startup");
  }
  const worker = workerFailure(receipt.worker);
  if (worker !== undefined) {
    issues.push(worker);
  }
  if (receipt.revocationError !== undefined) {
    issues.push(`Failed to revoke run token: ${receipt.revocationError}`);
  }
  if (final.invalid) {
    issues.push("Invalid daemon listener receipt or intent");
  }
  if (final.incomplete) {
    issues.push("incomplete listener evidence");
  }
  if (receipt.vanished.length > 0) {
    issues.push(`Daemon markers vanished: ${receipt.vanished.join(", ")}`);
  }
  if (receipt.instances.some((entry) => entry.heartbeat === null)) {
    issues.push("missing heartbeat evidence");
  }
  const { pidfile } = receipt;
  if (
    pidfile.unmatched.length > 0 ||
    pidfile.running.length === 0 ||
    pidfile.beforeStop === null
  ) {
    issues.push("missing pidfile evidence");
  }
  if (pidfile.leftAfterShutdown) {
    issues.push("pidfile left after shutdown");
  }
  if (!portsFree(receipt)) {
    issues.push("Missing, unexpected, occupied or inconclusive egress port");
  }
  return issues;
};

export const finishReport = (
  dir: string,
  receipt: Receipt,
  report: (receipt: Receipt) => string,
  final: { invalid: boolean; incomplete: boolean },
  ready: boolean
) => {
  const issues = failures(receipt, final, ready);
  const message = () => `${issues.join(". ")} (kept ${dir})`;
  try {
    const file = report(receipt);
    const saved: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (!isDeepStrictEqual(saved, receipt)) {
      throw new Error("Egress receipt does not match the observed result");
    }
  } catch (error) {
    issues.push("Could not write or confirm the egress receipt");
    throw new Error(message(), { cause: error });
  }
  if (issues.length > 0) {
    return { receipt, failure: new Error(message()) };
  }
  return { receipt };
};

export const runAcceptance = async (
  exercise: (scope: AsyncDisposableStack, dir: string) => Promise<() => void>
) => {
  const dir = mkdtempSync("/tmp/gate-");
  let cleanup: () => void;
  try {
    await using scope = new AsyncDisposableStack();
    cleanup = await exercise(scope, dir);
  } catch (error) {
    throw new Error(`Egress acceptance failed (kept ${dir})`, { cause: error });
  }
  // Disposal includes the guard and all four scans. Any failure skips removal.
  cleanup();
};
