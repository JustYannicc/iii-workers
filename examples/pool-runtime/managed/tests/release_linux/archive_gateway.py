"""Check the host package in isolation. Never import modules from the working tree."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch


def inspect(root, *, check_imports=False):
    sys.path.insert(0, str(root))
    from managed import docker_task, installed
    from managed.supervision import Attempt

    assert installed.HERE == root / "managed"
    if check_imports:
        from managed import front_dispatch, gateway_front
        assert gateway_front.__file__ == str(installed.HERE / "gateway_front.py")
        assert front_dispatch.__file__ == str(installed.HERE / "front_dispatch.py")
        return

    # Supply identical pins and paths to both real installers. The release
    # number, staging path and generated Compose project otherwise differ.
    pins = {name: f"example.invalid/{name}@sha256:" + "1" * 64 for name in installed.SERVICES}
    limits = {name: {"cpus": 2, "memoryMiB": 2048} for name in installed.SERVICES}
    project = "managed-" + "1" * 24
    calls = []

    def capture(*args, **_):
        calls.append([str(arg) for arg in args])
        return b"1" * 64

    with patch.object(installed, "engine_mounts", return_value=[]), \
            patch.object(docker_task.secrets, "token_hex", return_value="1" * 24), \
            patch.object(docker_task, "command", capture), patch.dict(os.environ, POOLS_IMAGE=pins["pools"]):
        base = installed.base(pins, "onepassword", Path("/engine"), "https://example.org", limits)
        driver = docker_task.DockerTask(Path("/base"), Path("/inputs"), Path("/task"), "example", 90000)
        driver.supervision = Attempt(1, 0)
        assert driver.project == project
        for name in ("engine", "proxy", "pools", "access", "ledger", "watch"):
            driver.start(name)
    assert not any(name.startswith(("managed.front_", "managed.gateway_")) for name in sys.modules)
    assert all(not item.get("ports") for item in base["services"].values())
    assert all("gateway" not in call for call in calls)
    print(json.dumps([base, (installed.HERE / "compose.yaml").read_text(), calls]).replace(str(root), "ROOT"))


def isolated(root, *, imports=False):
    args = [sys.executable, "-IBS", __file__, root]
    result = subprocess.run(args + (["imports"] if imports else []), capture_output=True, timeout=20)
    if result.returncode:
        raise AssertionError("Installed Gateway import failed" if imports else "Default archive launch failed")
    return result.stdout


def compare(work):
    observations = []
    for revision in (1, 2):
        with tempfile.TemporaryDirectory(dir=work) as folder:
            root = Path(folder).resolve()
            subprocess.run(["tar", "-xzf", work / f"release-{revision}.tar.gz", "-C", root], check=True)
            observations.append(isolated(root))
            if revision == 2:
                isolated(root, imports=True)
    assert observations[0] and observations[0] == observations[1]
    print("Default archives matched byte for byte on base plan, service labels, overlay and six launch commands")
    print("Gateway modules loaded only in the separate opt-in import check")


if __name__ == "__main__":
    inspect(Path(sys.argv[1]), check_imports=len(sys.argv) == 3)
