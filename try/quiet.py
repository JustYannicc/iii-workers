"""A voice at several loudnesses, in a quiet and in a louder room, through the gain of before and of now, written by both models."""
import re, subprocess, sys, wave
import numpy as np, sherpa_onnx
models, clip, before, now = sys.argv[1:]
WORDS = "why five tries and not more".split()
with wave.open(clip) as w:
    voice = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
voice = voice / np.sqrt(np.mean(voice[np.abs(voice) > 0.01] ** 2))
rng = np.random.default_rng(7)
z, p = f"{models}/zipformer-en-20m", f"{models}/parakeet-tdt-0.6b-v2"
import glob
def one(folder, part): return next(f for f in glob.glob(f"{folder}/*") if part in f.rsplit("/", 1)[1])
live = sherpa_onnx.OnlineRecognizer.from_transducer(tokens=one(z, "tokens"), encoder=one(z, "encoder"), decoder=one(z, "decoder"), joiner=one(z, "joiner"), num_threads=4)
last = sherpa_onnx.OfflineRecognizer.from_transducer(tokens=one(p, "tokens"), encoder=one(p, "encoder"), decoder=one(p, "decoder"), joiner=one(p, "joiner"), num_threads=4, model_type="nemo_transducer")
def said(text):
    heard = re.findall(r"[a-z0-9]+", text.lower().replace("5", "five"))
    return sum(word in heard for word in WORDS)
def written(sound):
    s = live.create_stream(); s.accept_waveform(16000, sound); s.accept_waveform(16000, np.zeros(16000, np.float32)); s.input_finished()
    while live.is_ready(s): live.decode_stream(s)
    o = last.create_stream(); o.accept_waveform(16000, sound); last.decode_stream(o)
    return said(live.get_result(s)), said(o.result.text)
def db(level): return 10 ** (level / 20)
worse, total = 0, {}
print("room  voice | none (live, last) | before | now | noise in the last pause: before, now (0.03 keeps a sentence open)")
for room in (-66, -52):
    for level in (-20, -30, -38, -44, -48):
        if level - room < 8: continue
        pause = np.zeros(16000, np.float32)
        sound = np.concatenate([pause, voice * db(level), pause, voice * db(level), pause, pause]).astype(np.float32)
        sound = np.clip(sound + rng.normal(0, db(room), len(sound)).astype(np.float32), -1, 1)
        sound.tofile("in.f32")
        row, tail = [written(sound)], []
        for name, bundle in (("before", before), ("now", now)):
            subprocess.run(["node", sys.path[0] + "/gain.mjs", bundle, "in.f32", "out.f32"], check=True)
            out = np.fromfile("out.f32", np.float32)
            row.append(written(out)); tail.append(float(np.sqrt(np.mean(out[-8000:] ** 2))))
            total[name] = total.get(name, 0) + sum(row[-1])
        print(f"{room:4} {level:5} | {row[0]} | {row[1]} | {row[2]} | {tail[0]:.4f} {tail[1]:.4f}")
        # Noise that a sentence survived before must not keep it open now.
        worse += tail[1] >= 0.03 > tail[0]
print("words heard in all:", total)
assert total["now"] >= total["before"], "the new gain hears less"
assert not worse, "the new gain keeps a sentence open"
