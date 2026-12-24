import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Result } from "effect";
import { afterAll, beforeAll, test } from "vitest";

import { askedOf, leftMain } from "./left-main.ts";

const root = path.join(import.meta.dirname, "..");

test("where a branch left itself is its own commit", () => {
  const left = leftMain(root, "HEAD");
  assert.ok(Result.isSuccess(left));
  assert.match(left.success, /^[\da-f]{40}$/u);
});

test("git failing is a problem that says the fix, never an empty answer", ({
  onTestFinished,
}) => {
  const nowhere = mkdtempSync(path.join(tmpdir(), "left-main-"));
  onTestFinished(() => {
    rmSync(nowhere, { force: true, recursive: true });
  });
  for (const left of [
    // No such branch, and no repository at all.
    leftMain(root, "origin/no-such-branch"),
    leftMain(nowhere),
  ]) {
    assert.ok(Result.isFailure(left));
    assert.match(
      left.failure,
      /cannot say where this branch left .*Fix: git fetch/su
    );
  }
});

/** One commit of this repository checked out by itself, as CI's templates job does it. */
const oneCommit = (into: string) => {
  const git = (...args: readonly string[]) =>
    execFileSync("git", ["-C", into, ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf-8",
  }).trim();
  git("init", "--quiet");
  git(
    "fetch",
    "--quiet",
    "--depth=1",
    "--filter=tree:0",
    `file://${root}`,
    head
  );
  git("update-ref", "HEAD", "FETCH_HEAD");
  return head;
};

const alone = mkdtempSync(path.join(tmpdir(), "left-main-"));
let head = "";
beforeAll(() => {
  head = oneCommit(alone);
});
afterAll(() => {
  rmSync(alone, { force: true, recursive: true });
});

test("where only one commit is checked out, the lists are held against it when asked, and never against nothing", () => {
  assert.ok(Result.isFailure(leftMain(alone)));
  const left = leftMain(alone, askedOf(["--since", "HEAD"]).main);
  assert.ok(Result.isSuccess(left));
  assert.equal(left.success, head);
  // The job that checks out one commit asks for that.
  assert.match(
    readFileSync(path.join(root, "scripts/check-templates.ts"), "utf-8"),
    /"scripts\/check-worker\.ts",\s*"--only",\s*WORKER,\s*SERVICE,\s*"--since",\s*"HEAD"/u
  );
});

test("the folders to check stand beside the commit to compare with, in any order", () => {
  assert.deepEqual(askedOf(["anki"]), {
    folders: ["anki"],
    main: "origin/main",
  });
  assert.deepEqual(askedOf(["anki", "--since", "HEAD", "spotify"]), {
    folders: ["anki", "spotify"],
    main: "HEAD",
  });
  // Nothing named is no commit, and fails.
  assert.ok(Result.isFailure(leftMain(root, askedOf(["--since"]).main)));
});
