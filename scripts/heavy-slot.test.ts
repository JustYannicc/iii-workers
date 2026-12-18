import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, test } from "vitest";

import {
  ahead,
  checkHostDisk,
  minimumFreeGB,
  parseArgs,
  POOLS,
  poolDir,
  reclaim,
  slotCount,
  take,
  waitingLine,
} from "./heavy-slot.ts";

const made: string[] = [];
const pool = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "heavy-slot-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const me = { cwd: "/w", pid: process.pid, script: "check:run" };
// A pid no process has: far above any real one.
const DEAD = 2_000_000_000;

test("slots are taken until none is left", () => {
  const dir = pool();
  assert.notEqual(take(dir, 2, me), undefined);
  assert.notEqual(take(dir, 2, me), undefined);
  assert.equal(take(dir, 2, me), undefined);
});

test("a slot whose owner died is free again", () => {
  const dir = pool();
  assert.notEqual(take(dir, 1, { ...me, pid: DEAD }), undefined);
  assert.notEqual(
    take(dir, 1, me),
    undefined,
    "the dead owner's slot is reclaimed"
  );
});

test("a slot nobody claimed is free after the grace, and kept before it", () => {
  const dir = pool();
  const slot = path.join(dir, "slot-0");
  mkdirSync(slot);
  reclaim(slot);
  assert.equal(take(dir, 1, me), undefined, "within the grace it stays taken");
  const old = new Date(Date.now() - 60_000);
  utimesSync(slot, old, old);
  assert.notEqual(take(dir, 1, me), undefined);
});

test("only live runs that started waiting earlier are ahead", () => {
  const dir = pool();
  writeFileSync(path.join(dir, `00000000000000000001-${process.pid}`), "");
  writeFileSync(path.join(dir, `00000000000000000002-${DEAD}`), "");
  writeFileSync(path.join(dir, `00000000000000000009-${process.pid}`), "");
  assert.equal(ahead(dir, `00000000000000000005-${process.pid}`), 1);
});

test("the pool size comes from III_HEAVY_SLOTS, 3 when unset or not a whole number", () => {
  assert.equal(slotCount("5"), 5);
  assert.equal(slotCount(undefined), 3);
  assert.equal(slotCount("0"), 3);
  assert.equal(slotCount("two"), 3);
});

test("a host below the free-space floor refuses the named run", () => {
  const result = checkHostDisk("typecheck:run", 10, {
    checkout: process.cwd(),
    temporary: tmpdir(),
    statfs: () => ({ bavail: 95, bsize: 100_000_000 }),
  });
  assert.match(result.refusal ?? "", /typecheck:run/u);
  assert.match(result.refusal ?? "", /9\.5 GB free/u);
  assert.match(result.refusal ?? "", /checkout.*volume/u);
  assert.match(result.refusal ?? "", /10 GB minimum/u);
});

test("a host above the free-space floor can take a slot", () => {
  const result = checkHostDisk("check:run", 10, {
    checkout: process.cwd(),
    temporary: tmpdir(),
    statfs: () => ({ bavail: 15, bsize: 1_000_000_000 }),
  });
  assert.equal(result.refusal, undefined);
});

test("a malformed minimum free-space setting falls back to 10 GB", () => {
  assert.deepEqual(minimumFreeGB(undefined), { gb: 10, malformed: false });
  assert.deepEqual(minimumFreeGB("ten"), { gb: 10, malformed: true });
  assert.deepEqual(minimumFreeGB("0"), { gb: 0, malformed: false });
});

test("the waiting line reports free space on the host", () => {
  const line = waitingLine("test:run", 2, 3, [
    { label: "checkout", path: "/work", freeBytes: 7_500_000_000 },
  ]);
  assert.match(line, /7\.5 GB free on checkout volume/u);
});

test("a script takes the heavy pool, and --pool land the land pool's one slot", () => {
  assert.deepEqual(parseArgs(["check:run"]), {
    args: [],
    pool: POOLS.heavy,
    script: "check:run",
  });
  assert.deepEqual(parseArgs(["land:run", "378", "--onto-red", "1"]), {
    args: ["378", "--onto-red", "1"],
    pool: POOLS.heavy,
    script: "land:run",
  });
  assert.deepEqual(parseArgs(["--pool", "land", "land:run", "378"]), {
    args: ["378"],
    pool: POOLS.land,
    script: "land:run",
  });
  assert.equal(POOLS.land.slots(), 1);
  assert.equal(parseArgs(["--pool", "nope", "land:run"]), undefined);
  assert.equal(parseArgs([]), undefined);
});

test("each pool has a folder and a held variable of its own", () => {
  const { heavy, land } = POOLS;
  assert.notEqual(poolDir(heavy, "/h"), poolDir(land, "/h"));
  assert.notEqual(heavy.held, land.held);
});
