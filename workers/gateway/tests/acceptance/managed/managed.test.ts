import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { mint, scan } from "./canary.ts";
import { ACCOUNTS } from "./pools.ts";
import { drills, verdict } from "./run.ts";
import { inspect } from "./survivors.ts";
import { matchesExit } from "./writer-exit.ts";

test("the local drills and their process entry points ship together", () => {
  assert.deepEqual(Object.keys(drills).toSorted(), [
    "admin",
    "d1",
    "d3",
    "d4",
    "d5",
    "d5b",
    "drain",
    "grant",
    "renewal",
    "up",
  ]);
  for (const entry of [
    "stub-provider.ts",
    "stub-workers.ts",
    "vault-backend.ts",
    "../../../../access/src/index.ts",
    "fixture-host.ts",
    "../../../../pools/src/index.ts",
  ]) {
    assert.ok(existsSync(path.resolve(import.meta.dirname, entry)), entry);
  }
  assert.deepEqual(
    ACCOUNTS.map((slot) => slot.account),
    ["a1", "a2"]
  );
});

test("a paused interpreter counts and a partial listing cannot clear the run", () => {
  const markers = ["/tmp/run-123/"];
  const parent = "1 S node run.ts";
  const snapshot = [
    parent,
    "2 T python /tmp/run-123/fixture.py",
    "3 R node worker --statedir=/tmp/run-123/state",
    "4 S node /tmp/run-1234/fixture.py",
  ].join("\n");
  assert.deepEqual(inspect(snapshot, markers, 1), {
    complete: true,
    running: 1,
    stopped: 1,
  });
  for (const incomplete of ["", "2 S unrelated", `${parent}\n3 S`]) {
    assert.equal(inspect(incomplete, markers, 1).complete, false);
  }
  assert.deepEqual(inspect(parent, markers, 1), {
    complete: true,
    running: 0,
    stopped: 0,
  });
});

test("canary scan reports source and field without disclosing the value", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "managed-scan-"));
  try {
    const canaries = mint();
    assert.equal(scan(dir, canaries).files, 0);
    writeFileSync(
      path.join(dir, "trace"),
      Buffer.from(canaries.name).toString("base64")
    );
    assert.deepEqual(scan(dir, canaries).leaks, ["trace: name"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a frozen name cannot hide another failure or a missing inspection", () => {
  const delayed = {
    name: "replacement",
    pass: false,
    knownLimit: "frozen-owner",
  } as const;
  assert.equal(verdict([delayed], []), "expected_failure");
  assert.equal(verdict([{ ...delayed, pass: true }], []), "pass");
  assert.equal(
    verdict([delayed, { name: "interrupted", pass: false }], []),
    "fail"
  );
  assert.equal(verdict([delayed], ["incomplete"]), "fail");
  assert.equal(verdict([], []), "fail");
});

test("a clean exit needs stop intent and no recorded writer fault", () => {
  const clean = { code: 0, signal: null, requested: true, forced: false };
  const snapshot = {
    status: "fresh_snapshot",
    generation: 1,
    runSequence: 1,
    launchOrdinal: 0,
    checkedAt: 1,
    stopRequested: true,
    firstFault: "first_fault_unknown",
  } as const;
  assert.ok(matchesExit("stop", clean, snapshot));
  assert.ok(!matchesExit("stop", clean, undefined));
  assert.ok(!matchesExit("stop", { ...clean, requested: false }, snapshot));
  assert.ok(
    !matchesExit("stop", clean, { ...snapshot, status: "stale_snapshot" })
  );
  for (const code of [1, 81, 82, 83, 130]) {
    assert.ok(!matchesExit("stop", { ...clean, code }, snapshot));
  }
  const lost = { ...snapshot, firstFault: { code: "lease_lost" } };
  assert.ok(!matchesExit("stop", clean, lost));
  const fault = { ...lost, stopRequested: false };
  const exit = { ...clean, code: 81, requested: false };
  assert.ok(matchesExit("expired", exit, fault));
  for (const code of [0, 1, 82, 83, 130]) {
    assert.ok(!matchesExit("expired", { ...exit, code }, fault));
  }
  assert.ok(
    !matchesExit("expired", exit, {
      ...fault,
      firstFault: { code: "writer_defect" },
    })
  );
  const refused = { ...exit, code: 1 };
  assert.ok(matchesExit("conflict", refused, undefined));
  assert.ok(!matchesExit("conflict", exit, undefined));
  assert.ok(!matchesExit("conflict", refused, fault));
  assert.ok(!matchesExit("conflict", refused, { ...fault, generation: null }));
  const live = { ...snapshot, stopRequested: false };
  const kill = { ...exit, code: null, signal: "SIGKILL" as const };
  assert.ok(matchesExit("kill", kill, live));
  assert.ok(!matchesExit("kill", { ...kill, forced: true }, live));
  assert.ok(!matchesExit("kill", kill, fault));
  assert.ok(matchesExit("frozen", { ...exit, code: 82 }, live));
  assert.ok(!matchesExit("frozen", { ...exit, code: 82 }, fault));
});

const outside = spawnSync(
  process.execPath,
  ["--import", path.join(import.meta.dirname, "fixture-host.ts"), "--eval", ""],
  { env: {}, encoding: "utf-8" }
);
test("the synthetic host refuses a process outside the drill", () => {
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /ACCEPTANCE_HOST_SOCKET/u);
});
