"""Stage the frozen engine image used by one managed pool task."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import stat
import sys

HERE = Path(__file__).resolve().parent
POOL_RUNTIME = HERE.parent
sys.path.insert(0, str(POOL_RUNTIME))
import assemble
from managed import console_port, slack_alarms
from managed.failure_modes import check_bindings
from offline_stock import locked_packages, seed

RELEASES = json.loads((HERE.parents[2] / "scripts/iii-release.json").read_bytes())
ENGINE_URL = "ws://127.0.0.1:39869"
DEFAULT_IDLE_TIMEOUT_MS = 30000
STOCK_NAMES = {"cron", "secrets", "state"}
VAULT_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")


def _regular(path: Path, *, executable: bool = False) -> Path:
    if path.is_symlink() or not path.is_file() or not path.stat().st_size:
        raise ValueError("Expected an explicit regular, nonempty release input")
    if executable and not path.stat().st_mode & stat.S_IXUSR:
        raise ValueError("Expected an executable release input")
    resolved = path.resolve(strict=True)
    if path.is_absolute() and resolved != path:
        raise ValueError("Expected a physical release input path")
    return resolved


def _digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def _mkdir(path: Path, mode: int) -> None:
    path.mkdir(mode=mode, parents=True, exist_ok=True)
    path.chmod(mode)


def _copy_worker(workers: Path, project: Path, name: str, required: tuple[bytes, ...]) -> None:
    build = workers / name / "build"
    if build.is_symlink() or build.resolve(strict=True) != build:
        raise ValueError("Linked worker build directory")
    for directory in (build, build / "dist"):
        if directory.is_symlink() or directory.resolve(strict=True) != directory:
            raise ValueError("Linked worker distribution directory")

    target = project / "workers" / name
    _mkdir(target / "dist", 0o755)
    package = target / "package.json"
    assemble.copy(build / "package.json", package)
    metadata = json.loads(package.read_bytes())
    if (not isinstance(metadata, dict) or metadata.get("name") != name
            or metadata.get("type") != "module" or metadata.get("private") is not True
            or not isinstance(metadata.get("version"), str)
            or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", metadata["version"])):
        raise ValueError("Worker bundle identity does not match its directory")

    manifest = build / "iii.worker.yaml"
    if manifest.is_symlink() or not manifest.is_file():
        raise ValueError("Missing worker manifest")
    manifest_text = manifest.read_text(encoding="utf-8")
    if not re.search(r"(?m)^name:\s*" + re.escape(name) + r"\s*$", manifest_text):
        raise ValueError("Worker manifest identity does not match its directory")
    assemble.copy(manifest, target / "iii.worker.yaml")

    entry = target / "dist/index.js"
    assemble.copy(build / "dist/index.js", entry)
    code = entry.read_bytes()
    if any(item not in code for item in required):
        raise ValueError(f"Missing managed runtime settings in {name}")
    if name == "onepassword":
        assemble.stage_onepassword_module(build, target)
        (target / "dist").chmod(0o755)


def _compose(backend: str, vault: str | None) -> str:
    assemble.validate_backend(backend)
    if backend in ("pools", "events-recorder"):
        raise ValueError("The vault backend must be separate from Pools and the Events recorder")
    if backend == "onepassword":
        if vault is None or not VAULT_LABEL.fullmatch(vault):
            raise ValueError("onepassword requires a public vault label")
    elif vault is not None:
        raise ValueError("Expected a public vault label only for onepassword")

    packages = {name: version for _, name, version in locked_packages(
        (POOL_RUNTIME / "worker-compose.lock").read_bytes()
    )}
    if set(packages) != STOCK_NAMES:
        raise ValueError("Unexpected stock worker package lock")

    backend_block = (
        f'  "{backend}":\n'
        f"    worker: path://./workers/{backend}\n"
        "    scripts:\n"
        "      run: node dist/index.js\n"
    )
    if backend == "onepassword":
        backend_block += (
            "    environment:\n"
            "      III_EFFECT_FAILURE_WIRE_MODE: ${POOL_ONEPASSWORD_FAILURE_MODE}\n"
            "      OP_SERVICE_ACCOUNT_TOKEN_FILE: /private/onepassword/bootstrap\n"
            "    config_override:\n"
            f"      vault: '{vault}'\n"
        )
    backend_block += "    restart: always\n"

    return (
        "startup_timeout: 180s\n"
        "engine:\n"
        f"  url: {ENGINE_URL}\n"
        "  workers:\n"
        "    iii-worker-manager:\n"
        "      host: 127.0.0.1\n"
        "      port: 39869\n"
        '    "iii-worker-manager#pools":\n'
        "      host: 127.0.0.1\n"
        "      port: 39874\n"
        f"      idle_timeout_ms: {DEFAULT_IDLE_TIMEOUT_MS}\n"
        f"{console_port.manager()}"
        "    configuration:\n"
        "      adapter:\n"
        "        name: fs\n"
        "        config:\n"
        "          directory: /opt/pool/project/config\n"
        "containers:\n"
        "  state:\n"
        "    worker: package://state\n"
        f'    version: "{packages["state"]}"\n'
        "    working_dir: /run/pool/state/worker-state\n"
        "    restart: always\n"
        f"{backend_block}"
        "  secrets:\n"
        "    worker: package://secrets\n"
        f'    version: "{packages["secrets"]}"\n'
        "    config_override:\n"
        "      data_dir: /run/pool/vault\n"
        "      key_file: /private/secrets.key\n"
        "      backend:\n"
        "        provider: worker\n"
        f"        worker: {backend}\n"
        "    working_dir: /run/pool/state\n"
        "    restart: always\n"
        "  cron:\n"
        "    worker: package://cron\n"
        f'    version: "{packages["cron"]}"\n'
        "    working_dir: /run/pool/state/worker-state\n"
        "    restart: always\n"
        "  tailscale:\n"
        "    worker: path://./workers/tailscale\n"
        "    scripts:\n"
        "      run: ./tailscale --config /private/tailscale.yaml\n"
        "    environment:\n"
        "      III_TAILSCALE_NODE_GUARD: required\n"
        # The kernel keeps the office route's program from connecting past the office (office_lock.py).
        '      III_TAILSCALE_LOCK_ROUTES: "443"\n'
        "    restart: always\n"
        "  events:\n"
        "    worker: path://./workers/events\n"
        "    scripts:\n"
        "      run: node dist/index.js\n"
        "    environment:\n"
        "      III_EFFECT_FAILURE_WIRE_MODE: ${POOL_EVENTS_FAILURE_MODE}\n"
        "      EVENTS_MODE: admin-only\n"
        "      EVENTS_DATA_DIR: /run/pool/state/events\n"
        "      EVENTS_ADMIN_KEY_FILE: /identity/admin.key\n"
        "    restart: always\n"
    )


def stage_engine(
    context: Path,
    workers: Path,
    iii: Path,
    tailscale: Path,
    tailscale_sha256: str,
    backend: str,
    vault: str | None,
    archives: Path,
    receipts: Path,
    slack: Path,
) -> None:
    """Create a frozen, standalone engine build context at a new path."""
    context = Path(context)
    if (not context.is_absolute() or context.exists() or context.is_symlink()
            or not context.parent.is_dir() or context.parent.resolve(strict=True) != context.parent):
        raise FileExistsError("Output context must be a new absolute path under a physical directory")
    if not re.fullmatch(r"[a-f0-9]{64}", tailscale_sha256):
        raise ValueError("Expected the trusted Tailscale SHA-256")

    workers = Path(workers)
    if (not workers.is_absolute() or workers.is_symlink()
            or workers.resolve(strict=True) != workers or not workers.is_dir()):
        raise ValueError("Expected a physical worker build directory")
    iii = _regular(Path(iii), executable=True)
    tailscale = _regular(Path(tailscale), executable=True)
    if _digest(tailscale) != tailscale_sha256:
        raise ValueError("Unexpected Tailscale worker digest")
    slack = _regular(Path(slack), executable=True)
    if _digest(slack) != slack_alarms.BINARY_SHA256:
        raise ValueError("Unexpected pinned Linux ARM64 slack worker")
    pin = RELEASES["0.28.0"]["platforms"]["linux-arm64"]["binarySha256"]
    if _digest(iii) != pin:
        raise ValueError("Unexpected pinned Linux ARM64 iii binary")

    archives, receipts = Path(archives), Path(receipts)
    for directory in (archives, receipts):
        if (not directory.is_absolute() or directory.is_symlink()
                or directory.resolve(strict=True) != directory or not directory.is_dir()):
            raise ValueError("Expected explicit stock package archive and receipt directories")

    compose = _compose(backend, vault)
    check_bindings(compose, backend)
    context.mkdir(mode=0o700)
    project = context / "project"
    _mkdir(project, 0o755)
    _mkdir(project / "workers", 0o755)

    for name, required in (
        ("events", (b"EVENTS_MODE", b"admin-only", b"EVENTS_DATA_DIR", b"EVENTS_ADMIN_KEY_FILE")),
        (backend, (b"OP_SERVICE_ACCOUNT_TOKEN_FILE",) if backend == "onepassword" else ()),
    ):
        _copy_worker(workers, project, name, required)
    assemble.copy(tailscale, project / "workers/tailscale/tailscale", executable=True)
    assemble.copy(slack, project / "workers/slack/slack", executable=True)
    for name in ("tailscale", "slack"):
        (project / "workers" / name).chmod(0o755)

    lock = POOL_RUNTIME / "worker-compose.lock"
    for name, text in (("worker-compose", compose), (slack_alarms.PROJECT, slack_alarms.project(compose))):
        # Compose reads the lock beside each project. Slack is pinned above, not in the lock.
        assemble.copy(lock, project / (name + ".lock"))
        (project / (name + ".yaml")).write_text(text, encoding="utf-8")
        (project / (name + ".yaml")).chmod(0o444)
    _mkdir(project / "config", 0o700)

    image_home = context / "image-home"
    _mkdir(image_home, 0o700)
    seed(image_home, project, (archives, receipts), "linux", "arm64")
    assemble.copy(iii, context / "iii", executable=True)
    assemble.copy(HERE / "check_runtime.py", context / "check_runtime.py")
    assemble.copy(HERE / "Engine.Dockerfile", context / "Dockerfile")
    assemble.copy(HERE / "engine_start.py", context / "engine_start.py", executable=True)
