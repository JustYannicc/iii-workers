"""One made-up passage per language, read by each voice, at one loudness. Nothing private in it."""
import asyncio, glob, hashlib, json, os, subprocess, tarfile, time, urllib.request, wave
import edge_tts, numpy as np, onnx, sherpa_onnx

TEXT = {
    "en": "The build is green, but two of the 14 tests still take longer than 3.5 seconds. "
          "I would merge it today and look at the slow ones on Monday. "
          "Do you want me to open a pull request for that? "
          "By the way, Nora asked whether the garden plan is finished, and I told her: almost.",
    "de": "Der Build ist grün, aber zwei der 14 Tests brauchen noch länger als 3,5 Sekunden. "
          "Ich würde ihn heute mergen und die langsamen am Montag anschauen. "
          "Soll ich dafür einen Pull Request aufmachen? "
          "Übrigens hat Nora gefragt, ob der Gartenplan fertig ist, und ich habe gesagt: fast.",
}
SUPER = "sherpa-onnx-supertonic-3-tts-int8-2026-05-11"
KOKORO = "kokoro-multi-lang-v1_0"
PIPER = {"thorsten-medium", "thorsten-high", "miro-high", "dii-high", "kerstin-low"}
EDGE = {"en": ["en-US-AndrewNeural", "en-US-AvaNeural"], "de": ["de-DE-TanjaNeural", "de-DE-ChristophNeural"]}
os.makedirs("out", exist_ok=True); os.makedirs("raw", exist_ok=True)
rows = []

def fetch(name):
    if not os.path.isdir(name):
        at, _ = urllib.request.urlretrieve(f"https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/{name}.tar.bz2")
        with tarfile.open(at) as t: t.extractall(".", filter="data")
    return name

def one(folder, pattern):
    found = sorted(glob.glob(f"{folder}/{pattern}")); assert len(found) == 1, (pattern, found); return found[0]

def engine(**family):
    model = sherpa_onnx.OfflineTtsModelConfig(num_threads=2, provider="cpu", **family)
    config = sherpa_onnx.OfflineTtsConfig(model=model, max_num_sentences=1); assert config.validate()
    return sherpa_onnx.OfflineTts(config)

def keep(lang, ident, title, raw, took=None):
    out = f"out/{lang}-{ident}.mp3"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", raw, "-af", "loudnorm=I=-18:TP=-2", "-ar", "24000", "-ac", "1", "-b:a", "64k", out], check=True)
    secs = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], capture_output=True, text=True, check=True).stdout)
    rows.append({"lang": lang, "id": ident, "title": title, "file": os.path.basename(out), "secs": round(secs, 2), "render_secs": took and round(took, 2)})
    print(rows[-1], flush=True)

def local(tts, lang, ident, title, sid, extra=None):
    config = sherpa_onnx.GenerationConfig(); config.sid = sid; config.speed = 1.0
    for k, v in (extra or {}).items(): config.extra[k] = v
    t = time.perf_counter(); audio = tts.generate(TEXT[lang], config); took = time.perf_counter() - t
    pcm = (np.clip(np.asarray(audio.samples), -1, 1) * 32767).astype("<i2").tobytes(); raw = f"raw/{lang}-{ident}.wav"
    with wave.open(raw, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(audio.sample_rate); w.writeframes(pcm)
    keep(lang, ident, title, raw, took)

d = fetch(SUPER)
tts = engine(supertonic=sherpa_onnx.OfflineTtsSupertonicModelConfig(
    duration_predictor=one(d, "duration_predictor*.onnx"), text_encoder=one(d, "text_encoder*.onnx"), tts_json=one(d, "tts.json"),
    unicode_indexer=one(d, "unicode_indexer*.bin"), vector_estimator=one(d, "vector_estimator*.onnx"), vocoder=one(d, "vocoder*.onnx"), voice_style=one(d, "voice*.bin")))
names = [f"F{n}" for n in range(1, 6)] + [f"M{n}" for n in range(1, 6)]; assert tts.num_speakers == 10
for lang in TEXT:
    for v in ("F1", "F3", "M1", "M3"): local(tts, lang, f"supertonic-{v}", f"Supertonic 3, {v}", names.index(v), {"lang": lang})

d = fetch(KOKORO); model = one(d, "*.onnx")
meta = {p.key: p.value for p in onnx.load(model, load_external_data=False).metadata_props}; print({k: v[:300] for k, v in meta.items() if "speaker" in k})
who = {name: n for n, name in enumerate(meta["speaker_names"].split(","))}; assert "af_heart" in who, meta["speaker_names"][:200]
tts = engine(kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(model=model, voices=one(d, "voices.bin"), tokens=one(d, "tokens.txt"), data_dir=f"{d}/espeak-ng-data",
    dict_dir=f"{d}/dict" if os.path.isdir(f"{d}/dict") else "", lexicon=f"{d}/lexicon-us-en.txt,{d}/lexicon-zh.txt"))
for v in ("af_heart", "af_bella", "am_michael", "am_fenrir"): local(tts, "en", f"kokoro-{v}", f"Kokoro, {v}", who[v])

for v in sorted(PIPER):
    d = fetch(f"vits-piper-de_DE-{v}")
    tts = engine(vits=sherpa_onnx.OfflineTtsVitsModelConfig(model=one(d, "*.onnx"), tokens=one(d, "tokens.txt"), data_dir=f"{d}/espeak-ng-data"))
    local(tts, "de", f"piper-{v}", f"Piper, {v}", 0)

async def edge():
    for lang, voices in EDGE.items():
        for v in voices:
            for wait in (0, 5, 15):
                await asyncio.sleep(wait)
                try: await edge_tts.Communicate(TEXT[lang], v).save(f"raw/{v}.mp3"); break
                except Exception as e: print("Microsoft failed once:", v, type(e).__name__, str(e)[:160], flush=True)
            else: continue
            keep(lang, "microsoft-" + v.split("-")[2].removesuffix("Neural"), "Microsoft, " + v.split("-")[2].removesuffix("Neural"), f"raw/{v}.mp3")
    # Is "Katja", who is off the list, answered in somebody else's voice?
    short = "Der Zug zum See fährt um zwölf Uhr von Gleis vier ab."
    for v in ("Katja", "Katja", "Tanja", "Tanja", "Christoph", "Quatsch"):
        try:
            sound = b"".join([c["data"] async for c in edge_tts.Communicate(short, f"de-DE-{v}Neural").stream() if c["type"] == "audio"])
            print("WHO", v, len(sound), hashlib.sha256(sound).hexdigest()[:16], flush=True)
            open(f"out/who-{v}.mp3", "wb").write(sound)
        except Exception as e: print("WHO", v, "failed:", type(e).__name__, str(e)[:160], flush=True)
        await asyncio.sleep(2)
asyncio.run(edge())
json.dump({"text": TEXT, "voices": rows}, open("out/voices.json", "w"), ensure_ascii=False, indent=1)
print(len(rows), "clips")
