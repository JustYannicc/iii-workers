import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { verifiedWorker } from "./binary.ts";

test("worker preflight requires an explicit SHA-256 before reading the binary", () => {
  for (const digest of [undefined, "", "a".repeat(63), "z".repeat(64)]) {
    assert.throws(
      () =>
        verifiedWorker({
          TAILSCALE_ROOT: tmpdir(),
          TAILSCALE_BINARY_SHA256: digest,
        }),
      /Set TAILSCALE_BINARY_SHA256/u
    );
  }
});

test("worker digest is checked before preflight and rechecked at launch", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(path.join(tmpdir(), "worker-input-"));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const folder = path.join(root, "target", "debug");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "tailscale");
  const env = {
    TAILSCALE_ROOT: root,
    TAILSCALE_BINARY_SHA256:
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  writeFileSync(file, "abc");
  const worker = verifiedWorker(env);
  assert.equal(worker.binary(), file);
  writeFileSync(file, "changed");
  assert.throws(() => verifiedWorker(env), /SHA-256 mismatch/u);
  assert.throws(worker.binary, /SHA-256 mismatch/u);
});
