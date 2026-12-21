import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { beforeAll, test } from "vitest";

import { readSupervision } from "../src/observe-writer.ts";

const runSequence = 12;
const launchOrdinal = 4;

const actions = [
  ["fault", 81, "admission_deadline", false],
  ["watchdog", 81, "admission_deadline", false],
  ["fault-then-stop", 81, "admission_deadline", true],
  ["stop-then-fault", 81, "settlement_deadline", true],
  ["SIGTERM", 0, null, true],
  ["SIGINT", 0, null, true],
] as const;
const results = new Map<
  string,
  { raw: string; status: number | null; owner: string; dir: string }
>();
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      runSequence: Schema.Int,
      launchOrdinal: Schema.Int,
      generation: Schema.Int,
      stopRequested: Schema.Boolean,
      firstFault: Schema.NullOr(Schema.Struct({ code: Schema.String })),
    })
  )
);
beforeAll(() => {
  for (const [action] of actions) {
    const dir = mkdtempSync(path.join(tmpdir(), "writer-exit-"));
    try {
      const input = path.join(dir, "supervision.json");
      const output = path.join(dir, "operator.json");
      const owner = randomUUID();
      writeFileSync(
        input,
        JSON.stringify({
          version: 1,
          runSequence,
          launchOrdinal,
          previous: { owner, generation: 6 },
        }),
        { mode: 0o400 }
      );
      const result = spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, "signal-exit.ts"), action],
        {
          env: { POOL_SUPERVISION_FILE: input, POOLS_OPERATOR_HEALTH: output },
          stdio: "ignore",
          timeout: 10_000,
        }
      );
      results.set(action, {
        status: result.status,
        raw: readFileSync(output, "utf-8"),
        owner,
        dir,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
test.each(actions)(
  "the last snapshot survives prompt %s teardown with output discarded",
  (action, status, fault, stopRequested) => {
    const result = results.get(action);
    assert.ok(result);
    const { raw, owner, dir } = result;
    assert.equal(result.status, status);
    assert.ok(!raw.includes(owner));
    assert.ok(!raw.includes(dir));
    assert.ok(!raw.includes("previous"));
    const snapshot = decode(raw);
    assert.equal(snapshot.runSequence, runSequence);
    assert.equal(snapshot.launchOrdinal, launchOrdinal);
    assert.equal(snapshot.generation, 7);
    assert.equal(snapshot.stopRequested, stopRequested);
    assert.equal(snapshot.firstFault?.code ?? null, fault);
  }
);

test("only a private supervision file supplies the two counters", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "writer-supervision-"));
  try {
    const input = path.join(dir, "supervision.json");
    const link = path.join(dir, "link");
    assert.equal(readSupervision(undefined), undefined);
    assert.equal(readSupervision(input), undefined);
    for (const data of [
      "invalid",
      JSON.stringify({ version: 1, runSequence, launchOrdinal: -1 }),
      JSON.stringify({
        version: 1,
        runSequence,
        launchOrdinal: 0,
        previous: null,
      }),
    ]) {
      writeFileSync(input, data, { mode: 0o400 });
      if (data.includes('"previous"')) {
        assert.deepEqual(readSupervision(input), {
          runSequence,
          launchOrdinal: 0,
        });
      } else {
        assert.equal(readSupervision(input), undefined);
      }
      chmodSync(input, 0o600);
      assert.equal(readSupervision(input), undefined);
      rmSync(input);
    }
    writeFileSync(
      input,
      JSON.stringify({ version: 1, runSequence, launchOrdinal }),
      { mode: 0o400 }
    );
    symlinkSync(input, link);
    assert.equal(readSupervision(link), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
