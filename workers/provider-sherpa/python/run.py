"""provider-sherpa's engine: sherpa-onnx text to speech, one JSON request per line.

The worker starts this with `python -I run.py` and writes requests to its stdin:

    {"id": 1, "op": "speak", "args": {...}}

and reads one answer per line from its stdout, in any order:

    {"id": 1, "ok": true, "result": {...}}
    {"id": 1, "ok": false, "failure": {"kind": "...", "message": "..."}}

The first line it writes is {"ready": true, "version": "<sherpa-onnx version>"}. Speech is made
one request at a time (sherpa-onnx spreads one request over its own threads); unpacking a model
runs beside it, so an install does not hold up speaking. Diagnostics go to stderr, never text.
"""

import base64
import json
import os
import sys
import tarfile
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import sherpa_onnx

FAMILIES = {
    "vits": sherpa_onnx.OfflineTtsVitsModelConfig,
    "kokoro": sherpa_onnx.OfflineTtsKokoroModelConfig,
    "kitten": sherpa_onnx.OfflineTtsKittenModelConfig,
    "supertonic": sherpa_onnx.OfflineTtsSupertonicModelConfig,
}


class Failure(Exception):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind


out_lock = threading.Lock()
speak_lock = threading.Lock()
loaded = OrderedDict()


def write(message):
    line = json.dumps(message, separators=(",", ":"))
    with out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def engine_for(args):
    """The loaded model for `args["key"]`, loading it and dropping the oldest beyond `keep`."""
    key = args["key"]
    if key in loaded:
        loaded.move_to_end(key)
        return loaded[key]
    family = args["family"]
    if family not in FAMILIES:
        raise Failure("bad_request", f"unknown family {family}")
    files = {name: value for name, value in args["files"].items() if value != ""}
    for name, value in files.items():
        for path in str(value).split(","):
            if name not in ("lang",) and not os.path.exists(path):
                raise Failure("not_installed", f"{name} is missing from the model's folder")
    model = sherpa_onnx.OfflineTtsModelConfig(
        num_threads=int(args.get("threads", 2)),
        provider="cpu",
        debug=False,
    )
    setattr(model, family, FAMILIES[family](**files))
    config = sherpa_onnx.OfflineTtsConfig(
        model=model,
        rule_fsts=args.get("rule_fsts", ""),
        max_num_sentences=1,
    )
    if not config.validate():
        raise Failure("bad_model", "sherpa-onnx refused the model's files")
    engine = sherpa_onnx.OfflineTts(config)
    loaded[key] = engine
    while len(loaded) > max(1, int(args.get("keep", 2))):
        loaded.popitem(last=False)
    return engine


def speak(args):
    with speak_lock:
        engine = engine_for(args)
        sid = int(args.get("sid", 0))
        if sid < 0 or sid >= engine.num_speakers:
            raise Failure("bad_voice", f"speaker {sid} is not one of 0..{engine.num_speakers - 1}")
        config = sherpa_onnx.GenerationConfig()
        config.sid = sid
        config.speed = float(args.get("speed", 1.0))
        for name, value in (args.get("extra") or {}).items():
            config.extra[name] = value
        started = time.perf_counter()
        first = []

        def on_chunk(_samples, _progress):
            if not first:
                first.append(time.perf_counter() - started)
            return 1

        audio = engine.generate(args["text"], config, on_chunk)
        seconds = time.perf_counter() - started
    samples = np.asarray(audio.samples, dtype=np.float32)
    if samples.size == 0:
        raise Failure("no_audio", "the model made no audio for this text")
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    return {
        "sample_rate": int(audio.sample_rate),
        "samples": int(samples.size),
        "pcm16": base64.b64encode(pcm).decode("ascii"),
        "synthesis_ms": round(seconds * 1000),
        "first_audio_ms": round(first[0] * 1000) if first else None,
    }


def unpack(args):
    """Unpack a release archive into `into`, refusing members that leave it (tarfile's data filter)."""
    with tarfile.open(args["archive"], "r:bz2") as archive:
        archive.extractall(args["into"], filter="data")
    return {"unpacked": True}


def forget(args):
    with speak_lock:
        dropped = [key for key in loaded if key.startswith(args["prefix"])]
        for key in dropped:
            del loaded[key]
    return {"dropped": len(dropped)}


OPS = {"speak": speak, "unpack": unpack, "forget": forget}


def answer(request):
    ident = request.get("id")
    try:
        op = OPS.get(request.get("op"))
        if op is None:
            raise Failure("bad_request", "unknown op")
        write({"id": ident, "ok": True, "result": op(request.get("args") or {})})
    except Failure as failure:
        write({"id": ident, "ok": False, "failure": {"kind": failure.kind, "message": str(failure)}})
    except Exception as error:  # noqa: BLE001 - every request gets an answer
        print(f"provider-sherpa: {type(error).__name__}", file=sys.stderr, flush=True)
        write({"id": ident, "ok": False, "failure": {"kind": "engine", "message": type(error).__name__}})


def main():
    write({"ready": True, "version": sherpa_onnx.__version__})
    with ThreadPoolExecutor(max_workers=4) as pool:
        for line in sys.stdin:
            try:
                request = json.loads(line)
            except json.JSONDecodeError:
                print("provider-sherpa: a request that is not JSON", file=sys.stderr, flush=True)
                continue
            pool.submit(answer, request)


if __name__ == "__main__":
    main()
