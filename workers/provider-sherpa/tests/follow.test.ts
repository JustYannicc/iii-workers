// python/run.py's `follow` and whose turn it is, with a recogniser that answers how much it was
// given. Needs python/.venv or SHERPA_PYTHON; no model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { Schema } from "effect";
import { beforeAll, test } from "vitest";

import { machineOf, RUN } from "../src/machine.ts";

const python = machineOf().python[0] ?? "";
const noPython = !existsSync(python);

const PROGRAM = `
import base64, importlib.util, io, json, os, sys, tempfile, threading, time, wave
import numpy as np
from types import SimpleNamespace
spec = importlib.util.spec_from_file_location("run", sys.argv[1])
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)
# A hundred samples a second keep the sums plain; a real recording has 8,000 or more.
rate = 100
run.MIN_RATE = rate

class Stream:
    def accept_waveform(self, rate, samples):
        self.samples = samples

class Result:
    def __init__(self, text):
        self.text = text

class Recognizer:
    def create_stream(self):
        return Stream()
    def decode_stream(self, stream):
        stream.result = Result(f" {stream.samples.size} " if np.any(stream.samples) else "")

# What sherpa-onnx is told, on a machine with one processor.
told, real_processors = {}, run.processors
run.processors = lambda: 1
run.sherpa_onnx.OfflineRecognizer = SimpleNamespace(from_transducer=lambda **given: told.update(given))
run.recognizer_for({"key": "k", "files": {"tokens": sys.argv[1]}, "threads": 4})
run.processors = real_processors

# Every reading has one word, which begins half a second in.
run.words_of = lambda result, offset, end: [{"text": result.text.strip(), "start_secs": offset + 0.5, "end_secs": end}] if result.text else []
run.recognizer_for = lambda args, vocab=None: Recognizer()
said = np.full(45 * rate, 8000, dtype="<i2")
said[15 * rate : 16 * rate] = 0
pcm = lambda samples: base64.b64encode(samples.tobytes()).decode("ascii")
follow = lambda samples: run.follow({"pcm16": pcm(samples), "rate": rate})
short, long, nothing = follow(said[: 5 * rate]), follow(said), follow(said[:0])
try:
    run.follow({"pcm16": "?", "rate": rate})
    bad = None
except run.Failure as failure:
    bad = failure.kind

# follow asks for its turn as live speech, transcribe as a recording.
asked, take = [], run.hearing.take
run.hearing.take = lambda live=False, **turn: (asked.append(live), take(live, **turn))[1]
follow(said[: 5 * rate])
def recording_of(samples):
    sound = io.BytesIO()
    with wave.open(sound, "wb") as file:
        file.setnchannels(1), file.setsampwidth(2), file.setframerate(rate)
        file.writeframes(samples.tobytes())
    return {"audio": base64.b64encode(sound.getvalue()).decode("ascii")}
run.transcribe(recording_of(said[: 5 * rate]))
run.transcribe(recording_of(said[: 25 * rate]))
run.hearing.take = take

# Recordings that fill their threads hold up neither live speech, nor reading aloud, nor a sentence sent
# whole: each ends only once all three have answered.
heard, spoken, sentence, order_of_answers = threading.Event(), threading.Event(), threading.Event(), []
run.OPS = {
    "transcribe": lambda args: sentence.set() if args.get("short") else heard.wait(10) and spoken.wait(10) and sentence.wait(10),
    "follow": lambda args: heard.set(),
    "speak": lambda args: spoken.set(),
}
run.write = lambda message: order_of_answers.append(message.get("id"))
sys.stdin = io.StringIO("".join(json.dumps({"id": n, "op": {41: "follow", 42: "speak"}.get(n, "transcribe"), "args": {"short": n == 43}}) + "\\n" for n in range(1, 44)))
run.main()

# A request that is taken back while it waits is not read, and one that breaks gives its turn back.
read_for, refusals, waits = [], [], threading.Event()
real_read = Recognizer.decode_stream
def counting(self, stream):
    read_for.append(stream.samples.size)
    waits.wait(10)
    real_read(self, stream)
Recognizer.decode_stream = counting
run.OPS = {"follow": run.follow}
run.write = lambda message: refusals.append((message.get("id"), message.get("ok"))) if "id" in message else None
def lines():
    ask = lambda n, seconds: json.dumps({"id": n, "op": "follow", "args": {"pcm16": pcm(said[: seconds * rate]), "rate": rate}}) + "\\n"
    yield ask(21, 1)
    while not read_for:
        time.sleep(0.01)
    yield ask(22, 2)
    while run.hearing.speaking == 0:
        time.sleep(0.01)
    yield json.dumps({"id": 22, "op": "cancel"}) + "\\n"
    yield json.dumps({"id": 99, "op": "cancel"}) + "\\n"
    waits.set()
sys.stdin = lines()
run.main()
Recognizer.decode_stream = real_read
left_over = len(run.under_way) + len(run.cancelled)
try:
    with run.hearing.take(True):
        raise ValueError("broken")
except ValueError:
    pass
free = threading.Thread(target=lambda: run.follow({"pcm16": pcm(said[: rate]), "rate": rate}))
free.start()
free.join(5)
taken_back = {"read": read_for, "answers": sorted(refusals), "left_over": left_over, "free_again": not free.is_alive()}

# One listens; then a recording asks for its turn, and after it a live sentence.
order, waiting = [], threading.Event()
def ask(name, live):
    with run.hearing.take(live):
        order.append(name)
with run.hearing.take():
    recording = threading.Thread(target=ask, args=("recording", False))
    sentence = threading.Thread(target=ask, args=("sentence", True))
    recording.start()
    sentence.start()
    while run.hearing.speaking == 0:
        pass
recording.join(10)
sentence.join(10)

# Somebody dictates: a reading, a short wait for more sound, a reading. The recording waits for both.
run.DICTATING_SECONDS = 0.5
talk = []
def note(name, live):
    with run.hearing.take(live):
        talk.append(name)
note("first", True)
recording = threading.Thread(target=note, args=("recording", False))
recording.start()
threading.Event().wait(0.1)
note("second", True)
recording.join(10)
# And it gets its turn although the dictation goes on.
run.DICTATING_SECONDS, run.PATIENCE_SECONDS = 60, 0.2
note("third", True)
impatient = threading.Thread(target=note, args=("impatient recording", False))
impatient.start()
impatient.join(10)
# Nor do two people hold it back whose readings overlap without a gap.
run.DICTATING_SECONDS, run.PATIENCE_SECONDS = 0.1, 0.3
over = threading.Event()
def dictate():
    while not over.is_set():
        with run.hearing.take(True):
            time.sleep(0.05)
two = [threading.Thread(target=dictate) for _ in range(2)]
for one in two:
    one.start()
crowded = threading.Thread(target=note, args=("recording among two", False))
crowded.start()
crowded.join(5)
got_its_turn = not crowded.is_alive()
over.set()
crowded.join(10)
for one in two:
    one.join(10)

# Several recordings that are overdue and somebody who dictates take turns.
run.DICTATING_SECONDS, run.PATIENCE_SECONDS = 60, 0
turns = []
def turn(name, live):
    with run.hearing.take(live):
        turns.append(name)
with run.hearing.take(True):
    crowd = [threading.Thread(target=turn, args=one) for one in (("r", False), ("r", False), ("r", False), ("live", True), ("live", True))]
    for one in crowd:
        one.start()
    while run.hearing.speaking < 2 or run.hearing.overdue < 3:
        time.sleep(0.01)
for one in crowd:
    one.join(10)
# A long recording is patient once, not again for each of its pieces.
run.DICTATING_SECONDS, run.PATIENCE_SECONDS, run.REQUEST_PATIENCE_SECONDS = 60, 5, 0.3
with run.hearing.take(True):
    pass
began = time.monotonic()
run.transcribe(recording_of(np.tile(said, 3)))
waited = time.monotonic() - began

# While a long recording is unpacked, a second long one waits and a short one does not; a sentence goes
# in although those two fill the room, and one that is taken back stops waiting.
run.DICTATING_SECONDS, run.LONGEST_SENTENCE_BYTES, run.UNPACKED_BYTES = 0, 10 * rate * 2, 71 * rate * 2
inside, done, gate, said_it, real_wav = [], [], threading.Event(), threading.Event(), run.read_wav
def held_open(encoded):
    samples, given = real_wav(encoded)
    inside.append(samples.size // rate)
    if samples.size == said.size:
        gate.wait(20)
    if samples.size == 25 * rate:
        said_it.wait(5)
    return samples, given
def send(name, sound):
    run.under_way.add(name)
    try:
        run.transcribe({**recording_of(sound), "id": name})
        done.append(name)
    except run.Failure as failure:
        done.append(f"{name} {failure.kind}")
run.read_wav = held_open
sent = {name: threading.Thread(target=send, args=(name, sound), daemon=True) for name, sound in (("long", said), ("second long", said), ("taken back", said), ("short", said[: 25 * rate]), ("sentence", said[: 5 * rate]), ("too big", np.tile(said, 2)))}
sent["long"].start()
def until(ready):
    deadline = time.monotonic() + 5
    while not ready() and time.monotonic() < deadline:
        time.sleep(0.01)
until(lambda: len(inside) == 1)
for name in ("second long", "taken back", "short"):
    sent[name].start()
until(lambda: len(inside) == 2)
sent["sentence"].start()
sent["sentence"].join(2)
while_full = list(done)
said_it.set()
sent["short"].join(5)
# Both that wait are asleep again after the others ended, so only taking it back can wake it.
until(lambda: len(run.room.changed._waiters) == 2)
run.take_back("taken back")
sent["taken back"].join(5)
beside, inside_then = sorted(done), sorted(inside)
# What is bigger than the whole room gets in once it is empty.
sent["too big"].start()
gate.set()
for one in sent.values():
    one.join(10)
run.read_wav = real_wav
run.under_way.clear()
run.cancelled.clear()
unpacked = {"after": sorted(done), "beside": beside, "held": run.room.held, "inside": inside_then, "while_full": while_full}

# A long recording that waits is passed by later short ones, but not for ever.
order_in, hold, slots = [], threading.Event(), run.Room()
run.LONGEST_SENTENCE_BYTES, run.UNPACKED_BYTES, run.PASSES = 0, 10, 2
def enter(name, size, stay=None):
    with slots.take({"id": name}, size):
        order_in.append(name)
        if stay:
            stay.wait(20)
crowd = [threading.Thread(target=enter, args=("first", 5, hold), daemon=True)]
crowd[0].start()
until(lambda: order_in == ["first"])
def start(name, size, waiting):
    crowd.append(threading.Thread(target=enter, args=(name, size), daemon=True))
    crowd[-1].start()
    until(lambda: len(slots.passed) == waiting)
start("long", 9, 1)
for name in ("short 1", "short 2"):
    start(name, 1, 1)
    crowd[-1].join(5)
start("short 3", 2, 2)
hold.set()
for one in crowd:
    one.join(10)

# Two channels become one, also when both are as loud as they can be.
stereo = io.BytesIO()
with wave.open(stereo, "wb") as file:
    file.setnchannels(2), file.setsampwidth(2), file.setframerate(rate)
    file.writeframes(np.array([32767, 32767, 100, -300], dtype="<i2").tobytes())
mono = [int(sample) for sample in run.read_wav(base64.b64encode(stereo.getvalue()).decode("ascii"))[0]]

def limited(text):
    with tempfile.NamedTemporaryFile("w", delete=False) as file:
        file.write(text)
    allowed = run.processors(file.name)
    os.unlink(file.name)
    return allowed
count = os.cpu_count()
processors = [limited("100000 100000\\n") == 1, limited("50000 100000\\n") == 1, limited("max 100000\\n") == count, run.processors("/nowhere") == count]
print(json.dumps({"order_in": order_in, "mono": mono, "unpacked": unpacked, "taken_back": taken_back, "waited": waited, "asked": asked, "first_answers": sorted(order_of_answers[1:4]), "turns": turns, "got_its_turn": got_its_turn, "threads": told["num_threads"], "talk": talk, "processors": processors, "bad": bad, "long": long, "nothing": nothing,  "order": order, "short": short}))
`;

