// Real speech with python/run.py. Outside GitHub Actions on Linux, point SHERPA_TEST_MODELS
// at a folder with Kitten nano installed and use python/.venv or SHERPA_PYTHON.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import { afterAll, beforeAll, test } from "vitest";

import { modelsInstall, speak, voices } from "../src/contracts.ts";
import { engineLive } from "../src/engine.ts";
import { machineOf } from "../src/machine.ts";
import { CATALOG, isInstalled } from "../src/store.ts";
import { eventOf, KITTEN, modelFolder, run } from "./harness.ts";

// The Ubuntu shard installs Kitten through the worker, including the catalog hash check
// and Python unpack. Local tests use an existing model only and never download one.
const ubuntu =
  process.env.GITHUB_ACTIONS === "true" && process.platform === "linux";
const machine = machineOf({
  SHERPA_MODELS_DIR: ubuntu
    ? modelFolder(afterAll)
    : (process.env.SHERPA_TEST_MODELS ?? ""),
  SHERPA_PYTHON: process.env.SHERPA_PYTHON ?? "",
});
const python = machine.python[0] ?? "";
let missing: string | undefined;
if (ubuntu) {
  beforeAll(async () => {
    const result = await run(
      call(modelsInstall, { model: KITTEN.id, wait_seconds: 30 }),
      { catalog: CATALOG, engine: engineLive(machine), folder: machine.models }
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.status, "done");
    assert.ok(isInstalled(machine.models, KITTEN.id));
  }, 30_000);
} else if (!path.isAbsolute(python) || !existsSync(python)) {
  missing = `no Python at ${python}: pnpm --filter provider-sherpa python makes one`;
} else if (
  process.env.SHERPA_TEST_MODELS === undefined ||
  !isInstalled(machine.models, KITTEN.id)
) {
  missing = `no ${KITTEN.id} installed in SHERPA_TEST_MODELS`;
}

const Measured = Schema.Struct({
  first_audio_ms: Schema.NullOr(Schema.Finite),
  real_time_factor: Schema.Finite,
});
if (missing !== undefined) {
  console.log(`provider-sherpa: skipping sherpa-onnx's own test: ${missing}`);
}

test.skipIf(missing !== undefined)(
  "a real model speaks: WAV at its own rate, as long as its samples say, faster than real time",
  async () => {
    const events: WideEvent[] = [];
    const result = await run(
      call(speak, {
        language: "en-US",
        text: "Local speech runs on an ordinary processor. This sentence is the second one.",
        voice: "expr-voice-2-f",
      }),
      { engine: engineLive(machine), events, folder: machine.models }
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const audio = Buffer.from(result.success.audio_base64, "base64");
    assert.equal(audio.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(audio.readUInt32LE(24), result.success.sample_rate);
    assert.equal(
      result.success.duration_secs,
      (audio.length - 44) / 2 / result.success.sample_rate
    );
    assert.ok(
      result.success.duration_secs > 2,
      String(result.success.duration_secs)
    );
    const measured = Schema.decodeUnknownSync(Measured)(
      eventOf(events, speak.id)?.sherpa
    );
    assert.ok(measured.real_time_factor < 1, JSON.stringify(measured));
    assert.ok(measured.first_audio_ms !== null);
  }
);

test.skipIf(missing !== undefined)(
  "a real model's voices come from its own metadata",
  async () => {
    const result = await run(call(voices, { model: KITTEN.id }), {
      engine: engineLive(machine),
      folder: machine.models,
    });
    assert.ok(result._tag === "Success");
    assert.equal(result.success.voices.length, 8);
    assert.equal(result.success.voices[1]?.id, "expr-voice-2-f");
  }
);
