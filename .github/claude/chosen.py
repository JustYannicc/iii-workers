"""What this run is, written by prepare.py. The tests run in an environment of their own, so no variable reaches them."""
import json
from pathlib import Path

CHOSEN = json.loads(Path(__file__).with_name("chosen.json").read_text())
JOB = CHOSEN["job"]
# How long a made-up sign-in lasts, in seconds.
LIFETIME = CHOSEN["lifetime"]
# A checkout of the earlier release with its packages, only where one is needed.
EARLIER = CHOSEN["earlier"]
