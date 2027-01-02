"""provider-sherpa's engine: sherpa-onnx speech in both directions, one JSON request per line.

The worker starts this with `python -I run.py` and writes requests to its stdin:

    {"id": 1, "op": "speak", "args": {...}}

and reads one answer per line from its stdout, in any order:

    {"id": 1, "ok": true, "result": {...}}
    {"id": 1, "ok": false, "failure": {"kind": "...", "message": "..."}}

A request nobody waits for any more is taken back with {"id": 1, "op": "cancel"}: what it has not
begun is not done.

The first line it writes is {"ready": true, "version": "<sherpa-onnx version>"}. Speech is made
one request at a time (sherpa-onnx spreads one request over its own threads), and so is text;
neither waits for the other. A sentence, still being said or just said, goes before a long
recording, which gives way after each of its pieces. Unpacking a model runs beside both. Diagnostics go to stderr, never text.
"""

import base64
import binascii
import io
import json
import os
import re
import sys
import tarfile
import threading
import time
import wave
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from functools import lru_cache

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
recognizers = {}

# Parakeet reads one piece at a time, cut at the quietest moment in its last stretch.
PIECE_SECONDS = 30
CUT_SECONDS = 10
QUIET_SECONDS = 0.2
# Live speech is read again and again while it grows, so its pieces are shorter. A recording no
# longer than one is a sentence too: somebody may wait for it, and voice gives it 30 seconds.
LIVE_PIECE_SECONDS = 20
# Somebody who dictates is read again about every second. A recording waits until they have been
# quiet for this long, or it would take seconds of the processor between two of their readings.
DICTATING_SECONDS = 2
# But it never waits longer than this for its next piece, and from this long after it came it waits
# for no dictation at all: whoever sent it gives up after 300 seconds.
PATIENCE_SECONDS = 30
REQUEST_PATIENCE_SECONDS = 120


