"""Runs the steps of steps.json with the built package, inside the member's own network."""
import json
from pathlib import Path
import sys
import time

import member_session

PAUSE = 11  # Access allows six sign-ins a minute.


def life():
    home = Path.home()
    member_session.unlock()
    for step in json.loads((home / "steps.json").read_bytes()):
        (home / "approve").write_text(step.get("approve", ""))
        for attempt in range(1, 7):
            time.sleep(PAUSE)
            said = member_session.step(step["name"], *step["args"], "--url", member_session.ORIGIN,
                                       expected=step.get("expected", 0), again=step.get("again", False),
                                       mentions=[text.encode() for text in step["mentions"]])
            if said is not None:
                break
            print("MEMBER", step["name"], "not there yet at read", attempt, flush=True)
        else:
            sys.exit(1)
    seen = (home / "browser.log").read_text().split("\n")[:-1]
    print("MEMBER browser saw", " ".join(sorted(set(seen))), flush=True)
    assert not any(line.startswith("failed") for line in seen)
