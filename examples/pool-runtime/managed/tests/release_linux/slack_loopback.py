"""Run the installed launcher with a Slack worker that may talk to the loopback stand-in."""
from pathlib import Path
import runpy
import sys

if __name__ == "__main__":
    installed = Path.cwd() / "managed" / "installed.py"
    sys.path.insert(0, str(installed.parent.parent))
    from managed import slack_alarms
    # Stock Slack accepts a loopback address only if its own process environment allows it.
    slack_alarms.ENGINE_ENV.update(SLACK_ALLOW_LOOPBACK_API="1", POOL_SLACK_API="http://127.0.0.1:19090/api")
    runpy.run_path(str(installed), run_name="__main__")
