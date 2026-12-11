"""Starts the bridge: `python -I run.py`. -I keeps the user's site packages and environment out,
so the folder this file is in is put on the path by hand."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bridge.main import main  # noqa: E402

main()
