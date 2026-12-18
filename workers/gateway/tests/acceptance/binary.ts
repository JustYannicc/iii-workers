import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const sha256 = /^[a-f0-9]{64}$/iu;

export const verifiedWorker = (env: NodeJS.ProcessEnv) => {
  const { TAILSCALE_ROOT: root, TAILSCALE_BINARY_SHA256: expected } = env;
  assert.ok(
    root !== undefined && path.isAbsolute(root),
    "Set TAILSCALE_ROOT to an absolute path"
  );
  assert.ok(
    expected !== undefined && sha256.test(expected),
    "Set TAILSCALE_BINARY_SHA256 to the expected SHA-256 of the worker binary"
  );
  const file = path.join(root, "target", "debug", "tailscale");
  const binary = () => {
    const actual = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
    assert.equal(
      actual,
      expected.toLowerCase(),
      "Worker binary SHA-256 mismatch"
    );
    return file;
  };
  // Check before preflight, then check the same input again at launch.
  binary();
  return { root, binary };
};
