"""Boot the actual packed OnePassword backend without a token or external network."""
import json
import subprocess
import sys
import time
from pathlib import Path

import observe
from build import run

# Run each revision's own staging code and use its own declared child inputs.
STAGE = """
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path.cwd() / "examples/pool-runtime"))
from managed import engine_release, task_files
work, context, route = map(Path, sys.argv[1:])
engine_release.stage_engine(context, Path.cwd() / "workers", work / "iii", route,
                            engine_release._digest(route), "onepassword", "offline",
                            work / "archives", work / "receipts",
                            # Only a revision with Slack stages it.
                            *([work / "slack"] if hasattr(engine_release, "slack_alarms") else []))
env = task_files.child_modes("onepassword") if hasattr(task_files, "child_modes") else {}
print(json.dumps(env))
"""

# The local keys are disposable inputs for stock Secrets and Events. The
# bootstrap file is deliberately absent. No backend operation is requested.
START = """
import base64, os, secrets, sys
from pathlib import Path
os.umask(0o077)
Path("/private/secrets.key").write_bytes(base64.b64encode(secrets.token_bytes(32)) + b"\\n")
Path("/identity/admin.key").write_text(secrets.token_hex(32))
assert not Path("/private/onepassword/bootstrap").exists()
assert "OP_SERVICE_ACCOUNT_TOKEN" not in os.environ
os.execv(sys.executable, [sys.executable, "-IBS", "/opt/pool/engine_start.py"])
"""


def confirm(container, number, env):
    row, = json.loads(run("docker", "inspect", container))
    assert row["HostConfig"]["NetworkMode"] == "none"
    assert row["Config"]["User"] == "10001:10001"
    actual = dict(item.split("=", 1) for item in row["Config"]["Env"])
    assert "III_EFFECT_FAILURE_WIRE_MODE" not in actual
    required = set()
    roles = ("onepassword", "events", "events-recorder")
    for role in roles:
        key = "POOL_ONEPASSWORD_FAILURE_MODE" if role == "onepassword" else "POOL_EVENTS_FAILURE_MODE"
        feature = role + " offline redacted failure format"
        redacted = observe.declared_feature(number, feature, env, key, "redacted")
        if redacted:
            assert actual[key] == "redacted"
        required.update(observe.targets(role, redacted))
    functions = set()
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            functions = observe.registrations(container, roles, timeout=5)
        except (subprocess.SubprocessError, ValueError, KeyError):
            functions = set()
        if required <= functions:
            print("Offline OnePassword, Events and recorder confirmed on build", number,
                  "with declared formats, no token, network or vault calls")
            return
        assert run("docker", "inspect", "-f", "{{.State.Running}}", container) == "true"
        time.sleep(0.5)
    for role, function in sorted(required - functions):
        print("Missing registration for", role, function)
    raise TimeoutError


def exercise(work: Path, source: Path, number: int, runtime: str):
    print("Packing offline OnePassword build", number)
    run("pnpm", "pack-worker", "onepassword", cwd=source)
    context = work / f"offline-engine-{number}"
    route = work / f"offline-route-{number}"
    route.write_text('#!/bin/sh\nif [ "$1" = "--help" ]; then exit 0; fi\nexec sleep infinity\n')
    route.chmod(0o555)
    env = json.loads(run(sys.executable, "-IBS", "-c", STAGE, work, context, route, cwd=source))
    assert env.keys() <= {"POOL_EVENTS_FAILURE_MODE", "POOL_ONEPASSWORD_FAILURE_MODE"}
    assert all(value == "redacted" for value in env.values())
    assert (context / "project/workers/onepassword/dist/core_bg.wasm").is_file()
    image = f"offline-engine:{number}"
    run("docker", "buildx", "build", "--platform", "linux/arm64", "--network", "none",
        "--build-arg", "RUNTIME=" + runtime, "--load", "--tag", image, context)
    tmpfs = ("/run/pool/home", "/run/pool/state", "/run/pool/vault", "/tmp", "/private",
             "/identity", "/opt/pool/project/.iii", "/opt/pool/project/config", "/opt/pool/project/data")
    args = ["docker", "run", "--detach", "--init", "--pull", "never", "--read-only",
            "--network", "none", "--log-driver", "none", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges:true", "--env", "III_DISABLE_TRACE_PAYLOADS=1"]
    for path in tmpfs:
        args.extend(["--tmpfs", path + ":uid=10001,gid=10001,mode=0700,nosuid,nodev,exec"])
    for key, value in env.items():
        args.extend(["--env", key + "=" + value])
    container = run(*args, "--entrypoint", "/usr/bin/python3", image, "-IBS", "-c", START)
    try:
        confirm(container, number, env)
    finally:
        run("docker", "rm", "-f", container)
