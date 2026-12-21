"""Check ConsoleHost and SecretsBackend offline against the example task and an optional build."""

import argparse
import os
from pathlib import Path
import re
import subprocess

try:
    import yaml
except ModuleNotFoundError as error:
    if __name__ != "__main__" or error.name != "yaml":
        raise
    raise SystemExit("Install PyYAML to check task parameters (tested with 6.0 and 6.0.3).") from None

from assemble import HERE, backend_guard, validate_backend


def check_parameters(host, backend, pool=None):
    parameters = yaml.safe_load((HERE / "task.yaml").read_bytes())["Parameters"]
    for name, value in (("ConsoleHost", host), ("SecretsBackend", backend)):
        if not re.fullmatch(parameters[name]["AllowedPattern"], value):
            raise ValueError(f"{name} does not match task.yaml")
    validate_backend(backend)

    # Gateway compares the task's literal HTTPS origin with Node's serialization.
    result = subprocess.run(
        ["node", "-e", "process.exitCode = URL.parse(process.argv[1])?.origin === process.argv[1] ? 0 : 1",
         f"https://{host}"],
        env={"PATH": os.environ.get("PATH", os.defpath)}, timeout=10, stdin=subprocess.DEVNULL,
    )
    if result.returncode:
        raise ValueError("ConsoleHost must give a canonical HTTPS origin (omit :443)")

    if pool is not None:
        containers = yaml.safe_load((pool / "project/worker-compose.yaml").read_bytes())["containers"]
        selected = containers["secrets"]["config_override"]["backend"]
        if (selected != {"provider": "worker", "worker": backend}
                or containers.get(backend, {}).get("worker") != f"path://./workers/{backend}"
                or backend_guard(backend) not in (pool / "gateway").read_text().splitlines()):
            raise ValueError("SecretsBackend does not match the assembled project and launcher")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ConsoleHost")
    parser.add_argument("SecretsBackend")
    parser.add_argument("--pool", type=Path, help="Trusted pool directory from assemble.py")
    args = parser.parse_args()
    try:
        check_parameters(args.ConsoleHost, args.SecretsBackend, args.pool)
    except ValueError as error:
        parser.error(str(error))
    except (OSError, subprocess.TimeoutExpired, yaml.YAMLError, KeyError, TypeError, AttributeError):
        parser.error("Cannot check parameters. Check Node, task.yaml and the supplied build path.")
