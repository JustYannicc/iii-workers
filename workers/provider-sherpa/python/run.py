"""provider-sherpa's engine: sherpa-onnx speech in both directions, one JSON request per line.

The worker starts this with `python -I run.py` and writes requests to its stdin:

    {"id": 1, "op": "speak", "args": {...}}

and reads one answer per line from its stdout, in any order:

    {"id": 1, "ok": true, "result": {...}}
    {"id": 1, "ok": false, "failure": {"kind": "...", "message": "..."}}

The first line it writes is {"ready": true, "version": "<sherpa-onnx version>"}. Speech is made
one request at a time (sherpa-onnx spreads one request over its own threads), and so is text;
neither waits for the other. Unpacking a model runs beside both. Diagnostics go to stderr, never text.
"""

import base64
import binascii
import io
import json
import os
import sys
import tarfile
import threading
import time
import wave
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
hear_lock = threading.Lock()
recognizers = {}

# Parakeet reads one piece at a time, cut at the quietest moment in its last stretch.
PIECE_SECONDS = 30
CUT_SECONDS = 10
QUIET_SECONDS = 0.2

MIN_RATE, MAX_RATE = 8_000, 192_000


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


def recognizer_for(args):
    """The recognizer for `args["key"]`; only one is kept, since each takes most of a gigabyte."""
    key = args["key"]
    if key not in recognizers:
        files = args["files"]
        for name, path in files.items():
            if not os.path.isfile(path):
                raise Failure("not_installed", f"{name} is missing from the model's folder")
        recognizers.clear()
        recognizers[key] = sherpa_onnx.OfflineRecognizer.from_transducer(
            **files,
            num_threads=int(args.get("threads", 2)),
            model_type="nemo_transducer",
        )
    return recognizers[key]


def read_wav(encoded):
    """A 16-bit WAV as mono samples between -1 and 1, and its sample rate."""
    try:
        with wave.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as audio:
            if audio.getsampwidth() != 2:
                raise Failure("bad_audio", "the WAV is not 16-bit PCM")
            rate, channels = audio.getframerate(), audio.getnchannels()
            if not MIN_RATE <= rate <= MAX_RATE:
                raise Failure("bad_audio", f"the WAV has {rate} samples a second")
            samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")
            # A file that was cut off can end inside a frame.
            samples = samples[: samples.size // channels * channels].reshape(-1, channels)
    except (wave.Error, EOFError, ValueError, binascii.Error):
        raise Failure("bad_audio", "the audio is not a WAV file") from None
    if samples.size == 0:
        raise Failure("bad_audio", "the WAV has no audio")
    samples = samples.astype(np.float32) / 32768.0
    return samples.mean(axis=1), rate


def pieces(samples, rate):
    """Where each piece starts and ends, in samples."""
    start, longest = 0, PIECE_SECONDS * rate
    window = max(1, int(QUIET_SECONDS * rate))
    while samples.size - start > longest:
        first = start + longest - CUT_SECONDS * rate
        tail = samples[first : start + longest]
        tail = tail[: tail.size // window * window].reshape(-1, window)
        quietest = int(np.argmin(np.square(tail).mean(axis=1)))
        end = first + quietest * window + window // 2
        yield start, end
        start = end
    yield start, samples.size


def words_of(result, offset, end):
    """The words of one piece with their times. A space starts a word, also as a token of its own,
    as the model writes it before a number."""
    words = []
    starts = list(result.timestamps)
    lengths = list(result.durations)
    fresh = True
    for at, token in enumerate(result.tokens):
        begins = offset + starts[at]
        stops = begins + (lengths[at] if at < len(lengths) else 0)
        if token.strip(" \u2581") == "":
            fresh = True
            continue
        if not fresh and not token.startswith((" ", "\u2581")):
            words[-1]["text"] += token
            words[-1]["end_secs"] = min(max(stops, words[-1]["start_secs"]), end)
        else:
            if words:
                # The model's times are rounded, so one word can seem to end after the next begins.
                words[-1]["end_secs"] = max(words[-1]["start_secs"], min(words[-1]["end_secs"], begins))
            words.append({
                "text": token.strip(" \u2581"),
                "start_secs": min(begins, end),
                "end_secs": min(max(stops, begins), end),
            })
        fresh = False
    return words


def transcribe(args):
    samples, rate = read_wav(args["audio"])
    segments = []
    with hear_lock:
        recognizer = recognizer_for(args)
        started = time.perf_counter()
        for start, end in pieces(samples, rate):
            stream = recognizer.create_stream()
            stream.accept_waveform(rate, samples[start:end])
            recognizer.decode_stream(stream)
            segments += words_of(stream.result, start / rate, end / rate)
        seconds = time.perf_counter() - started
    return {
        "duration_secs": samples.size / rate,
        "segments": segments,
        "transcription_ms": round(seconds * 1000),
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
    with hear_lock:
        heard = [key for key in recognizers if key.startswith(args["prefix"])]
        for key in heard:
            del recognizers[key]
    return {"dropped": len(dropped) + len(heard)}


OPS = {"speak": speak, "transcribe": transcribe, "unpack": unpack, "forget": forget}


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
