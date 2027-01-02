"""The macOS log is metadata. Never accept the spoken text in place of metadata."""
import json
import re
from urllib.request import urlopen

from pick import REPO, version

PHASES = {"started", "transcribing", "pasted", "copied", "discarded", "cancelled", "failed"}


def check_declarations(tag):
    # 3.9.1 declares Copied but its Mac adapter emits Pasted even for copy-only.
    url = f"https://raw.githubusercontent.com/{REPO}/v{version(tag)}/src/desktop/events.rs"
    with urlopen(url, timeout=45) as response:
        source = response.read().decode()
    enum = re.search(r"pub enum DictationPhase\s*\{(.*?)\n\}", source, re.S)
    if not enum or not re.search(r"(?m)^\s*Failed\(String\),", enum[1]):
        raise ValueError("missing dictation phase enum or failed payload")
    declared = set(re.findall(r"(?m)^\s*([A-Z]\w*)\s*[,\(]", enum[1]))
    missing = PHASES - {name.lower() for name in declared}
    if missing:
        raise ValueError(f"missing declared phases: {sorted(missing)}")


def parse(data, markers):
    phases = []
    for line in data.splitlines():
        obj = json.loads(line)
        if not isinstance(obj.get("kind"), str) or type(obj.get("timestamp_ms")) is not int:
            raise ValueError("invalid live event header")
        if obj.get("text", "") != "" or obj.get("heard", "") != "":
            raise ValueError("words in event log")
        if markers.intersection(re.findall(r"[a-z]+", json.dumps(obj).lower())):
            raise ValueError("speech marker in event log")
        if obj["kind"] != "dictation":
            continue
        if obj["text"] != "" or set(obj) - {"kind", "timestamp_ms", "phase", "text", "processing", "reason"}:
            raise ValueError("unexpected dictation fields")
        phase = obj["phase"]
        if isinstance(phase, dict):
            if set(phase) != {"failed"} or not isinstance(phase["failed"], str) or not phase["failed"]:
                raise ValueError("invalid failed event")
            phase = "failed"
        elif phase not in PHASES - {"failed"}:
            raise ValueError("unexpected dictation phase")
        phases.append(phase)
    return phases
