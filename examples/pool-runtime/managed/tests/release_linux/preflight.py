"""Locate a failed preflight inside the installed release without exposing its inputs."""
import json
import os
import sys
import traceback
from pathlib import Path

# Only diagnostic code. A failure here or in the original supervisor stays fatal.
root = Path.cwd()
sys.path.insert(0, str(root))
from managed import installed
from managed.docker_task import DockerTask


def diagnose(host, task, mode):
    manifest = installed.read_json(root / "release.json")
    images = manifest["images"]
    os.environ["POOLS_IMAGE"] = images["pools"]
    base = installed.base(images, manifest["backend"], host / "engine", "https://console.example.org",
                          installed.read_json(host / "limits.json"))
    config = host / "diagnostic.json"
    config.write_text(json.dumps(base))
    driver = DockerTask(config, host / "inputs", task, "proof", 90000,
                        sampling=mode == "--sampling-inputs", snapshot_only=mode == "--snapshot-only")
    driver.preflight()
    print("Separate diagnostic preflight passed")


if __name__ == "__main__":
    try:
        diagnose(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    except Exception as error:
        print("Diagnostic preflight:", type(error).__name__)
        for frame, line in traceback.walk_tb(error.__traceback__):
            path = Path(frame.f_code.co_filename)
            if path.parent in (root, root / "managed"):
                print("Installed check", path.name, frame.f_code.co_name, line)
        sys.exit(1)
