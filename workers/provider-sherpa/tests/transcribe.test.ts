import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, waitFor } from "iii-effect";
import { beforeAll, test } from "vitest";

import {
  onRouterReady,
  SherpaFailed,
  speak,
  transcribe,
} from "../src/contracts.ts";
import { Engine } from "../src/engine.ts";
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
      terms: ["Flinkwart", "ship it"],
    }),
    { calls, catalog, events, folder }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    duration_secs: 40,
    model: PARAKEET.id,
    segments: HEARD.segments,
    text: "Milch kaufen.",
  });
  assert.equal(calls[0]?.op, "transcribe");
  assert.equal(calls[0]?.args.audio, "UklGRg==");
  assert.deepEqual(calls[0]?.args.terms, ["Flinkwart", "ship it"]);
  const event = JSON.stringify(eventOf(events, transcribe.id));
  assert.match(event, /"characters":13/u);
  assert.doesNotMatch(event, /Milch|kaufen|UklGRg|Flinkwart|ship it/u);
});

test("a recording that is no WAV is refused with iii's code", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installParakeet(folder);
  const result = await run(call(transcribe, { audio_base64: "UklGRg==" }), {
    catalog,
    engine: Layer.succeed(Engine, {
      run: () =>
        Effect.fail(
          new SherpaFailed({
            message: "the audio is not a WAV file",
            model: PARAKEET.id,
            reason: "invalid_audio",
          })
        ),
    }),
    folder,
  });
  assert.ok(result._tag === "Failure");
  assert.equal(
    Schema.decodeUnknownSync(Schema.Struct({ message: Schema.String }))(
      result.failure
    ).message,
    "provider/invalid_input: the audio is not a WAV file"
  );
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

test("the router hears which way each model works and that it writes live", async ({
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
        speech: Schema.Struct({
          modality: Schema.String,
          streaming: Schema.Boolean,
        }),
      })
    ),
  });
  const { models } = Schema.decodeUnknownSync(Seen)(router.reconciled[0]);
  assert.deepEqual(
    models.map(({ id, speech }) => [id, speech.modality, speech.streaming]),
    [
      [KITTEN.id, "tts", false],
      [PARAKEET.id, "stt", true],
    ]
  );
});

const python = machineOf().python[0] ?? "";
const noPython = !existsSync(python);
const Pieces = Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite]));
let long: typeof Pieces.Type = [];
let short: typeof Pieces.Type = [];
const Words = Schema.Array(
  Schema.Struct({
    end_secs: Schema.Finite,
    start_secs: Schema.Finite,
    text: Schema.String,
  })
);
let words: typeof Words.Type = [];
let read: readonly string[] = [];

// 70 seconds of steady noise with two quiet seconds, and 5 seconds of the same.
const CUT = `
import base64, importlib.util, io, json, sys, wave
import numpy as np
from types import SimpleNamespace
spec = importlib.util.spec_from_file_location("run", sys.argv[1])
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)
def heard(rate, channels, size):
    out = io.BytesIO()
    with wave.open(out, "wb") as audio:
        audio.setnchannels(channels)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframesraw(bytes(size))
    try:
        samples, _ = run.read_wav(base64.b64encode(out.getvalue()).decode())
        return str(samples.shape[0])
    except run.Failure as failure:
        return failure.kind
rate = 16000
samples = np.full(70 * rate, 0.5, dtype=np.float32)
samples[24 * rate : 25 * rate] = 0
samples[50 * rate : 51 * rate] = 0
print(json.dumps([
    [[a / rate, b / rate] for a, b in run.pieces(samples, rate)],
    [[a / rate, b / rate] for a, b in run.pieces(samples[: 5 * rate], rate)],
    run.words_of(SimpleNamespace(
        tokens=[" vom", " ", "3", ".", " De", "zember"],
        timestamps=[0.25, 0.5, 0.75, 1.0, 1.5, 1.75],
        durations=[0.75, 0.0, 0.25, 0.0, 0.25, 9.0],
    ), 10.0, 12.0),
    [heard(8000, 1, 8), heard(44100, 2, 10), heard(1, 1, 8), heard(16000, 1, 0)],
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
  [long, short, words, read] = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Tuple([Pieces, Pieces, Words, Schema.Array(Schema.String)])
    )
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

test.skipIf(noPython)(
  "tokens become whole words, timed within the recording",
  () => {
    assert.deepEqual(words, [
      { end_secs: 10.75, start_secs: 10.25, text: "vom" },
      { end_secs: 11, start_secs: 10.75, text: "3." },
      { end_secs: 12, start_secs: 11.5, text: "Dezember" },
    ]);
  }
);

test.skipIf(noPython)(
  "odd rates and empty files are refused, a cut-off stereo frame is dropped",
  () => {
    assert.deepEqual(read, ["4", "2", "bad_audio", "bad_audio"]);
  }
);
