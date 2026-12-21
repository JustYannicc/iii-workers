import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { readLaunch } from "../src/supervision.ts";

const input = {
  version: 1,
  runSequence: 4,
  launchOrdinal: 2,
  previous: { owner: randomUUID(), generation: 10 },
};

test("a replacement must name one predecessor and never falls back to cold acquisition", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "managed-attempt-"));
  const file = path.join(directory, "launch.json");
  try {
    const refuse = () => {
      assert.throws(() => readLaunch(file), {
        message: "Invalid managed supervision file",
      });
    };
    refuse();
    for (const data of [
      ...[
        { launchOrdinal: 0 },
        { previous: null },
        { previous: undefined },
        {
          previous: { ...input.previous, generation: Number.MAX_SAFE_INTEGER },
        },
        { previous: { ...input.previous, owner: "invalid" } },
        { previous: { ...input.previous, generation: 0 } },
        { previous: { ...input.previous, extra: 1 } },
        { runSequence: Number.MAX_SAFE_INTEGER + 1 },
        { launchOrdinal: -1 },
        { version: 2 },
        { extra: "private" },
      ].map((change) => JSON.stringify({ ...input, ...change })),
      JSON.stringify(input).replace("{", '{"previous":null,'),
      JSON.stringify(input).replace(
        '"generation":10',
        '"generation":10.00000000000000001'
      ),
    ]) {
      writeFileSync(file, data, { mode: 0o400 });
      refuse();
      rmSync(file);
    }
    writeFileSync(file, JSON.stringify(input, null, 2), { mode: 0o400 });
    assert.deepEqual(readLaunch(file), input);
    chmodSync(file, 0o600);
    refuse();
    chmodSync(file, 0o400);
    linkSync(file, path.join(directory, "link"));
    refuse();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
