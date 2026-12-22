import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { Owned } from "./processes.ts";

// A recorded writer fault survives normal teardown and the fault watchdog.
const EXPIRED_WRITER_EXIT = 81;

const reader = path.resolve(
  import.meta.dirname,
  "../../../../../examples/pool-runtime/managed/signals.py"
);
// Keep the shipped reader's ownership and permission checks on native hosts.
const nativeReader = `import json, os, runpy, sys, time
check = runpy.run_path(sys.argv[1])["check_writer"]
result, code = check(sys.argv[2], expected_uid=os.geteuid(), now_ms=time.time_ns() // 1000000)
print(json.dumps(result))
sys.exit(code)`;
const unknown = "first_fault_unknown";
const health = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      teamAvailability: Schema.optionalKey(
        Schema.Struct({ verdict: Schema.String })
      ),
      status: Schema.Literals(["fresh_snapshot", "stale_snapshot"]),
      generation: Schema.NullOr(Schema.Int),
      runSequence: Schema.Int,
      launchOrdinal: Schema.Int,
      checkedAt: Schema.Int,
      stopRequested: Schema.Boolean,
      firstFault: Schema.Union([
        Schema.Literal(unknown),
        Schema.Struct({ code: Schema.String }),
      ]),
    })
  )
);
type Snapshot = ReturnType<typeof health>;
type Expected = "stop" | "kill" | "expired" | "frozen" | "conflict";
type Exit = Awaited<ReturnType<Owned["stop"]>>;

const read = (dir: string) => {
  const args =
    process.geteuid?.() === 10_002
      ? [reader, "--writer-health", dir]
      : ["-c", nativeReader, reader, dir];
  const result = spawnSync("python3", ["-IBS", ...args], {
    encoding: "utf-8",
    timeout: 5000,
  });
  let value: Snapshot;
  try {
    value = health(result.stdout);
  } catch {
    // A missing, invalid or unreadable file cannot prove a writer exit.
    return;
  }
  return result.status === (value.status === "fresh_snapshot" ? 0 : 1)
    ? value
    : undefined;
};

const namespaceRefused = (exit: Exit, snapshot: Snapshot | undefined) =>
  exit.code === 1 &&
  exit.signal === null &&
  !exit.requested &&
  (!snapshot ||
    (snapshot.status === "fresh_snapshot" &&
      snapshot.generation === null &&
      !snapshot.stopRequested &&
      snapshot.firstFault === unknown));

const leaseLost = (exit: Exit, snapshot: Snapshot) =>
  exit.code === EXPIRED_WRITER_EXIT &&
  exit.signal === null &&
  !exit.requested &&
  snapshot.firstFault !== unknown &&
  snapshot.firstFault.code === "lease_lost";

export const matchesExit = (
  expected: Expected,
  exit: Exit,
  snapshot: Snapshot | undefined
) => {
  if (exit.forced) {
    return false;
  }
  if (expected === "conflict") {
    return namespaceRefused(exit, snapshot);
  }
  if (
    !snapshot ||
    snapshot.generation === null ||
    snapshot.stopRequested !== (expected === "stop")
  ) {
    return false;
  }
  const { firstFault, status } = snapshot;
  if (expected === "frozen") {
    // The timer can exit before any publication on resume.
    return exit.code === 82 && exit.signal === null && firstFault === unknown;
  }
  if (status !== "fresh_snapshot") {
    return false;
  }
  if (expected === "kill") {
    return (
      !exit.requested &&
      exit.code === null &&
      exit.signal === "SIGKILL" &&
      firstFault === unknown
    );
  }
  if (expected === "expired") {
    return leaseLost(exit, snapshot);
  }
  return (
    exit.code === 0 &&
    exit.signal === null &&
    exit.requested &&
    firstFault === unknown
  );
};

export const writerFiles = (runDir: string, ordinal: number) => {
  const dir = path.join(runDir, `writer-${ordinal}`);
  mkdirSync(dir, { mode: 0o700 });
  const supervision = path.join(dir, "supervision.json");
  const file = path.join(dir, "operator.json");
  // Each explicit start is a new run, including a contender for the lease.
  const runSequence = ordinal + 1;
  writeFileSync(
    supervision,
    JSON.stringify({
      version: 1,
      runSequence,
      launchOrdinal: 0,
      previous: null,
    }),
    { mode: 0o400 }
  );
  const current = () => {
    const result = read(dir);
    return result?.launchOrdinal === 0 && result.runSequence === runSequence
      ? result
      : undefined;
  };
  const observe = (child: Owned) => {
    let expected: Expected = "stop";
    let snapshot: Snapshot | undefined;
    let generation: number | undefined;
    let pausedAt = 0;
    let exitedAt = 0;
    child.child.once("exit", () => {
      // A slow takeover must not age an earlier exit's evidence.
      exitedAt = performance.now();
      snapshot = current();
    });
    return {
      candidate: () =>
        current()?.teamAvailability?.verdict === "Team account observed"
          ? true
          : undefined,
      ready: (value: number) => {
        const first = current();
        if (
          first?.generation !== value ||
          first.status !== "fresh_snapshot" ||
          first.stopRequested ||
          first.firstFault !== unknown
        ) {
          throw new Error("Missing or unhealthy writer at readiness");
        }
        generation = value;
      },
      expect: (reason: "expired" | "conflict") => {
        expected = reason;
      },
      kill: () => {
        if (!child.signal("SIGKILL")) {
          return false;
        }
        expected = "kill";
        return true;
      },
      freeze: () => {
        pausedAt = performance.now();
        if (!child.signal("SIGSTOP")) {
          return false;
        }
        expected = "frozen";
        return true;
      },
      verdict: (exit: Exit) => {
        const identity =
          expected === "conflict"
            ? generation === undefined &&
              (snapshot !== undefined || !existsSync(file))
            : generation !== undefined && snapshot?.generation === generation;
        const deadline =
          expected !== "frozen" || (pausedAt > 0 && exitedAt - pausedAt > 4000);
        const pass =
          identity && deadline && matchesExit(expected, exit, snapshot);
        return { pass, expected, exit, snapshot };
      },
    };
  };
  return {
    env: { POOLS_OPERATOR_HEALTH: file, POOL_SUPERVISION_FILE: supervision },
    observe,
  };
};
