import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";

import { call } from "iii-effect";
import { beforeAll, test } from "vitest";

import { transcribe } from "../src/contracts.ts";
import { machineOf, RUN } from "../src/machine.ts";
import { installParakeet, modelFolder, PARAKEET, run } from "./harness.ts";
import type { EngineCall } from "./harness.ts";

test("an older router and an empty list give the engine its original request", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installParakeet(folder);
  const calls: EngineCall[] = [];
  const results = await Promise.all(
    [{}, { terms: [] }].map(
      async (input) =>
        await run(call(transcribe, { audio_base64: "UklGRg==", ...input }), {
          calls,
          catalog: [PARAKEET],
          folder,
        })
    )
  );
  assert.deepEqual(
    results.map((result) => result._tag),
    ["Success", "Success"]
  );
  assert.equal(calls.length, 2);
  assert.equal(Object.hasOwn(calls[0]?.args ?? {}, "terms"), false);
  assert.deepEqual(calls[1], calls[0]);
});

const python = machineOf().python[0] ?? "";
const noPython = !existsSync(python);

const PROGRAM = String.raw`
import base64, importlib.util, io, string, sys, tempfile, wave, weakref
from pathlib import Path
from types import SimpleNamespace
spec = importlib.util.spec_from_file_location("run", sys.argv[1])
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)

loads, streams, held = [], [], []
class Recognizer:
    def __init__(self, **options):
        assert not any(ref() for ref in held)
        held.append(weakref.ref(self))
        loads.append(options)
    def create_stream(self, **options):
        streams.append(options)
        return SimpleNamespace(accept_waveform=lambda rate, samples: None)
    def decode_stream(self, stream):
        stream.result = SimpleNamespace(text="heard", tokens=["heard"], timestamps=[0], durations=[0])

run.sherpa_onnx.OfflineRecognizer = SimpleNamespace(from_transducer=Recognizer)
with tempfile.TemporaryDirectory() as folder:
    tokens, vocab = Path(folder, "tokens.txt"), Path(folder, "bpe.vocab")
    letters = "▁é/:-." + string.ascii_letters + string.digits
    tokens.write_text("".join(f"{letter} {i}\n" for i, letter in enumerate(letters)))
    args = {"files": {"tokens": str(tokens)}, "threads": 1, "key": "parakeet|1"}
    pcm = bytes(16000)
    live = dict(args, pcm16=base64.b64encode(pcm).decode(), rate=8000)
    sound = io.BytesIO()
    with wave.open(sound, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(pcm)
    recording = dict(args, audio=base64.b64encode(sound.getvalue()).decode())
    run.follow(dict(live, terms=["missing vocab"]))
    vocab.write_text("".join(f"{letter}\t-1.0\n" for letter in letters))
    invalid = ["", "--", "x/extra", "x :9", "x▁y", "a-b.c-d.e-f", "a\x00b", "a\x1cb", "a🐝", "é"*61]
    run.follow(dict(live, terms=invalid))
    assert len(loads) == 1 and streams == [{}, {}]
    assert loads[0] == dict(tokens=str(tokens), num_threads=1, model_type="nemo_transducer")
    run.transcribe(dict(recording, terms=invalid + ["  Brisk\n Note ", "BRISK note", "é"*60]))
    assert streams[-1] == {"hotwords": "Brisk Note/" + "é"*60}
    assert loads[1] == dict(loads[0], modeling_unit="bpe", bpe_vocab=str(vocab),
                            hotwords_score=1.5, max_active_paths=2, decoding_method="modified_beam_search")
    run.follow(dict(live, terms=["something else"]))
    assert streams[-1] == {"hotwords": "something else"} and len(loads) == 2
    terms = [f"word{i}" for i in range(105)]
    run.follow(dict(live, terms=terms))
    assert streams[-1] == {"hotwords": "/".join(terms[:100])}
    run.follow(live)
    assert streams[-1] == {} and loads == [loads[0], loads[1], loads[0]]
    assert run.forget({"prefix": "parakeet|"}) == {"dropped": 1}
    vocab.write_text("▁ -1\na -2\nmissing -3\n")
    run.follow(dict(live, terms=["a"]))
    assert streams[-1] == {}
`;

let checked: SpawnSyncReturns<string> | undefined;
beforeAll(() => {
  if (noPython) {
    return;
  }
  checked = spawnSync(python, ["-I", "-c", PROGRAM, RUN], {
    encoding: "utf-8",
  });
});

test.skipIf(noPython)(
  "only spellable terms reach each stream and only one recognizer stays loaded",
  () => {
    assert.ok(checked);
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(checked.stderr, "");
  }
);
