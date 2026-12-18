import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import {
  currentRateLimitPause,
  git,
  isRateLimitError,
  RateLimitPauseError,
  resetRateLimitPauseForTests,
} from "./lander-io.ts";

test("rate-limit responses are distinguished from ordinary API refusals", () => {
  assert.equal(
    isRateLimitError("gh: API rate limit exceeded (HTTP 403)"),
    true
  );
  assert.equal(
    isRateLimitError("gh: secondary rate limit exceeded (HTTP 429)"),
    true
  );
  assert.equal(isRateLimitError("x-ratelimit-remaining: 0"), false);
  assert.equal(
    isRateLimitError("HTTP/2.0 403 Forbidden\nX-RateLimit-Remaining: 0"),
    false
  );
  assert.equal(isRateLimitError("gh: Not Found (HTTP 404)"), false);
  assert.equal(isRateLimitError("gh: rate limit (HTTP 422)"), false);
});

test("GraphQL rate-limit codes and messages are recognized without an HTTP status", () => {
  assert.equal(isRateLimitError("GraphQL: RATE_LIMITED"), true);
  assert.equal(isRateLimitError('{"errors":[{"type":"RATE_LIMITED"}]}'), true);
  assert.equal(isRateLimitError("API rate limit exceeded"), true);
  assert.equal(isRateLimitError("secondary rate limit"), true);
  assert.equal(isRateLimitError("HTTP/2.0 429 Too Many Requests"), true);
});

test("a rate-limited GitHub push is paused before it can be classified as a refusal", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lander-push-rate-limit-"));
  const fakeGit = path.join(directory, "git");
  const previousPath = process.env.PATH;
  writeFileSync(
    fakeGit,
    "#!/usr/bin/env node\nprocess.stderr.write('remote: API rate limit exceeded by GitHub\\n! [remote rejected] main -> main (rate limit)\\n');\nprocess.exit(1);\n"
  );
  chmodSync(fakeGit, 0o755);
  resetRateLimitPauseForTests();
  try {
    process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;
    let caught: unknown;
    try {
      git(["push", "origin", "main:refs/heads/land-queue/train-1-1"]);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof RateLimitPauseError);
    assert.ok(currentRateLimitPause() instanceof RateLimitPauseError);
  } finally {
    process.env.PATH = previousPath;
    resetRateLimitPauseForTests();
    rmSync(directory, { force: true, recursive: true });
  }
});
