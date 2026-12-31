"""Print what every pool said and what the host wrote down about it, in green jobs too. Made-up data only."""
import json
from pathlib import Path
import re
import subprocess
import sys
import time

OPERATOR = Path("/var/lib/managed-pool/operator")
READY = re.compile(r"^Managed pool ready at generation ([0-9]+)", re.M)
CONTROL = Path("/var/lib/managed-pool/control.json")
# The launcher is built to print no secret. This is the second lock, since the log is public.
SECRETS = (
    (re.compile(r"[a-z]+://[^\s@/]+@"), "<address>@"),
    (re.compile(r"(?<![0-9A-Za-z_-])(?!managed-)(?=[A-Za-z_-]*[0-9])([0-9A-Za-z_-]{8})[0-9A-Za-z_-]{24,}"), r"\1..."),
)


def plain(line):
    for pattern, instead in SECRETS:
        line = pattern.sub(instead, line)
    return line.rstrip()[:400]


def clock(value):
    """Milliseconds since 1970 as a time of day in UTC, so that two records can be laid side by side."""
    if type(value) is not int or not 1_500_000_000_000 < value < 4_000_000_000_000:
        return value
    return time.strftime("%H:%M:%S", time.gmtime(value // 1000)) + f".{value % 1000:03}"


def record(value):
    """The fields that say what happened. An entry leaves out what the first line says already."""
    if not isinstance(value, dict):
        return ["unreadable"]
    head = {key: clock(field) for key, field in value.items() if isinstance(field, (int, str, bool, type(None)))}
    rows, last, again = [json.dumps({**head, "firstFault": value["firstFault"]} if "firstFault" in value else head)], None, 0
    for entry in value.get("history") or []:
        if not isinstance(entry, dict):
            continue
        said = {key: field for key, field in entry.items() if key not in ("at", "event", "eventSequence", "elapsedMs")
                and field is not None and value.get(key) != field}
        if said == last:
            again += 1
            continue
        if again:
            rows.append(f"             the same {again} more times")
        rows.append(f"{clock(entry.get('at'))} {json.dumps(said)}")
        last, again = said, 0
    if again:
        rows.append(f"             the same {again} more times")
    return rows


def read(path):
    try:
        return json.loads(path.read_bytes())
    except (OSError, ValueError):
        return None


def section(title, rows):
    print("KEPT ==", title)
    for row in rows:
        print("KEPT  ", plain(row))


def host(release):
    try:
        result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state", str(OPERATOR)],
                                cwd=release, capture_output=True, timeout=10, check=False)
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def missed(name, root, writer):
    """Each pool's scheduled inventories that gave nothing, with the writer's reason. The one at its start always does."""
    rows = {row["code"].removeprefix("scheduled_inventory_"): row for row in writer.get("rows") or []
            if str(row.get("code")).startswith("scheduled_inventory_")}
    good, why = rows.pop("available", {}), read(root / "pools-health/operator.json.missed") or {}
    for word, row in rows.items():
        if row["observedAt"] > writer["startedAt"] + 60_000:
            print("INVENTORY MISSED in", name, "|", word, "times", row.get("count"), "| last at", clock(row["observedAt"]),
                  "| last good at", clock(good.get("observedAt")), "| reason", why.get("reason"), flush=True)


def pool(release, task, log, returncode, by_itself):
    """Never a reason for a job to fail."""
    try:
        print("KEPT POOL", task.name, "result", returncode, "ENDED BY ITSELF" if by_itself else "ended by the test")
        lines = log.read_text(errors="replace").splitlines()
        section("terminal", lines[-200:])
        # A pool that closes for a moment and opens again says ready once more. Some tests want that, others don't.
        for generation in dict.fromkeys(READY.findall("\n".join(lines))):
            times = READY.findall("\n".join(lines)).count(generation)
            if times > 1:
                print("KEPT NOTE", task.name, "generation", generation, "opened", times, "times")
        section("control", [json.dumps(read(CONTROL))])
        section("host record", record(host(release)))
        front = read(OPERATOR / "front.json")
        if front is not None:
            section("gateway record", record(front))
        for root in sorted(task.parent.glob(task.name + "*")):
            writer = read(root / "pools-health/operator.json")
            if writer is not None:
                section("writer's last report " + root.name, record(writer))
                missed(root.name, root, writer)
        print("KEPT END", task.name, flush=True)
    except Exception as error:
        print("KEPT nothing more,", type(error).__name__, flush=True)
