"""What the page says of a made-up pool's four weeks, against the figures that `release-pass-plan.ts` asks the planner for."""
import json
from pathlib import Path
import re
import subprocess

import inside_panels

WANTED = json.loads(Path(__file__).with_name("figures.json").read_text())


def ask(pool, table, name):
    """What the page is told. The words of a row, or nothing when a question had no answer."""
    line = inside_panels.command(pool.project)
    line[-1] = Path(__file__).with_name("panels14.mjs")
    result = subprocess.run(line, stdin=subprocess.DEVNULL, capture_output=True, timeout=900)
    rows = {row["name"]: row for row in (
        json.loads(row.removeprefix("FIGURES ")) for row in result.stdout.decode("utf-8", "replace").splitlines()
        if row.startswith("FIGURES "))}
    for row in rows.values():
        table.note(f"{name}: {row['name']}", f"{row['seconds']} s, busy {row['busy']} s, {row.get('answer', row.get('error'))}")
    return {**{what: json.dumps(row.get("answer", row.get("error"))) for what, row in rows.items()},
            "accounts": rows.get("forecast", {}).get("accounts")}


def numbers(answers):
    dial, now, more = (answers.get(word, "") for word in ("dial", "forecast", "forecast +20"))
    return {
        "dial": [int(n) for n in re.findall(r"(?:claude|codex) (?:ready|limited) (\d+)", dial)],
        "forecast": [int(n) for n in re.findall(r"claude ready (\d+)", now)],
        "least": [int(n) for n in re.findall(r"codex review null AT LEAST (\d+)", now)],
        "more": [int(n) for n in re.findall(r"claude ready (\d+)", more)],
        "more least": [int(n) for n in re.findall(r"codex review null AT LEAST (\d+)", more)]}


def compare(table, name, seed, answers):
    seen, wanted = numbers(answers), WANTED[seed]
    table.cell(f"{name}: the figures", seen == wanted, {"seen": seen, "wanted": wanted})
