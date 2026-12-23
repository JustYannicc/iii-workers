"""What the supervisor concludes from a running engine, read as it reads one: console_engine.mjs."""
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from managed.docker_task import DockerTask, command
from managed.gateway_container import GatewayContainer
from managed.task_files import MANAGER

CLI, ENGINE, BACKEND = sys.argv[1:]


def docker(verb, _container, _program, *args, **options):
    """The pinned CLI on this machine instead of inside the engine container."""
    assert verb == "exec"
    return command(CLI, *(ENGINE if arg == MANAGER else arg for arg in args), timeout=options.get("timeout", 5))


driver = DockerTask.__new__(DockerTask)
driver.console = True
driver.backend = BACKEND
driver.started = {"engine": "local"}
driver.docker = docker
driver.probe_deadline = None
driver.watch_redaction_confirmed = driver.watch_redaction_reported = False
seen = []
driver.gateway = SimpleNamespace(observe=seen.append)
serving = driver.serving_registered()

gateway = GatewayContainer.__new__(GatewayContainer)
gateway.console, gateway.engine, gateway.worker_id = driver.console, "local", None
gateway.read = lambda _end, *args: docker(*args)
try:
    found = [row["name"] for row in gateway.registrations(0)]
except subprocess.CalledProcessError:
    found = []
print(json.dumps({"gateway": found == ["gateway"] and bool(seen) and [row["name"] for row in seen[-1]] == found,
                  "serving": serving}))
