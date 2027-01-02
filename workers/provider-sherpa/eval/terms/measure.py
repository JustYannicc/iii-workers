"""Run from the worker with Python 3.12 and python/requirements.txt installed."""

import base64
import hashlib
import json
import resource
import subprocess
import sys
import tarfile
import tempfile
import time
import wave
from pathlib import Path

from corpus import LONG, TERMS, cases
from score import report

WORKER = Path(__file__).resolve().parents[2]
CATALOG = {entry["id"]: entry for entry in json.loads((WORKER / "src/catalog.json").read_text())}
VOICE = CATALOG["sherpa-onnx-supertonic-3-tts-int8-2026-05-11"]
LISTENER = CATALOG["sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8"]
LISTS = {0: [], len(TERMS): TERMS, len(LONG): LONG}
ROWS = list(cases())


def download(url, pin, path):
    subprocess.run(["curl", "-fsSL", "--retry", "4", "--retry-all-errors",
                    "--output", path, url], check=True)
    with path.open("rb") as file:
        if path.stat().st_size != pin["bytes"] or hashlib.file_digest(file, "sha256").hexdigest() != pin["sha256"]:
            raise ValueError(f"Size or digest mismatch for {path.name}")


def models(folder):
    archive = folder / "voice.tar.bz2"
    download(VOICE["url"], VOICE, archive)
    with tarfile.open(archive, "r:bz2") as bundle:
        bundle.extractall(folder, filter="data")
    for item in LISTENER["files"]:
        download(f'{LISTENER["url"]}/{item["path"]}', item, folder / item["path"])


def synthesize(run, folder):
    model = folder / VOICE["id"]
    files = {name: str(next(model.glob(f"{name}*.onnx")))
             for name in ("duration_predictor", "text_encoder", "vector_estimator", "vocoder")}
    files.update(tts_json=str(model / "tts.json"),
                 unicode_indexer=str(next(model.glob("unicode_indexer*.bin"))),
                 voice_style=str(next(model.glob("voice*.bin"))))
    for i, row in enumerate(ROWS):
        speech = run.speak(dict(key=VOICE["id"], family="supertonic", files=files, threads=2,
                                sid=row["sid"], text=row["text"], extra={"lang": row["language"]}))
        with wave.open(str(folder / f"{i}.wav"), "wb") as audio:
            audio.setparams((1, 2, speech["sample_rate"], 0, "NONE", ""))
            audio.writeframes(base64.b64decode(speech["pcm16"]))


def measure(run, folder, count):
    files = {name: str(next(folder.glob(f"{name}*.onnx"))) for name in ("decoder", "encoder", "joiner")}
    files["tokens"] = str(folder / "tokens.txt")
    terms = LISTS[count]

    def read(i, hints):
        args = dict(key=LISTENER["id"] + "|2", threads=2, files=files,
                    audio=base64.b64encode((folder / f"{i}.wav").read_bytes()).decode())
        if hints:
            args["terms"] = hints
        start = time.perf_counter()
        answer = run.transcribe(args)
        elapsed = time.perf_counter() - start
        return " ".join(s["text"] for s in answer["segments"]), answer["duration_secs"], elapsed

    def peak():
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024  # Linux KiB

    _, _, cold = read(0, terms)
    if terms and run.hotwords_for(terms, files["tokens"])[0].split("/") != terms:
        raise ValueError("The requested list did not reach the recognizer intact")
    expected = "modified_beam_search" if terms else "greedy_search"
    if [r.config.decoding_method for r in run.recognizers.values()] != [expected]:
        raise ValueError("Unexpected decoder or recognizer count")
    texts, durations, times = zip(*(read(i, terms) for i in range(len(ROWS))))
    if not any(texts):
        raise ValueError("The recognizer returned only empty transcripts")
    result = dict(count=count, cold=cold, texts=texts, seconds=times, speech=durations,
                  peak_mib=peak(), seconds_per_minute=60 * sum(times) / sum(durations))
    # Measure loading the other decoder after this condition, outside its time and peak.
    _, _, result["switch_seconds"] = read(0, [] if terms else TERMS)
    result["switch_peak_mib"] = peak()
    (folder / f"{count}.json").write_text(json.dumps(result))


def main(out):
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        models(folder)
        # Each process has its own peak RSS. Synthesis ends before any recognizer loads.
        for stage in ["speak", *LISTS]:
            print(f"Running {stage}", flush=True)
            subprocess.run([sys.executable, __file__, str(folder), str(stage)], check=True)
        results = [json.loads((folder / f"{n}.json").read_text()) for n in LISTS]
    summary = report(ROWS, results)
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.md").write_text(summary)
    (out / "measurements.json").write_text(json.dumps(
        dict(voice=VOICE["id"], listener=LISTENER["id"], rows=ROWS, terms=LONG, results=results), ensure_ascii=False, indent=2))
    print(summary, end="")


if __name__ == "__main__":
    if len(sys.argv) == 2:
        main(Path(sys.argv[1]))
    else:
        sys.path.insert(0, str(WORKER / "python"))
        import run

        if sys.argv[2] == "speak":
            synthesize(run, Path(sys.argv[1]))
        else:
            measure(run, Path(sys.argv[1]), int(sys.argv[2]))
