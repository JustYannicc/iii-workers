import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { Effect, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, waitFor } from "iii-effect";
import { beforeAll, test } from "vitest";

import { onRouterReady, speak, transcribe } from "../src/contracts.ts";
import { machineOf, RUN } from "../src/machine.ts";
import {
  eventOf,
  HEARD,
  installKitten,
  installParakeet,
  KITTEN,
  modelFolder,
  PARAKEET,
  run,
} from "./harness.ts";
import type { EngineCall, RouterSeen } from "./harness.ts";

const catalog = [KITTEN, PARAKEET];

test("a recording becomes text with timed segments, and its words stay out of the wide event", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  installParakeet(folder);
  const calls: EngineCall[] = [];
  const events: WideEvent[] = [];
  // As voice sends it through the router: a prompt and a language may come along.
  const result = await run(
    call(transcribe, {
      audio_base64: "UklGRg==",
      language: null,
      mime: "audio/wav",
      prompt: "Flint",
    }),
    { calls, catalog, events, folder }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    duration_secs: 40,
    model: PARAKEET.id,
    segments: HEARD.segments,
    text: "Milch kaufen. Call the garage.",
  });
  assert.equal(calls[0]?.op, "transcribe");
  assert.equal(calls[0]?.args.audio, "UklGRg==");
  const event = JSON.stringify(eventOf(events, transcribe.id));
  assert.match(event, /"characters":30/u);
  assert.doesNotMatch(event, /Milch|garage|UklGRg/u);
});

test("each kind of model refuses the other's work, and none installed says so", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const reason = async (effect: Parameters<typeof run>[0]) => {
    const result = await run(effect, { catalog, folder });
    assert.ok(result._tag === "Failure");
    return Schema.decodeUnknownSync(Schema.Struct({ reason: Schema.String }))(
      result.failure
    ).reason;
  };
  const audio = { audio_base64: "UklGRg==" };
  assert.equal(await reason(call(transcribe, audio)), "not_installed");
  installParakeet(folder);
  assert.equal(
    await reason(call(transcribe, { ...audio, model: KITTEN.id })),
    "unknown_model"
  );
  assert.equal(
    await reason(call(speak, { model: PARAKEET.id, text: "Hello" })),
    "unknown_model"
  );
});

test("the router hears which way each model works", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  installParakeet(folder);
  const router: RouterSeen = { reconciled: [], registered: [] };
  await run(
    call(onRouterReady, {}).pipe(
      Effect.andThen(
        waitFor("the declaration", () => router.reconciled.length > 0)
      )
    ),
    { catalog, folder, router }
  );
  const Seen = Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        speech: Schema.Struct({ modality: Schema.String }),
      })
    ),
  });
  const { models } = Schema.decodeUnknownSync(Seen)(router.reconciled[0]);
  assert.deepEqual(
    models.map((model) => [model.id, model.speech.modality]),
    [
      [KITTEN.id, "tts"],
      [PARAKEET.id, "stt"],
    ]
  );
});

const python = machineOf().python[0] ?? "";
const noPython = !existsSync(python);
const Pieces = Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite]));
let long: typeof Pieces.Type = [];
let short: typeof Pieces.Type = [];

// 70 seconds of steady noise with two quiet seconds, and 5 seconds of the same.
const CUT = `
import importlib.util, json, sys
import numpy as np
spec = importlib.util.spec_from_file_location("run", sys.argv[1])
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)
rate = 16000
samples = np.full(70 * rate, 0.5, dtype=np.float32)
samples[24 * rate : 25 * rate] = 0
samples[50 * rate : 51 * rate] = 0
print(json.dumps([
    [[a / rate, b / rate] for a, b in run.pieces(samples, rate)],
    [[a / rate, b / rate] for a, b in run.pieces(samples[: 5 * rate], rate)],
]))
`;

beforeAll(() => {
  if (noPython) {
    return;
  }
  const answer = spawnSync(python, ["-I", "-c", CUT, RUN], {
    encoding: "utf-8",
  });
  assert.equal(answer.status, 0, answer.stderr);
  [long, short] = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Tuple([Pieces, Pieces]))
  )(answer.stdout);
}, 60_000);

test.skipIf(noPython)(
  "long audio is cut where it is quiet, whole and in order",
  () => {
    assert.deepEqual(short, [[0, 5]]);
    const cuts = [long[0]?.[1] ?? 0, long[1]?.[1] ?? 0];
    assert.deepEqual(long, [
      [0, cuts[0]],
      [cuts[0], cuts[1]],
      [cuts[1], 70],
    ]);
    const [first = 0, second = 0] = cuts;
    assert.ok(first > 24 && first < 25, String(first));
    assert.ok(second > 50 && second < 51, String(second));
  }
);
