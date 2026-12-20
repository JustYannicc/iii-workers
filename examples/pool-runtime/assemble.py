"""Stage an engine build context from trusted, freshly packed worker bundles."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import tempfile

from supervise import validate_report_zone

HERE = Path(__file__).resolve().parent
# @1password/sdk-core 0.5.0, nodejs/core_bg.wasm. Recheck with each SDK update.
ONEPASSWORD_WASM_SHA256 = "97aa9140c5c923b39b41c059d5ab98e214b5fc78a80203d0026708cfbce8d6ab"
WATCH_ALIAS = "/private/watch-alias.key"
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


def stage_onepassword_module(build, target):
    # The SDK reads this file beside index.js. Never scan dist for other assets.
    module = Path("dist/core_bg.wasm")
    try:
        with os.fdopen(os.open(build / module, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= 16 * 1024 * 1024:
                raise ValueError("Invalid onepassword dist/core_bg.wasm file")
            data = source.read(info.st_size + 1)
    except OSError:
        raise ValueError("Cannot read onepassword dist/core_bg.wasm") from None
    if len(data) != info.st_size or hashlib.sha256(data).hexdigest() != ONEPASSWORD_WASM_SHA256:
        raise ValueError("Unexpected onepassword dist/core_bg.wasm digest")
    output = target / module
    output.write_bytes(data)
    output.chmod(0o444)


def catalog_providers(path):
    """Read only the public names to include in the Ledger stanza."""
    def fields(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError("Repeated price source field")
        return dict(pairs)

    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError("Expected a regular price source file")
        raw = source.read(65537)
    if len(raw) > 65536:
        raise ValueError("Price source file is too large")
    entries = json.loads(raw.decode("utf-8"), object_pairs_hook=fields)
    if not isinstance(entries, list) or len(entries) > 64:
        raise ValueError("Expected at most 64 price source mappings")
    providers = set()
    catalogs = set()
    for item in entries:
        if (not isinstance(item, dict) or set(item) != {"provider", "catalog"}
                or any(not isinstance(value, str) or not re.fullmatch(
                    r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", value) for value in item.values())):
            raise ValueError("Invalid price source mapping")
        providers.add(item["provider"])
        catalogs.add(item["catalog"])
    if len(providers) != len(entries) or providers & catalogs:
        raise ValueError("Ambiguous price source mapping")
    return json.dumps(entries, separators=(",", ":"), sort_keys=True)


def backend_configuration(template, backend, vault):
    if vault is None:
        return template
    # Only a non-sensitive label can be part of the staged project.
    if (backend != "onepassword" or not isinstance(vault, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", vault)):
        raise ValueError("Expected a public vault label for onepassword")
    anchor = '  "onepassword":\n    worker: path://./workers/onepassword\n'
    if template.count(anchor) != 1:
        raise ValueError("Expected one onepassword container")
    block = re.split(r"(?m)^  [^ ]", template.partition(anchor)[2], maxsplit=1)[0]
    if block != "    scripts:\n      run: node dist/index.js\n    restart: always\n":
        raise ValueError("Unexpected onepassword container settings")
    return template.replace(anchor, anchor +
                            "    environment:\n"
                            "      OP_SERVICE_ACCOUNT_TOKEN_FILE: /private/onepassword/bootstrap\n"
                            "    config_override:\n"
                            f"      vault: '{vault}'\n")


def compose_text(backend, ledger_catalog):
    template = (HERE / "worker-compose.yaml").read_text().replace("__BACKEND__", backend)
    start = "  ledger:\n"
    line = "      LEDGER_PRICING: offline\n"
    if template.count(start) != 1 or template.count(line) != 1 or "LEDGER_RATE_PROVIDERS" in template:
        raise ValueError("Unexpected Ledger template")
    block = template.split(start, 1)[1]
    if line not in re.split(r"(?m)^  [^ ]", block, maxsplit=1)[0]:
        raise ValueError("Expected offline pricing under Ledger")
    if ledger_catalog is None:
        return template
    mappings = catalog_providers(ledger_catalog)
    # Labels cannot include quotes, interpolation expressions or line breaks.
    return template.replace(line, "      LEDGER_PRICING: online\n"
                            f"      LEDGER_RATE_PROVIDERS: '{mappings}'\n")


def validate_backend(backend):
    if (not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", backend)
            or backend in WORKERS or backend in {"cron", "secrets", "state", "tailscale", "configuration", "engine"}):
        raise ValueError("Expected a distinct secrets backend worker name")


def backend_guard(backend):
    return f'test "${{POOL_SECRETS_BACKEND:-}}" = "{backend}"'


def stage(workers, tailscale, pool, tailscale_sha256, backend, *, ledger_catalog=None, watch_alias=False,
          ledger_zone=None, ledger_interval_days=None, onepassword_vault=None):
    validate_backend(backend)
    if workers.is_symlink():
        raise ValueError("Expected a worker directory")
    workers = workers.resolve(strict=True)
    rendered = compose_text(backend, ledger_catalog)
    if watch_alias:
        anchor = "      POOL_WATCH_CONFIG_FILE: /private/watch.json\n"
        if (rendered.count(anchor) != 1 or "POOL_WATCH_ALIAS_FILE" in rendered
                or anchor not in re.split(r"(?m)^  [^ ]", rendered.partition("  watch:\n")[2], maxsplit=1)[0]):
            raise ValueError("Expected a single Watch configuration")
        rendered = rendered.replace(anchor, anchor + f"      POOL_WATCH_ALIAS_FILE: {WATCH_ALIAS}\n")
    if ledger_zone is not None:
        validate_report_zone(HERE, ledger_zone)
        anchor = "      POOL_WATCH_HEALTH: /run/pool/state/watch.json\n"
        if (rendered.count(anchor) != 1 or "LEDGER_ZONE" in rendered
                or anchor not in re.split(r"(?m)^  [^ ]", rendered.partition("  watch:\n")[2], maxsplit=1)[0]):
            raise ValueError("Expected one Watch health setting")
        rendered = rendered.replace(anchor, anchor + f"      LEDGER_ZONE: '{ledger_zone}'\n")
    if ledger_interval_days is not None:
        if type(ledger_interval_days) is not int or not 30 <= ledger_interval_days <= 366:
            raise ValueError("Expected 30 to 366 interval days")
        anchor = "      LEDGER_MAINTENANCE: enabled\n"
        if (rendered.count(anchor) != 1 or "LEDGER_INTERVAL_DAYS" in rendered
                or anchor not in re.split(r"(?m)^  [^ ]", rendered.partition("  ledger:\n")[2], maxsplit=1)[0]):
            raise ValueError("Expected one Ledger maintenance setting")
        rendered = rendered.replace(anchor, anchor + f"      LEDGER_INTERVAL_DAYS: '{ledger_interval_days}'\n")
    rendered = backend_configuration(rendered, backend, onepassword_vault)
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
        if name == "onepassword":
            stage_onepassword_module(build, target)
        code = entry.read_bytes()
        if name in {"gateway", "watch"}:
            required = (b"POOL_WATCH_ALIAS_FILE", b"watch_alias_scope", b"scope-v2", b"order-v2")
            if watch_alias:
                keys = (*keys, *required)
            elif all(key in code for key in required):
                raise ValueError("This history bundle requires --watch-alias")
        if name in {"gateway", "watch"} and ledger_zone is not None:
            keys = (*keys, b"LEDGER_ZONE")
        if name == "ledger" and ledger_interval_days is not None:
            keys = (*keys, b"LEDGER_INTERVAL_DAYS")
        if name == "ledger" and ledger_catalog is not None:
            keys = (*keys, b"LEDGER_RATE_PROVIDERS", b"https://models.dev/api.json")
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
    compose.write_text(rendered)
    compose.chmod(0o444)
    launcher = pool / "gateway"
    history = f"export POOL_WATCH_ALIAS_FILE={WATCH_ALIAS}\n" if watch_alias else ""
    calendar = ""
    if ledger_zone is not None:
        copy(HERE / "check-zone.mjs", project / "check-zone.mjs")
        marker = project / "report-zone"
        marker.write_text(ledger_zone)
        marker.chmod(0o444)
        calendar = f"export LEDGER_ZONE={ledger_zone}\n"
    launcher.write_text(
        '#!/bin/sh\nset -eu\n'
        'test "${GATEWAY_MODE:-}" = team\n'
        'test "${III_URL:-}" = ws://127.0.0.1:39869\n'
        f"{backend_guard(backend)}\n"
        f'{history}{calendar}'
        'cd "$(dirname "$0")/project/workers/gateway"\n'
        'exec node dist/index.js\n'
    )
    launcher.chmod(0o555)


def assemble(workers, tailscale, iii, output, tailscale_sha256, backend, *, ledger_catalog=None, watch_alias=False,
          ledger_zone=None, ledger_interval_days=None, onepassword_vault=None, offline_stock=None):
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
        stage(workers, tailscale, pool, tailscale_sha256, backend, ledger_catalog=ledger_catalog, watch_alias=watch_alias,
              ledger_zone=ledger_zone, ledger_interval_days=ledger_interval_days,
              onepassword_vault=onepassword_vault)
        copy(HERE / "Base.Dockerfile", context / "Base.Dockerfile")
        home = pool / "home"
        home.mkdir()
        if offline_stock is not None:
            from offline_stock import seed

            seed(home, pool / "project", offline_stock, system, arch)
        env = {"HOME": str(home), "PATH": os.defpath, "III_TELEMETRY_ENABLED": "false"}
        subprocess.run(
            [binary, "--no-update-check", "compose", "build", "--frozen"],
            cwd=pool / "project", env=env, check=True, timeout=180,
        )
        # Never stage any files from the caller's home or an existing project.
        context.rename(output)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ("workers", "tailscale", "iii", "output"):
        parser.add_argument(argument, type=Path)
    parser.add_argument("--tailscale-sha256", required=True, help="Expected worker digest from the trusted build")
    parser.add_argument("--secrets-backend", required=True)
    parser.add_argument("--ledger-catalog", type=Path, metavar="MAPPINGS.json",
                        help="Enable Ledger price refresh. Supply [] for exact catalog names or a mapping list. Omit for offline retention.")
    parser.add_argument("--watch-alias", action="store_true",
                        help=f"Use the externally mounted {WATCH_ALIAS} with compatible Gateway and Watch bundles.")
    parser.add_argument("--ledger-zone", metavar="IANA_ZONE",
                        help="Fix Gateway and Watch reports to the same zone as the mounted Watch policy.")
    parser.add_argument("--ledger-interval-days", type=int,
                        help="Keep Ledger summaries and rates for 30 to 366 days. Omit for 181.")
    parser.add_argument("--onepassword-vault", metavar="LABEL",
                        help="Embed a public vault label and the fixed bootstrap file path for onepassword only.")
    parser.add_argument("--offline-stock", nargs=2, type=Path, metavar=("ARCHIVES", "RECEIPTS"),
                        help="Seed frozen Linux ARM64 packages from explicit archives and original receipts. "
                             "Disable networking on the build host.")
    args = parser.parse_args(argv)
    assemble(args.workers, args.tailscale, args.iii, args.output.absolute(), args.tailscale_sha256, args.secrets_backend,
             ledger_catalog=args.ledger_catalog, watch_alias=args.watch_alias,
             ledger_zone=args.ledger_zone, ledger_interval_days=args.ledger_interval_days,
             onepassword_vault=args.onepassword_vault, offline_stock=args.offline_stock)


if __name__ == "__main__":
    main()
