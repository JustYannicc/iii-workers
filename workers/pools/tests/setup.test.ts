import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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
import { text } from "node:stream/consumers";

import { beforeAll, test } from "vitest";

import { address } from "../src/setup/address.ts";

const start = async (
  script: string,
  env: Record<string, string>,
  ...args: string[]
) => {
  const child = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup", script), ...args],
    { env, timeout: 10_000 }
  );
  // An empty pipe, not /dev/null: rebaseline-enrollment refuses any other stdin first.
  child.stdin.end();
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  return { status: child.exitCode, stderr, stdout };
};

const run = async (...args: string[]) =>
  await start("database.ts", { POOL_DATABASE_URL_FILE: "/missing" }, ...args);

const actions = [
  "init",
  "migrate-grants",
  "grant-enrollment",
  "link-enrollment",
  "grant-sampling",
  "grant-restart-coverage",
  "rebaseline-enrollment",
];
const responses = new Map<string, Awaited<ReturnType<typeof run>>>();
// Side by side: one after another, nine starts of Node come close to the hook's 10 s.
beforeAll(async () => {
  const started = {
    outbox: start("outbox.ts", {
      POOL_DATABASE_URL_FILE: "/missing/private-writer",
      ACCESS_CONFIG_FILE: "/missing/private-access",
    }),
    usage: run("init", "unprintable"),
    ...Object.fromEntries(actions.map((action) => [action, run(action)])),
  };
  await Promise.all(
    Object.entries(started).map(async ([name, response]) => {
      responses.set(name, await response);
    })
  );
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
