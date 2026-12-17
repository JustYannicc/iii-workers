"""Stage an engine build context from trusted, freshly packed worker bundles."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
# Catch stale bundles (in particular a personal-only gateway) before staging.
# This checks the expected configuration surface, not the bundle's provenance.
TASK = (b"POOL_NAME", b"POOL_OWNER_FILE")
WORKERS = {
    "gateway": (*TASK, b"GATEWAY_MODE", b"POOL_PROXY_KEY_FILE", b"POOL_DATABASE_URL_FILE",
                b"EVENTS_ADMIN_KEY_FILE", b"POOL_AUDIT_HEALTH", b"POOL_SECRETS_BACKEND", b"POOL_USAGE_HEALTH"),
    "events": (b"EVENTS_MODE", b"admin-only", b"EVENTS_DATA_DIR", b"EVENTS_ADMIN_KEY_FILE"),
    "access": (*TASK, b"ACCESS_CONFIG_FILE"),
    "ledger": (*TASK, b"LEDGER_PRICING", b"LEDGER_MAINTENANCE", b"POOL_DATABASE_URL_FILE"),
    "watch": (*TASK, b"POOL_WATCH_CONFIG_FILE", b"POOL_WATCH_HEALTH", b"POOL_DATABASE_URL_FILE", b"POOL_AVAILABILITY_FILE"),
}


def copy(source, target, *, executable=False):
    if source.is_symlink() or not source.is_file() or not source.stat().st_size:
        raise ValueError(f"Expected a regular, nonempty file for {target.name}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    target.chmod(0o555 if executable else 0o444)


def stage(workers, tailscale, pool, tailscale_sha256, backend):
    if (not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", backend)
            or backend in WORKERS or backend in {"cron", "secrets", "state", "tailscale", "configuration", "engine"}):
        raise ValueError("Expected a distinct secrets backend worker name")
    if workers.is_symlink():
        raise ValueError("Expected a worker directory")
    workers = workers.resolve(strict=True)
    project = pool / "project"
    for name, keys in {**WORKERS, backend: ()}.items():
        build = workers / name / "build"
        directories = [build, build / "dist"]
        if name == "gateway":
            directories.append(build / "ui/dist")
        if any(directory.resolve(strict=True) != directory for directory in directories):
            raise ValueError(f"Linked build directory for {name}")
        target = project / "workers" / name
        package = target / "package.json"
        copy(build / "package.json", package)
        manifest = json.loads(package.read_bytes())
        if manifest.get("name") != name or manifest.get("type") != "module":
            raise ValueError(f"Wrong bundle for {name}")
        entry = target / "dist/index.js"
        copy(build / "dist/index.js", entry)
        code = entry.read_bytes()
        if any(key not in code for key in keys):
            raise ValueError(f"Missing private runtime settings in {name}")
        if name == "gateway":
            for asset in ("page.js", "styles.css"):
                copy(build / "ui/dist" / asset, target / "ui/dist" / asset)
    worker = project / "workers/tailscale/tailscale"
    copy(tailscale, worker, executable=True)
    if hashlib.sha256(worker.read_bytes()).hexdigest() != tailscale_sha256:
        raise ValueError("Unexpected Tailscale worker binary")
    copy(HERE / "wait.py", project / "workers/access/wait.py")
    copy(HERE / "worker-compose.lock", project / "worker-compose.lock")
    compose = project / "worker-compose.yaml"
    compose.write_text((HERE / compose.name).read_text().replace("__BACKEND__", backend))
    compose.chmod(0o444)
    launcher = pool / "gateway"
    launcher.write_text(
        '#!/bin/sh\nset -eu\n'
        'test "${GATEWAY_MODE:-}" = team\n'
        'test "${III_URL:-}" = ws://127.0.0.1:39869\n'
        f'test "${{POOL_SECRETS_BACKEND:-}}" = "{backend}"\n'
        'cd "$(dirname "$0")/project/workers/gateway"\n'
        'exec node dist/index.js\n'
    )
    launcher.chmod(0o555)


def assemble(workers, tailscale, iii, output, tailscale_sha256, backend):
    releases = json.loads((HERE.parents[1] / "scripts/iii-release.json").read_bytes())
    arch = {"aarch64": "arm64", "x86_64": "x64"}.get(platform.machine(), platform.machine())
    system = platform.system().lower()
    digest = releases["0.28.0"]["platforms"][f"{system}-{arch}"]["binarySha256"]
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        context = Path(temporary) / "context"
        pool = context / "pool"
        binary = context / "iii"
        copy(iii, binary, executable=True)
        if hashlib.sha256(binary.read_bytes()).hexdigest() != digest:
            raise ValueError("Unexpected iii binary")
        stage(workers, tailscale, pool, tailscale_sha256, backend)
        copy(HERE / "Base.Dockerfile", context / "Base.Dockerfile")
        home = pool / "home"
        home.mkdir()
        env = {"HOME": str(home), "PATH": os.defpath, "III_TELEMETRY_ENABLED": "false"}
        subprocess.run(
            [binary, "--no-update-check", "compose", "build", "--frozen"],
            cwd=pool / "project", env=env, check=True, timeout=180,
        )
        # Never stage any files from the caller's home or an existing project.
        context.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ("workers", "tailscale", "iii", "output"):
        parser.add_argument(argument, type=Path)
    parser.add_argument("--tailscale-sha256", required=True, help="Expected worker digest from the trusted build")
    parser.add_argument("--secrets-backend", required=True)
    args = parser.parse_args()
    assemble(args.workers, args.tailscale, args.iii, args.output.absolute(), args.tailscale_sha256, args.secrets_backend)
