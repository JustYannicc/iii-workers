"""Run one independent check on a disposable Mac with BlackHole as the microphone."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

import events

HEX = "/Applications/Hex.app/Contents/MacOS/hex"
SUPPORT = Path.home() / "Library/Application Support/hex"
LIVE = SUPPORT / "logs/live.ndjson"
MODEL = "parakeet_unified_en"
SENTENCES = [
    "The purple basket is empty.",
    "A yellow kite flew over the hill.",
    "The little boat has a red sail.",
    "My garden is full of flowers.",
    "Please put the book on the table.",
    "The dog is sleeping by the fire.",
    "We walked across the old bridge.",
    "The green train arrived early.",
    "The sun is shining on the lake.",
    "I left my hat in the kitchen.",
    "The baby likes the blue blanket.",
    "Fresh bread smells wonderful.",
    "The farmer planted some carrots.",
    "The rain stopped before dinner.",
    "The tall tree has many branches.",
    "A small bird landed on the roof.",
    "Please close the wooden door.",
    "The cat sat near the window.",
    "The water in the river is cold.",
    "The brown rabbit likes apples.",
]
MARKERS = {"purple", "basket", "yellow", "kite", "rabbit", "apples"}


def require(condition, reason):
    if not condition:
        raise AssertionError(reason)


def wait(probe, reason, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        answer = probe()
        if answer:
            return answer
        time.sleep(0.25)
    raise TimeoutError(reason)


def run(*args, timeout=60):
    done = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if done.returncode:
        print("Said:", (done.stdout + done.stderr).strip()[-500:], flush=True)
    done.check_returncode()
    return done.stdout


def hex_cmd(*args, timeout=60):
    return run(HEX, *args, timeout=timeout)


def status():
    return json.loads(hex_cmd("status", "--json"))


def idle():
    return status()["capture"]["state"] == "idle"


def start():
    SUPPORT.mkdir(parents=True, exist_ok=True)
    (SUPPORT / "onboarding-complete").touch()
    run("open", "/Applications/Hex.app", "--args", "app", "--hidden")

    def answering():
        try:
            return status()
        except subprocess.CalledProcessError:
            return None

    app = wait(answering, "Hex did not start", 90)
    require(app["update"] == "unavailable", "built-in updater is active")
    require(app["app_version"] == os.environ["VERSION"], "wrong running version")
    hex_cmd("model", "install", MODEL, "--language", "en", timeout=540)
    for key, value in (("indicator_position", "hidden"), ("sound_effects", "off")):
        hex_cmd("settings", "set", key, value)

    def ready():
        state = status()
        model = state["model"]
        return (state["permissions"]["ready"] and state["capture"]["state"] == "idle"
                and model["installed"] and model["id"] == MODEL and not model["preparing"]
                and not model["error"] and not model.get("fallback"))

    wait(ready, "model or permissions unavailable", 240)


def state():
    path = BOX / "state.json"
    return json.loads(path.read_text()) if path.exists() else {}


def order(command):
    path = BOX / "order"
    staged = BOX / "pending"
    staged.write_text(command)
    staged.replace(path)
    wait(lambda: not path.exists(), "target did not acknowledge " + command, 10)


def open_window():
    (BOX / "state.json").unlink(missing_ok=True)
    run("open", "-n", "Target.app", "--args", str(BOX))
    wait(lambda: state().get("key"), "target did not get focus")


def clear():
    order("clear")
    wait(lambda: state()["key"] and not state()["text"], "target did not clear")


def speech(index):
    Path("phrase.aiff").unlink(missing_ok=True)
    run("say", "-v", "Samantha", "-r", "145", "-o", "phrase.aiff", SENTENCES[index])
    Path("phrase.wav").unlink(missing_ok=True)
    run("afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", "phrase.aiff", "phrase.wav")
    return "phrase.wav"


def words(text):
    return re.findall(r"[a-z0-9]+", text.lower())


def check_words(text, index):
    index %= len(SENTENCES)
    require(words(text) == words(SENTENCES[index]), f"sentence {index + 1} differs: {text!r}")


def history():
    doc = json.loads(hex_cmd("history", "--json"))
    require(doc["version"] == 1 and doc["retention"] == "week" and doc["truncated"] is False,
            "unexpected history response")
    rows = doc["entries"]
    require(isinstance(rows, list), "history entries must be an array")
    for row in rows:
        require(type(row["id"]) is int and type(row["timestamp_ms"]) is int
                and row["kind"] == "dictation" and isinstance(row["final_text"], str),
                "invalid history row")
    return rows


def begin():
    # After a recording of pure silence Hex opens the microphone anew. It says "try again" meanwhile,
    # although its status is idle already. Any other refusal is a real one.
    wait(idle, "Hex is not ready for the next dictation")
    asked = time.monotonic()
    while True:
        done = subprocess.run([HEX, "dictation", "start"], capture_output=True, text=True, timeout=60)
        said = (done.stdout + done.stderr).strip()
        waited = time.monotonic() - asked
        if done.returncode == 0:
            if waited > 2:
                print(f"Ready after {waited:.1f} s", flush=True)
            return
        require("try again" in said and waited < 30, f"Hex refused to start after {waited:.1f} s: {said[-300:]}")
        time.sleep(0.25)


def dictate(index, lose_target=False):
    clear()
    clip = speech(index)
    begin()
    time.sleep(0.4)
    run("afplay", clip)
    if lose_target:
        order("quit")
        time.sleep(1)
    hex_cmd("dictation", "stop")
    wait(idle, "dictation did not finish", 60)


def received(index):
    text = wait(lambda: state().get("text"), "no text in window")
    check_words(text, index)
    return text


def delivered(index):
    before = history()
    dictate(index)
    text = received(index)

    def updated():
        rows = history()
        return rows if len(rows) > len(before) else None

    rows = wait(updated, "no history entry")
    require(len(rows) == len(before) + 1 and rows[1:] == before, "lost or duplicated history")
    require(rows[0]["final_text"].strip() == text.strip(), "window differs from history")
    print(f"Delivered {index + 1}", flush=True)


def window():
    for index in range(len(SENTENCES)):
        delivered(index)
    require(len(history()) == len(SENTENCES), "unexpected final history count")


def failure():
    delivered(0)
    before = history()
    hex_cmd("labs", "on", "return-to-app")
    dictate(-1, lose_target=True)
    wait(lambda: phases()[-1:] == ["failed"], "no paste failure")
    require(history() == before, "failed paste changed history")
    open_window()
    hex_cmd("paste-last")
    received(-1)
    require(history() == before, "Paste Last changed retained history")


def phases():
    if not LIVE.exists():
        return []
    data = LIVE.read_bytes()
    return events.parse(data[:data.rfind(b"\n") + 1], MARKERS)


def event_log():
    events.check_declarations(os.environ["VERSION"])
    delivered(0)
    wait(lambda: phases()[-1:] == ["pasted"], "no pasted event")
    hex_cmd("labs", "on", "copy-only")
    subprocess.run(["pbcopy"], input=b"empty", check=True, timeout=5)
    dictate(1)
    check_words(run("pbpaste"), 1)
    require(state()["text"] == "", "copy-only wrote to the window")
    wait(lambda: len(phases()) >= 6, "no copy outcome")
    copied = phases()[5]
    require(copied in {"copied", "pasted"}, "bad copy-only phase")
    print("Observed Mac copy-only phase", copied)
    hex_cmd("labs", "off", "copy-only")
    begin()
    time.sleep(1)
    stop = subprocess.run([HEX, "dictation", "stop"], capture_output=True, timeout=30)
    require(stop.returncode in (0, 1), "unexpected silent stop status")
    wait(lambda: phases()[-1:] == ["discarded"], "silence was not discarded")
    begin()
    time.sleep(1)
    hex_cmd("dictation", "cancel")
    wait(lambda: phases()[-1:] == ["cancelled"], "no cancellation")
    hex_cmd("labs", "on", "return-to-app")
    dictate(-1, lose_target=True)
    wait(lambda: phases()[-1:] == ["failed"], "no failure event")
    expected = ["started", "transcribing", "pasted", "started", "transcribing", copied,
                "started", "discarded", "started", "cancelled", "started", "transcribing", "failed"]
    require(events.parse(LIVE.read_bytes(), MARKERS) == expected, "unexpected event order")
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print(f"copy_phase={copied}", file=out)


def cli():
    delivered(0)
    before = history()
    check_words(hex_cmd("transcribe", speech(1), timeout=120), 1)
    require(history() == before, "file transcription changed history")
    received(0)


if __name__ == "__main__":
    BOX = Path(os.environ["RUNNER_TEMP"]) / "target"
    start()
    try:
        open_window()
        {"window": window, "failure": failure, "events": event_log, "cli": cli}[sys.argv[1]]()
    finally:
        if status()["update"] == "unavailable":
            hex_cmd("quit", "--force")
