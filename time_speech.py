"""How fast and how exact is a local speech model, and does its memory grow?
Clips: LibriSpeech (English) and Multilingual LibriSpeech (German), both CC BY 4.0."""
import argparse, io, json, os, platform, re, statistics as st, subprocess, sys, threading, time, unicodedata
import urllib.error, urllib.request
import soundfile as sf

HEX, MAC = os.environ["HEX"], platform.system() == "Darwin"
ROWS = "https://datasets-server.huggingface.co/rows?length=15&offset=0&dataset="
SETS = {"de": ROWS + "facebook%2Fmultilingual_librispeech&config=german&split=test",
        "en": ROWS + "hf-internal-testing%2Flibrispeech_asr_dummy&config=clean&split=validation"}

def get(url):
    for i in range(5):
        try: return urllib.request.urlopen(url, timeout=60).read()
        except Exception as e:
            if i == 4: raise
            time.sleep(3 * (i + 1))

def clips():
    out = []
    for lang, url in SETS.items():
        for r in json.loads(get(url))["rows"]:
            row = r["row"]; data, rate = sf.read(io.BytesIO(get(row["audio"][0]["src"])), dtype="int16")
            assert rate == 16000 and data.ndim == 1
            b = io.BytesIO(); sf.write(b, data, rate, format="WAV", subtype="PCM_16")
            out.append((lang, b.getvalue(), len(data) / rate, row.get("transcript") or row.get("text")))
    return out

def words(s):
    s = unicodedata.normalize("NFC", s).lower().replace("ß", "ss")
    return re.sub(r"[^\w\s]", " ", s.replace("'", "").replace("’", "")).split()

def errors(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, a in enumerate(ref, 1):
        p, d[0] = d[0], i
        for j, b in enumerate(hyp, 1): p, d[j] = d[j], min(d[j] + 1, d[j-1] + 1, p + (a != b))
    return d[-1]

def memory(pid):
    """Mac: what Activity Monitor calls Memory, graphics memory included. Linux: resident."""
    if MAC:
        t = subprocess.run(["footprint", "-p", str(pid)], capture_output=True, text=True).stdout
        m = re.search(r"Footprint:\s*([\d.]+)\s*(KB|MB|GB)", t)
        gpu = [l.strip() for l in t.splitlines() if "IOAccelerator" in l or "IOSurface" in l]
        return (float(m[1]) * {"KB": 1/1024, "MB": 1, "GB": 1024}[m[2]] if m else -1), gpu
    s = open(f"/proc/{pid}/status").read()
    return int(re.search(r"VmRSS:\s*(\d+)", s)[1]) / 1024, []

class Service:
    def __init__(self):
        self.p = subprocess.Popen([HEX, "service", "--embedded"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        r = json.loads(self.p.stdout.readline()); self.url, self.token, self.pid = r["url"], r["token"], r["pid"]
        threading.Thread(target=lambda: [None for _ in self.p.stdout], daemon=True).start()
    def call(self, path, body=None, kind=None, timeout=900):
        h = {"Authorization": "Bearer " + self.token, **({"Content-Type": kind} if kind else {})}
        q = urllib.request.Request(self.url + path, data=body, headers=h, method="GET" if body is None else "POST")
        try: return urllib.request.urlopen(q, timeout=timeout).read().decode()
        except urllib.error.HTTPError as e: sys.exit(f"{path}: {e.code} {e.read().decode()[:400]}")
    def close(self): self.p.stdin.close(); self.p.wait(20)

def main():
    a = argparse.ArgumentParser(); a.add_argument("--loop", type=int, default=0); a.add_argument("models", nargs="+"); a = a.parse_args()
    subprocess.run([HEX, "labs", "on", "parakeet-ultra"])
    all_clips = clips()
    print("clips", len(all_clips), "median seconds", round(st.median(c[2] for c in all_clips), 1), flush=True)
    for n, model in enumerate(a.models):
        s = Service()
        if n == 0: print("models", [m.get("id") for m in json.loads(s.call("/models")).get("models", [])], flush=True)
        t = time.time(); s.call(f"/models/{model}/prepare?language=en", b""); print(f"\n== {model}: ready after {time.time()-t:.0f} s, memory {memory(s.pid)[0]:.0f} MB", flush=True)
        def say(c, lang):
            t = time.perf_counter(); r = json.loads(s.call(f"/transcriptions?model={model}&language={lang}", c[1], "audio/wav")); return time.perf_counter() - t, r["transcript"]
        say(all_clips[0], all_clips[0][0])
        for lang in SETS:
            mine = [c for c in all_clips if c[0] == lang]; took, bad, total = [], 0, 0
            for c in mine:
                sec, text = say(c, lang); took.append((sec, c[2])); r = words(c[3]); bad += errors(r, words(text)); total += len(r)
            print(f"{lang}: words wrong {100*bad/total:.1f} % of {total}; per clip median {1000*st.median(x for x, _ in took):.0f} ms, longest {1000*max(x for x, _ in took):.0f} ms; {sum(y for _, y in took)/sum(x for x, _ in took):.0f} times real time", flush=True)
            print("   heard:", text[:160], "\n   text: ", c[3][:160], flush=True)
        if n == 0 and a.loop:
            print("long run: dictations, memory in MB, median ms since the last line"); end = time.time() + 900; took = []
            for i in range(a.loop + 1):
                if i % 30 == 0:
                    m, gpu = memory(s.pid); print(f"{i:4} {m:7.0f} {1000*st.median(took) if took else 0:6.0f}", *(gpu if i in (0, a.loop) else []), flush=True); took = []
                if time.time() > end: print("stopped at 15 minutes"); break
                c = all_clips[i % len(all_clips)]; took.append(say(c, c[0])[0])
        s.close()

if __name__ == "__main__": main()