const Followed = Schema.Struct({
  settled: Schema.String,
  settled_samples: Schema.Int,
  text: Schema.String,
  transcription_ms: Schema.Finite,
  words: Schema.Array(
    Schema.Struct({ start_secs: Schema.Finite, text: Schema.String })
  ),
});
const Answer = Schema.Struct({
  asked: Schema.Array(Schema.Boolean),
  first_answers: Schema.Array(Schema.Int),
  got_its_turn: Schema.Boolean,
  threads: Schema.Int,
  turns: Schema.Array(Schema.String),
  waited: Schema.Finite,
  bad: Schema.NullOr(Schema.String),
  long: Followed,
  mono: Schema.Array(Schema.Int),
  order_in: Schema.Array(Schema.String),
  nothing: Followed,
  order: Schema.Array(Schema.String),
  processors: Schema.Array(Schema.Boolean),
  talk: Schema.Array(Schema.String),
  short: Followed,
  taken_back: Schema.Struct({
    answers: Schema.Array(Schema.Tuple([Schema.Int, Schema.Boolean])),
    free_again: Schema.Boolean,
    left_over: Schema.Int,
    read: Schema.Array(Schema.Int),
  }),
  unpacked: Schema.Struct({
    after: Schema.Array(Schema.String),
    beside: Schema.Array(Schema.String),
    held: Schema.Int,
    inside: Schema.Array(Schema.Int),
    while_full: Schema.Array(Schema.String),
  }),
});
let answer: typeof Answer.Type | undefined;

