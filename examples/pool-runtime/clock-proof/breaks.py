"""Take each part of the rule out of the source. The tests must notice every one. About a minute.
python3 -B breaks.py REPOSITORY BASE"""
import re, subprocess, sys
from pathlib import Path
root, base = Path(sys.argv[1]).resolve(), sys.argv[2]
pools = root / "workers/pools"; src = pools / "src"
FILES = {name: (src / name).read_text() for name in ("signals.ts", "signal-publisher.ts", "watchdog.ts")}
def tests():
    run = subprocess.run(["pnpm", "exec", "vitest", "run", "tests/signals-clock.test.ts", "tests/watchdog.test.ts", "--testTimeout", "2000"],
                         cwd=pools, capture_output=True, text=True, timeout=120)
    text = re.sub(r"\x1b\[[0-9;]*m", "", run.stdout + run.stderr)
    count = re.search(r"Tests\s+(?:(\d+) failed)?[ |]*(?:(\d+) passed)?", text)
    return int(count[1] or 0), int(count[2] or 0), re.findall(r"^\s+× (.*?)(?: \d+ms)?$", text, re.M)
def restore():
    for name, text in FILES.items(): (src / name).write_text(text)
BREAKS = [
    ("the readings stay where they are", "signals.ts", "    if (step > 0) {\n      return;", "    if (step) {\n      return;"),
    ("the readings go forwards too", "signals.ts", "    if (step > 0) {\n      return;\n    }\n", ""),
    ("an inventory from before the start is told", "signals.ts", "row.observedAt + step < startedAt", "false"),
    ("a report may be older than its events", "signals.ts", "Math.max(reported, newest) - at", "reported - at"),
    ("a report may be older than the last one", "signals.ts", "Math.max(reported, newest) - at", "newest - at"),
    ("a fault takes the raw time", "signals.ts", "reported = Math.max(stamp(), reported);\n      firstFault = { code, at: reported };", "firstFault = { code, at: stamp() };"),
    ("a pending team verdict outlives the step", "signals.ts", "    observation = increment(observation);\n    sample = undefined;\n    if (step", "    sample = undefined;\n    if (step"),
    ("a told team verdict outlives the step", "signals.ts", "    sample = undefined;\n    if (step", "    if (step"),
    ("no silence at all", "signals.ts", "if (behind(checkedAt) > 0) {", "if (checkedAt < 0) {"),
    ("a reading from before the start is told", "signals.ts", "startedAt - time() > toleranceMs", "time() < 0"),
    ("a deadline outlives the step", "signals.ts", "    freshnessDeadlineAt = null;\n    observation", "    observation"),
    ("no wait at the end", "signal-publisher.ts", "gap > 0 && gap <= 100", "gap < 0"),
    ("the deadline follows the clock of the start", "watchdog.ts", "Date.now() + remainingMs", "performance.timeOrigin + freshUntil"),
]
bad = 0
failed, passed, _ = tests(); print(f"as it is: {failed} failed, {passed} passed", flush=True); bad |= failed > 0 or passed < 23
try:
    for name in FILES: (src / name).write_text(subprocess.check_output(["git", "show", f"{base}:workers/pools/src/{name}"], cwd=root, text=True))
    failed, passed, names = tests(); print(f"the source before: {failed} failed, {passed} passed", flush=True); bad |= failed < 10
    restore()
    for what, name, old, new in BREAKS:
        assert FILES[name].count(old) == 1, what
        (src / name).write_text(FILES[name].replace(old, new)); failed, passed, names = tests(); restore()
        print(f"{'noticed' if failed else 'NOT NOTICED'}: {what}: {failed} failed, {passed} passed", *names, sep="\n    ", flush=True); bad |= not failed
finally: restore()
sys.exit(bool(bad))