def processors(limit="/sys/fs/cgroup/cpu.max"):
    """The processors this process may use; a container's limit is not in os.cpu_count()."""
    count = os.cpu_count() or 1
    try:
        with open(limit, encoding="ascii") as file:
            quota, period = file.read().split()
        return max(1, min(count, int(quota) // int(period)))
    except (OSError, ValueError):
        return count


def threads_of(args):
    """More threads than processors take turns on them: a reading then took up to twice as long."""
    return min(int(args.get("threads", 2)), processors())


class Turns:
    """One listener at a time, and whoever dictates before any long recording."""

    def __init__(self):
        self.changed = threading.Condition()
        self.busy = False
        self.speaking = 0
        self.overdue = 0
        self.recording_was_last = False
        self.heard_at = float("-inf")

    def _wait(self, live, patient_until):
        if live:
            # Overdue recordings and people who dictate take turns, so neither waits for all of the others.
            self.changed.wait_for(
                lambda: not self.busy and (self.overdue == 0 or self.recording_was_last)
            )
            return
        until, overdue = min(time.monotonic() + PATIENCE_SECONDS, patient_until), False
        try:
            while True:
                now = time.monotonic()
                if now >= until and not overdue:
                    # From here on every second turn is a recording's, however many people dictate.
                    overdue = True
                    self.overdue += 1
                quiet_at = self.heard_at + DICTATING_SECONDS
                quiet = self.speaking == 0 and now >= quiet_at
                its_turn = overdue and not (self.speaking and self.recording_was_last)
                if not self.busy and (its_turn or quiet):
                    return
                # Whoever ends a turn wakes us; time that passes doesn't.
                times = [at - now for at in (until, quiet_at) if at > now]
                self.changed.wait(min(times) if times else None)
        finally:
            self.overdue -= overdue

    @contextmanager
    def take(self, live=False, patient_until=float("inf")):
        with self.changed:
            self.speaking += live
            try:
                self._wait(live, patient_until)
                self.busy = True
                self.recording_was_last = not live
            finally:
                self.speaking -= live
        try:
            yield
        finally:
            with self.changed:
                self.busy = False
                if live:
                    self.heard_at = time.monotonic()
                self.changed.notify_all()


hearing = Turns()
# The requests under way, and which of them nobody waits for any more.
under_way = set()
cancelled = set()


class Room:
    """How much sound is unpacked at once: any number of recordings may wait, each for hours of it."""

    def __init__(self):
        self.changed = threading.Condition()
        self.held = 0
        # How often each one that waits was passed by a later one, the first to come first.
        self.passed = OrderedDict()

    def _fits(self, ident, waiter, size):
        if ident in cancelled or size == 0:
            return True
        # Whoever was passed often enough is next, or short recordings that keep coming would
        # leave no room for a long one.
        for other, times in self.passed.items():
            if other is waiter:
                break
            if times >= PASSES:
                return False
        # What is too big for the room gets in once it is empty.
        return self.held == 0 or self.held + size <= UNPACKED_BYTES

    @contextmanager
    def take(self, args, size):
        # A sentence never waits here.
        size, waiter = 0 if size <= LONGEST_SENTENCE_BYTES else size, object()
        with self.changed:
            self.passed[waiter] = 0
            self.changed.wait_for(lambda: self._fits(args.get("id"), waiter, size))
            passes = size > 0 and args.get("id") not in cancelled
            for other in self.passed:
                if other is waiter:
                    break
                self.passed[other] += passes
            del self.passed[waiter]
            self.held += size
            # Those behind it may fit now.
            self.changed.notify_all()
        try:
            still_wanted(args)
            yield
        finally:
            with self.changed:
                self.held -= size
                self.changed.notify_all()


room = Room()


def take_back(ident):
    """Nobody waits for `ident` any more: what it has not begun is not done."""
    with room.changed:
        if ident in under_way:
            cancelled.add(ident)
            room.changed.notify_all()


def still_wanted(args):
    """Asked once a request has its turn, before the work that takes long."""
    if args.get("id") in cancelled:
        raise Failure("cancelled", "nobody waits for this any more")

MIN_RATE, MAX_RATE = 8_000, 192_000
# LIVE_PIECE_SECONDS of stereo at 48,000 samples a second, the most a microphone gives.
LONGEST_SENTENCE_BYTES = LIVE_PIECE_SECONDS * 48_000 * 2 * 2
# About 50 minutes at 16,000 samples a second: a short recording is read beside a long one, whose
# reading takes longer than whoever sent the short one waits.
UNPACKED_BYTES = 100_000_000
PASSES = 8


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
        num_threads=threads_of(args),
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
        still_wanted(args)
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


@lru_cache(maxsize=1)
def alphabet(tokens, vocab):
    """Cache only model data. Every BPE piece must have an id or sherpa can log the phrase."""
    with open(tokens, encoding="utf-8") as file:
        symbols = {line.split()[0] for line in file}
    with open(vocab, encoding="utf-8") as file:
        pieces = set()
        for line in file:
            piece, score = line.split()
            float(score)
            pieces.add(piece)
    if "▁" not in pieces or not pieces <= symbols:
        return frozenset()
    return frozenset(piece for piece in pieces if len(piece) == 1)


def hotwords_for(terms, tokens):
    """As provider_scaffold::terms::fitting, also skipping what Parakeet cannot spell."""
    vocab = os.path.join(os.path.dirname(tokens), "bpe.vocab")
    try:
        letters = alphabet(tokens, vocab)
    except (OSError, ValueError, IndexError):
        # Older installations can lack the vocabulary. They still recognise speech.
        return "", None
    if not letters:
        return "", None
    fitting = {}
    for raw in terms:
        # Python split also treats U+001C through U+001F as whitespace. They are controls.
        if re.search(r"[\x1c-\x1f]", raw):
            continue
        term = " ".join(raw.split())
        # Slash separates phrases and colon introduces a score. Only the encoder adds ▁.
        if len(term) > 60 or any(c in "/:▁" or (c != " " and c not in letters) for c in term):
            continue
        if not 1 <= len(re.findall(r"[^\W_]+", term)) <= 5:
            continue
        fitting.setdefault(term.lower(), term)
        if len(fitting) == 100:
            break
    return "/".join(fitting.values()), vocab if fitting else None


def recognizer_for(args, vocab=None):
    """The recognizer for `args["key"]`; only one is kept, since each takes most of a gigabyte."""
    key = args["key"] + ("|beam" if vocab else "")
    if key not in recognizers:
        files = args["files"]
        for name, path in files.items():
            if not os.path.isfile(path):
                raise Failure("not_installed", f"{name} is missing from the model's folder")
        options = {}
        if vocab:
            options = dict(decoding_method="modified_beam_search", max_active_paths=2,
                           modeling_unit="bpe", bpe_vocab=vocab, hotwords_score=1.5)
        recognizers.clear()
        recognizers[key] = sherpa_onnx.OfflineRecognizer.from_transducer(
            **files,
            num_threads=threads_of(args),
            model_type="nemo_transducer",
            **options,
        )
    return recognizers[key]


def read_wav(encoded):
    """A 16-bit WAV as mono samples of 16 bits, and its sample rate."""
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
    # Channels are added up in 32 bits, and only where there are several: a long recording stays small.
    mono = samples[:, 0] if channels == 1 else (samples.sum(axis=1, dtype=np.int32) // channels).astype(np.int16)
    return mono, rate


def loudness(samples):
    """16-bit samples as the model takes them, between -1 and 1."""
    return samples.astype(np.float32) / 32768.0


def pieces(samples, rate, seconds=PIECE_SECONDS):
    """Where each piece starts and ends, in samples."""
    start, longest = 0, seconds * rate
    window = max(1, int(QUIET_SECONDS * rate))
    while samples.size - start > longest:
        first = start + longest - CUT_SECONDS * rate
        tail = loudness(samples[first : start + longest])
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


def read(args, samples, rate, **turn):
    """The recogniser's result for one piece of 16-bit samples, and the seconds it took once it had
    its turn."""
    with hearing.take(**turn):
        still_wanted(args)
        hotwords, vocab = "", None
        if args.get("terms"):
            hotwords, vocab = hotwords_for(args["terms"], args["files"]["tokens"])
        recognizer = recognizer_for(args, vocab)
        started = time.perf_counter()
        stream = recognizer.create_stream(hotwords=hotwords) if hotwords else recognizer.create_stream()
        stream.accept_waveform(rate, loudness(samples))
        recognizer.decode_stream(stream)
        return stream.result, time.perf_counter() - started


def transcribe(args):
    # Base64 writes three bytes as four characters.
    with room.take(args, len(args["audio"]) * 3 // 4):
        return transcribed(args)


def transcribed(args):
    # Taken out of the request, or its text would stay in memory for as long as the reading takes.
    samples, rate = read_wav(args.pop("audio"))
    segments, seconds = [], 0.0
    sentence = samples.size <= LIVE_PIECE_SECONDS * rate
    patient_until = args.get("came", time.monotonic()) + REQUEST_PATIENCE_SECONDS
    for start, end in pieces(samples, rate):
        result, took = read(args, samples[start:end], rate, live=sentence, patient_until=patient_until)
        seconds += took
        segments += words_of(result, start / rate, end / rate)
    return {
        "duration_secs": samples.size / rate,
        "segments": segments,
        "transcription_ms": round(seconds * 1000),
    }


def follow(args):
    """Speech so far, as raw 16-bit mono PCM. The text of its closed pieces is settled: the caller
    sends only what comes after `settled_samples` next time. `text` is the open piece's, and `words` say when each of its words begins in it."""
    try:
        samples = np.frombuffer(base64.b64decode(args["pcm16"], validate=True), dtype="<i2")
    except (ValueError, binascii.Error):
        raise Failure("bad_audio", "the audio is not 16-bit PCM") from None
    rate = int(args["rate"])
    texts, words, seconds, open_from = [], [], 0.0, 0
    for start, end in pieces(samples, rate, LIVE_PIECE_SECONDS):
        open_from, words = start, []
        if end == start:
            texts.append("")
            continue
        result, took = read(args, samples[start:end], rate, live=True)
        texts.append(result.text.strip())
        words = [
            {"text": word["text"], "start_secs": word["start_secs"]}
            for word in words_of(result, 0, (end - start) / rate)
        ]
        seconds += took
    return {
        "settled": " ".join(text for text in texts[:-1] if text),
        "settled_samples": open_from,
        "text": texts[-1],
        "words": words,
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
    # Removing a model waits for the reading under way, not for a pause of those who dictate.
    with hearing.take(live=True):
        heard = [key for key in recognizers if key.startswith(args["prefix"])]
        for key in heard:
            del recognizers[key]
        alphabet.cache_clear()
    return {"dropped": len(dropped) + len(heard)}


OPS = {"speak": speak, "transcribe": transcribe, "follow": follow, "unpack": unpack, "forget": forget}


def answer(request):
    ident = request.get("id")
    try:
        op = OPS.get(request.get("op"))
        if op is None:
            raise Failure("bad_request", "unknown op")
        args = {**(request.pop("args", None) or {}), "id": ident, "came": request.get("came", time.monotonic())}
        write({"id": ident, "ok": True, "result": op(args)})
    except Failure as failure:
        write({"id": ident, "ok": False, "failure": {"kind": failure.kind, "message": str(failure)}})
    except Exception as error:  # noqa: BLE001 - every request gets an answer
        print(f"provider-sherpa: {type(error).__name__}", file=sys.stderr, flush=True)
        write({"id": ident, "ok": False, "failure": {"kind": "engine", "message": type(error).__name__}})
    finally:
        # Together, or a `cancel` between the two would leave the id behind.
        with room.changed:
            under_way.discard(ident)
            cancelled.discard(ident)


def main():
    write({"ready": True, "version": sherpa_onnx.__version__})
    # Live speech and recordings have threads of their own, so recordings that wait for their turn
    # hold up neither a dictation nor reading aloud. A sentence sent whole is a recording here, so
    # there is a thread for more of them than ever wait at once.
    with (
        ThreadPoolExecutor(max_workers=4) as pool,
        ThreadPoolExecutor(max_workers=8) as live,
        ThreadPoolExecutor(max_workers=64) as recordings,
    ):
        pools = {"follow": live, "transcribe": recordings}
        for line in sys.stdin:
            try:
                request = json.loads(line)
            except json.JSONDecodeError:
                print("provider-sherpa: a request that is not JSON", file=sys.stderr, flush=True)
                continue
            finally:
                line = None  # Or the sound in it stays until the next request.
            if request.get("op") == "cancel":
                take_back(request.get("id"))
                continue
            under_way.add(request.get("id"))
            request["came"] = time.monotonic()
            pools.get(request.get("op"), pool).submit(answer, request)


if __name__ == "__main__":
    main()
