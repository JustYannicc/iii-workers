"""Run the release's console beside the pool: its own project, the restricted port and nothing else."""
import json
import os
import subprocess
import sys
import time
import urllib.request

from managed import console_port

# Not a pool project's name, so the supervisor neither counts nor stops it.
PROJECT = "managed-pool-console"
CONTAINER = PROJECT + "-console-1"
ADDRESS = "http://127.0.0.1:3113"
USER = "10011:10011"


def plan(image, origin):
    environment = {
        "HOME": "/run/console",
        "III_CONSOLE_ONBOARDING_AUTO_OPEN": "false",
        "III_NAMESPACE": console_port.NAMESPACE,
        "III_TELEMETRY_ENABLED": "false",
        "III_URL": f"ws://127.0.0.1:{console_port.HOST_PORT}",
        "RUST_LOG": "warn",
    }
    if origin:
        environment["CONSOLE_ORIGIN"] = origin
    return {"name": PROJECT, "services": {"console": {
        "image": image,
        "platform": "linux/arm64",
        "environment": environment,
        # The port is on the host's loopback. The image's entrypoint holds the process to that port.
        "network_mode": "host",
        "user": USER,
        "read_only": True,
        "init": True,
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"],
        "tmpfs": ["/run/console:uid=10011,gid=10011,mode=0700,size=16m,nosuid,nodev,noexec"],
        "cpus": 1,
        "mem_limit": "256m",
        "memswap_limit": "256m",
        "pids_limit": 128,
        "restart": "unless-stopped",
        "logging": {"driver": "json-file", "options": {"max-size": "1m", "max-file": "2"}},
    }}}


def compose(*args, **options):
    subprocess.run(["docker", "compose", "-p", PROJECT, "-f", "-", *args], check=True, text=True,
                   env={name: os.environ[name] for name in ("PATH", "HOME", "DOCKER_CONFIG") if name in os.environ},
                   **options)


def own_words():
    try:
        return subprocess.run(["docker", "logs", "--tail", "3", CONTAINER], stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, timeout=10, check=False).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "nothing"


def answers():
    try:
        # This host itself, whatever proxy the operator's shell names.
        direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with direct.open(ADDRESS + "/runtime", timeout=2) as reply:
            return json.loads(reply.read(4096)).get("namespace") == console_port.NAMESPACE
    except (OSError, ValueError, AttributeError):
        return False


def run(image, *, origin=None, stop=False, wait=60):
    text = json.dumps(plan(image, origin))
    if stop:
        compose("down", input=text)
        return 0
    # Running it again restarts it, which is also how an empty page is refreshed.
    compose("up", "--detach", "--force-recreate", input=text)
    deadline = time.monotonic() + wait
    while not answers():
        if time.monotonic() >= deadline:
            # It asks the pool for its settings first and gives up on that only after minutes.
            print("The console does not answer yet. Check that the pool runs with --console. "
                  "What it says itself (docker logs " + CONTAINER + "):", file=sys.stderr)
            print(own_words(), file=sys.stderr)
            return 1
        time.sleep(1)
    print("The console answers on this host at " + ADDRESS)
    return 0