beforeAll(() => {
  if (noPython) {
    return;
  }
  const ran = spawnSync(python, ["-I", "-c", PROGRAM, RUN], {
    encoding: "utf-8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  answer = Schema.decodeUnknownSync(Schema.fromJsonString(Answer))(ran.stdout);
}, 60_000);

test.skipIf(noPython)(
  "a sentence is one open piece; a long speech settles its pieces where it was quiet",
  () => {
    assert.ok(answer);
    assert.equal(answer.short.settled, "");
    assert.equal(answer.short.settled_samples, 0);
    assert.equal(answer.short.text, "500");
    assert.deepEqual(answer.short.words, [{ start_secs: 0.5, text: "500" }]);
    // The open piece's words, by its own start.
    assert.deepEqual(answer.long.words, [
      { start_secs: 0.5, text: answer.long.text },
    ]);
    // 45 seconds: the first piece ends in the quiet second, and the rest has no quiet place.
    const pieces = answer.long.settled.split(" ").map(Number);
    assert.ok((pieces[0] ?? 0) >= 1500 && (pieces[0] ?? 0) <= 1600);
    assert.equal(
      pieces.reduce((sum, piece) => sum + piece, 0),
      answer.long.settled_samples
    );
    assert.equal(
      answer.long.settled_samples + Number(answer.long.text),
      4500,
      "no sound is lost or read twice"
    );
  }
);

test.skipIf(noPython)(
  "no sound is no text, and what is not sound is refused",
  () => {
    assert.ok(answer);
    assert.equal(answer.nothing.text, "");
    assert.deepEqual(answer.nothing.words, []);
    assert.equal(answer.bad, "bad_audio");
  }
);

test.skipIf(noPython)(
  "a sentence goes before a long recording, and waiting recordings hold nobody up",
  () => {
    assert.deepEqual(answer?.order, ["sentence", "recording"]);
    // Five seconds still being said, five seconds sent whole, and a recording of 25.
    assert.deepEqual(answer.asked, [true, true, false]);
    assert.deepEqual(answer.first_answers, [41, 42, 43]);
  }
);

test.skipIf(noPython)(
  "a container's processor limit caps the threads, and without one every processor counts",
  () => {
    assert.deepEqual(answer?.processors, [true, true, true, true]);
    assert.equal(answer.threads, 1);
  }
);

test.skipIf(noPython)(
  "a recording waits until a dictation pauses, but not for ever",
  () => {
    assert.deepEqual(answer?.talk, [
      "first",
      "second",
      "recording",
      "third",
      "impatient recording",
      "recording among two",
    ]);
    assert.equal(answer.got_its_turn, true);
    assert.deepEqual(answer.turns, ["r", "live", "r", "live", "r"]);
    // Five pieces, which would wait 5 seconds each.
    assert.ok(answer.waited >= 0.3 && answer.waited < 5, String(answer.waited));
  }
);

test.skipIf(noPython)(
  "a long recording waits while another is unpacked, a short one and a sentence do not",
  () => {
    const beside = ["sentence", "short", "taken back cancelled"];
    assert.deepEqual(answer?.unpacked, {
      after: ["long", "second long", ...beside, "too big"],
      beside,
      held: 0,
      inside: [5, 25, 45],
      while_full: ["sentence"],
    });
    // The third short one comes after the long one, which two had passed.
    assert.deepEqual(answer.order_in, [
      "first",
      "short 1",
      "short 2",
      "long",
      "short 3",
    ]);
    assert.deepEqual(answer.mono, [32_767, -100]);
  }
);

test.skipIf(noPython)(
  "a request that is taken back is not read, and a broken one gives its turn back",
  () => {
    assert.deepEqual(answer?.taken_back, {
      answers: [
        [21, true],
        [22, false],
      ],
      free_again: true,
      left_over: 0,
      read: [100],
    });
  }
);
