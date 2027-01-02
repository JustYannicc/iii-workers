"""One process per part. Sample while the app's main run loop stays free."""
import os
import re
import selectors
import subprocess
import sys
import time


def surfaces():
    result = subprocess.check_output(["/usr/sbin/ioclasscount"], text=True, timeout=6)
    values = dict(re.findall(r"^\s*(\S+) = (\d+)", result, re.M))
    total, held = (int(values[k]) for k in ("IOSurface", "IOSurfaceClient"))
    return f"all={total} held={held} ownerless={total - held}"


# heap's first column is a count. Match class names, not their controllers,
# generic arguments in unrelated classes, field names or allocation sizes.
classes = {
    "windows": r"NSWindow$",
    "panels": r"NSPanel$|MiniRecorderPanel$|NotchRecorderPanel$|AutoLearnSuggestionPanel$",
    "hosting": r"NSHostingView(?:$|<)|^_TtG.*NSHostingView",
    "layers": r"CALayer$",
    "backing": r"NSViewBackingLayer$",
    "shapes": r"CAShapeLayer$",
    "links": r"CADisplayLink$",
    "proxies": r"DisplayLinkProxy$",
    "bars": r"BarsView$",
    "spinners": r"SpinnerView$",
    "timers": r"NSTimer$|__NSCFTimer$",
    "animations": r"CABasicAnimation$",
    "providers": r"FluidAudioStreamingProvider$",
    "asr": r"AsrManager$",
}


def parse_heap(output):
    counts = dict.fromkeys(classes, 0)
    rows = 0
    for line in output.splitlines():
        fields = line.split()
        if len(fields) < 4 or not fields[0].replace(",", "").isdigit():
            continue
        name = fields[3]
        if name.startswith(("NS", "__NS", "CF", "CA")):
            rows += 1
        for label, pattern in classes.items():
            if re.search(pattern, name):
                counts[label] += int(fields[0].replace(",", ""))
    if rows < 5:
        raise ValueError("unrecognized heap table")
    return counts


def heap(pid, shown):
    result = subprocess.run(["/usr/bin/heap", str(pid)], capture_output=True,
                            text=True, errors="replace", timeout=15)
    if result.returncode:
        raise ValueError(f"heap exit {result.returncode}: {result.stderr[:180]}")
    if shown:
        # Calibration rows for the actual runtime class names on this SDK.
        for line in result.stdout.splitlines():
            if re.search(r"\bCALayer\b|NSHostingView|RecorderPanel|AutoLearnSuggestionPanel|"
                         r"\bNSPanel\b|COUNT\s+BYTES", line, re.I):
                print("heap-row", line.strip()[:170])
    counts = parse_heap(result.stdout)
    if shown and not counts["panels"]:
        raise ValueError("visible panel missing from heap counts")
    return " ".join(f"{k}={v}" for k, v in counts.items())


def probe_lines(process, deadline):
    pending = b""
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            if not selector.select(max(0, deadline - time.monotonic())):
                raise TimeoutError("probe deadline")
            data = os.read(process.stdout.fileno(), 65536)
            if not data:
                return
            *lines, pending = (pending + data).split(b"\n")
            for line in lines:
                if line.startswith(b"PROBE "):
                    yield line.decode("ascii", errors="replace")


def measure(executable, part):
    print(part, "before-launch", surfaces())
    process = subprocess.Popen([executable, "--panel-probe", part],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL)
    expected = ["0", *(str(i) for i in range(10, 101, 10)), "idle"]
    if part in ("mini", "notch", "learn", "notify"):
        expected.insert(1, "shown")
    observed = []
    valid = True
    try:
        deadline = time.monotonic() + (360 if part == "stream" else 300)
        for line in probe_lines(process, deadline):
            if not line.startswith("PROBE sample "):
                print(part, line)
                continue
            _, _, label, details = line.split(" ", 3)
            observed.append(label)
            counters = surfaces()
            try:
                objects = heap(process.pid, label == "shown")
            except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                valid = False
                objects = f"heap-unavailable {error}"
            print(part, label, counters, details, objects)
            process.stdin.write(b"next\n")
            process.stdin.flush()
        status = process.wait(timeout=5)
        if status == 77 and part == "stream" and not observed:
            print(part, "SKIP model unavailable")
            return True
        print(part, "status", status, "samples", len(observed))
        return valid and status == 0 and observed == expected
    except TimeoutError:
        if part == "stream" and not observed:
            print(part, "SKIP model preparation timed out")
            return True
        raise
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        time.sleep(2)
        print(part, "exit+2s", surfaces())
        time.sleep(8)
        print(part, "exit+10s", surfaces())


if __name__ == "__main__":
    failures = []
    for part in sys.argv[2:]:
        try:
            if measure(sys.argv[1], part):
                continue
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print(part, "ERROR", error)
        failures.append(part)
    if failures:
        sys.exit(f"Incomplete measurements: {failures}")
