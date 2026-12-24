import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import {
  checkFreeSpace,
  minimumFreeGB,
  requireInstallSpace,
} from "./free-space.ts";

const GB = 1_000_000_000;
/** A Mac with `bytes` free, outside CI and outside any heavy run. */
const mac = (bytes: number, env: NodeJS.ProcessEnv = {}) => ({
  checkout: process.cwd(),
  env,
  platform: "darwin" as const,
  statfs: () => ({ bavail: bytes, bsize: 1 }),
  temporary: process.cwd(),
});
/** The same outside a Mac. */
const linux = (bytes: number) => ({
  ...mac(bytes),
  platform: "linux" as const,
});

test("too little free space refuses, saying what is missing and what frees space", () => {
  const { refusal = "", warnings } = checkFreeSpace(
    "check:run",
    mac(12.5 * GB)
  );
  assert.match(refusal, /^check:run: not started/u);
  assert.match(refusal, /7\.5 GB missing on the checkout and OS temp/u);
  assert.match(refusal, /12\.5 GB free, 20 GB needed/u);
  assert.match(refusal, /^ {2}find '.+\/workers' .*-name build /mu);
  assert.match(refusal, /^ {2}pnpm -C '.+' clean$/mu);
  assert.match(refusal, /^ {2}kiri storage reclaim$/mu);
  assert.deepEqual(warnings, []);
});

test("exactly the limit is enough, and one byte less is not", () => {
  assert.equal(checkFreeSpace("test:run", mac(20 * GB)).refusal, undefined);
  const { refusal = "" } = checkFreeSpace("test:run", mac(20 * GB - 1));
  assert.match(refusal, /0\.01 GB missing .* 19\.99 GB free, 20 GB needed/u);
});

test("free space that cannot be read warns, and the run starts", () => {
  const unreadable = {
    ...mac(0),
    statfs: () => {
      throw new Error("EIO: i/o error");
    },
  };
  const { refusal, warnings } = checkFreeSpace("test:run", unreadable);
  assert.equal(refusal, undefined);
  assert.match(warnings.join("\n"), /could not be read.*EIO/u);
  assert.doesNotThrow(() => {
    requireInstallSpace("pnpm install", unreadable);
  });
  const nonsense = checkFreeSpace("test:run", mac(Number.NaN));
  assert.equal(nonsense.refusal, undefined);
  assert.match(nonsense.warnings.join("\n"), /no usable number/u);
});

test("a volume that cannot be read does not hide one that is too full", () => {
  const gone = mkdtempSync(path.join(tmpdir(), "free-space-"));
  rmSync(gone, { recursive: true });
  const { refusal = "", warnings } = checkFreeSpace("test:run", {
    ...mac(GB),
    temporary: gone,
  });
  assert.match(refusal, /19 GB missing on the checkout volume/u);
  assert.match(warnings.join("\n"), /OS temp directory volume/u);
});

test("CI and what a started run starts are never refused", () => {
  assert.equal(checkFreeSpace("x", mac(0, { CI: "true" })).refusal, undefined);
  assert.equal(
    checkFreeSpace("x", mac(0, { III_HEAVY_SLOT: "/slot-0" })).refusal,
    undefined
  );
});

test("III_HEAVY_MIN_FREE_GB is the one limit, 20 GB on a Mac when unset or not a number", () => {
  assert.deepEqual(minimumFreeGB(undefined, "darwin"), {
    gb: 20,
    malformed: false,
  });
  assert.deepEqual(minimumFreeGB("0", "darwin"), { gb: 0, malformed: false });
  assert.deepEqual(minimumFreeGB("ten", "darwin"), { gb: 20, malformed: true });
  const env = { III_HEAVY_MIN_FREE_GB: "5" };
  assert.equal(checkFreeSpace("x", mac(6 * GB, env)).refusal, undefined);
  assert.match(checkFreeSpace("x", mac(4 * GB, env)).refusal ?? "", /1 GB/u);
  const { warnings } = checkFreeSpace(
    "x",
    mac(30 * GB, { III_HEAVY_MIN_FREE_GB: "ten" })
  );
  assert.match(warnings.join("\n"), /"ten" is not a number of GB; using 20/u);
});

test("elsewhere heavy runs need 10 GB and installs are not checked", () => {
  assert.equal(checkFreeSpace("x", linux(10 * GB)).refusal, undefined);
  assert.match(checkFreeSpace("x", linux(9 * GB)).refusal ?? "", /1 GB/u);
  assert.doesNotThrow(() => {
    requireInstallSpace("pnpm install", linux(0));
  });
});

test("an install on a Mac is refused by the same check, but not in CI", () => {
  assert.throws(() => {
    requireInstallSpace("pnpm install", mac(GB));
  }, /pnpm install: too little free space/u);
  assert.doesNotThrow(() => {
    requireInstallSpace("pnpm install", mac(0, { CI: "true" }));
  });
});
