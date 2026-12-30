"""Real writer code against the real checker and the supervisor's real evidence, both on a clock that is set. About 45 s.
python3 -B live.py REPOSITORY"""
import os, subprocess, sys, tempfile, threading, time
from pathlib import Path
tree = Path(sys.argv[1]); sys.path.insert(0, str(tree / "examples/pool-runtime"))
from managed import signals, supervision
source = str(tree / "workers/pools/src/signals.ts")
uid = os.geteuid()
for f in (signals.read_private_snapshot,): f.__kwdefaults__["expected_uid"] = uid
HERE = Path(__file__).parent; out = {}
CASES = {"no step": [], "no step, a process with nothing else to do": [], "1 ms back": [(12.3, -1)], "3 s back": [(12.3, -3000)], "12 s back": [(12.3, -12000)],
         "3 s back twice": [(12.3, -3000), (13.3, -3000)], "5 min forwards": [(12.3, 300000)], "back and forwards": [(12.3, -60000), (12.31, 60000)]}
shift = {}; me = threading.get_ident; real = time.time_ns
class Clock:                       # each thread sees its own host's clock
    def __getattr__(self, name): return getattr(time, name)
    def time_ns(self): return real() + shift[me()] * 1_000_000
supervision.time = Clock()
def case(name, steps):
    lines = []; root = Path(tempfile.mkdtemp(prefix="clock-live-")); os.chmod(root, 0o700)
    off = root / "off"; shift[me()] = 0; off.write_text("0")
    def put(n): shift[me()] = n; t = root / "off.new"; t.write_text(str(n)); os.replace(t, off)
    launched = real() // 1_000_000 - 1000
    child = subprocess.Popen(["node", str(HERE / "writer-live.mjs"), source, str(root / "operator.json"), str(off), "idle" if "nothing else" in name else "busy"])
    try:
        e = supervision.WriterEvidence(supervision.Attempt(1, 0), root, "c", launched)
        while not (root / "operator.json").exists(): time.sleep(.05)
        time.sleep(.5); begin = time.monotonic(); e.admitted(7); todo = list(steps); last = None; seen = 0; told = 0; longest = 0; since = begin
        while (at := time.monotonic() - begin) < 38:
            while todo and at >= todo[0][0]: put(shift[me()] + todo.pop(0)[1])
            r, code = signals.check_writer(root, expected_uid=uid, now_ms=real() // 1_000_000 + shift[me()])
            if r["status"] == "alarm": time.sleep(.02); continue   # between two renames
            assert r["checkedAt"] >= told and r["sequence"] >= seen, "went backwards"
            if r["sequence"] > seen: longest = max(longest, time.monotonic() - since); since = time.monotonic()
            told, seen = r["checkedAt"], r["sequence"]
            if at % 5 < .1: e.observe()
            state = (r["status"], "deadline" if r["freshnessDeadlineAt"] else "no deadline")
            if state != last: lines.append(f"  {at:5.1f} s  {state[0]}, {state[1]}, inventory age {r['inventoryEvidence']['ageMs']} ms"); last = state
            time.sleep(.1)
        lines.append(f"  end    status {r['status']}, sequence {seen}, renewals {r['renewals']}, age of the file {(real()//1_000_000+shift[me()])-told} ms")
        lines.append(f"  longest time between two reports: {longest:.1f} s")
        if "nothing else" not in name: assert time.monotonic() - since < 6, "the last report is too old"
        child.terminate(); child.wait(5)
        lines.append(f"  supervisor: invalid={e.invalid} clock_uncertain={e.clock_uncertain} last fault proven={e.terminal('c') is not None}")
        assert r["status"] == "fresh_snapshot", "no fresh report at the end"
        assert r["renewals"] == [], "the lists did not come back"
        assert r["freshnessDeadlineAt"], "no deadline at the end"
    except Exception as error: lines.append(f"  FAILED {error!r}")
    finally:
        child.kill(); subprocess.run(["rm", "-rf", str(root)])
    out[name] = lines
ts = [threading.Thread(target=case, args=c) for c in CASES.items()]
[t.start() for t in ts]; [t.join() for t in ts]
for name in CASES: print(name); print("\n".join(out[name]))
sys.exit(any("FAILED" in line for lines in out.values() for line in lines))
