import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, test } from "vitest";

import { address } from "../src/setup/address.ts";

const run = (...args: string[]) =>
  spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup/database.ts"), ...args],
    {
      env: { POOL_DATABASE_URL_FILE: "/missing" },
      encoding: "utf-8",
      timeout: 10_000,
    }
  );

const actions = [
  "init",
  "migrate-grants",
  "grant-enrollment",
  "link-enrollment",
  "grant-sampling",
  "grant-restart-coverage",
  "rebaseline-enrollment",
];
const responses = new Map<string, ReturnType<typeof run>>();
beforeAll(() => {
  responses.set(
    "outbox",
    spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "../src/setup/outbox.ts")],
      {
        env: {
          POOL_DATABASE_URL_FILE: "/missing/private-writer",
          ACCESS_CONFIG_FILE: "/missing/private-access",
        },
        encoding: "utf-8",
        timeout: 10_000,
      }
    )
  );
  responses.set("usage", run("init", "unprintable"));
  for (const action of actions) {
    responses.set(action, run(action));
  }
});

test("setup accepts only a named command and never echoes unexpected input", () => {
  const response = responses.get("usage");
  assert.equal(response?.status, 2);
  assert.equal(response.stdout, "");
  assert.equal(
    response.stderr,
    "Choose init, migrate-grants, grant-enrollment, link-enrollment, grant-sampling, grant-restart-coverage or rebaseline-enrollment.\n"
  );
});

test.each(actions)(
  "setup command %s refuses missing private inputs",
  (command) => {
    const response = responses.get(command);
    assert.equal(response?.status, 1);
    assert.equal(response.stdout, "");
    assert.equal(
      response.stderr,
      `${command} failed. Check the private files, database role and prerequisites.\n`
    );
  }
);

test("only a private regular file with a valid transport is accepted", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "db-input-"));
  try {
    const file = path.join(dir, "address");
    const symlink = path.join(dir, "alias");
    const hardlink = path.join(dir, "other");
    const remote = new URL("postgresql://example.com/managed");
    remote.username = "pool_owner";
    const url = remote.href;
    writeFileSync(file, url, { mode: 0o600 });
    assert.throws(() => address(file));
    writeFileSync(file, `${url}?sslmode=verify-full&options=x`);
    assert.throws(() => address(file));
    writeFileSync(file, `${url}?sslmode=verify-full`);
    assert.doesNotThrow(() => address(file));
    chmodSync(file, 0o644);
    assert.throws(() => address(file));
    chmodSync(file, 0o600);
    symlinkSync(file, symlink);
    assert.throws(() => address(symlink));
    linkSync(file, hardlink);
    assert.throws(() => address(file));
    assert.throws(() => address(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit preflight refuses absent files without printing the input", () => {
  const result = responses.get("outbox");
  assert.ok(result);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Keep workers stopped\./u);
  assert.doesNotMatch(result.stderr, /missing|private-writer|private-access/u);
});

const generation = () =>
  spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup/generation.ts")],
    {
      env: { POOL_NAME: "example", POOL_OWNER_FILE: "/missing/private-owner" },
      encoding: "utf-8",
      timeout: 10_000,
    }
  );

let probe: ReturnType<typeof generation>;
beforeAll(() => {
  probe = generation();
});

test("a missing owner gives no generation or file details", () => {
  assert.equal(probe.status, 1);
  assert.equal(probe.stdout, "");
  assert.equal(probe.stderr, "No verified live generation for this task.\n");
});
