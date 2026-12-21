import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { healthPath } from "../src/health-path.ts";

test("a heartbeat may never replace a private input, including through a linked directory", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(path.join(tmpdir(), "watch-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const input = path.join(dir, "input");
  const link = path.join(dir, "link");
  const output = path.join(dir, "health");
  await writeFile(input, "sample", { mode: 0o600 });
  await symlink(dir, link, "dir");
  assert.throws(() => healthPath(input, [input]));
  assert.throws(() => healthPath(path.join(link, "input"), [input]));
  assert.throws(() => healthPath("relative", [input]));
  assert.throws(() => healthPath(output, [undefined]));
  assert.equal(
    healthPath(output, [input]),
    healthPath(path.join(link, "health"), [input])
  );
  const missing = path.join(link, "absent-roster");
  assert.equal(
    healthPath(output, [input], missing),
    healthPath(output, [input])
  );
  assert.throws(() =>
    healthPath(path.join(dir, "absent-roster"), [input], missing)
  );
  await symlink(input, output);
  assert.throws(() => healthPath(output, [input]));
});
