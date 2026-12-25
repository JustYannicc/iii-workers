"""Run a verified managed release on a dedicated Linux ARM64 host."""
import argparse
from functools import partial
import hashlib
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import tarfile
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed import console_host, console_port, launch, provisioning_port, slack_alarms
from managed.trace_policy import InstalledPolicy, POLICY
from managed.task_files import RESERVATION, RESERVED_PORTS, UID, bind, require
from supervise import unique_fields

SERVICES = (*UID, "gateway")
REPOSITORY = r"[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:/[a-z0-9][a-z0-9._-]*)+"
PIN = REPOSITORY + r"@sha256:[a-f0-9]{64}"


def read_json(path):
    return json.loads(path.read_bytes(), object_pairs_hook=unique_fields)


def engine_mounts(root, backend):
    require(root.is_absolute() and root.resolve(strict=True) == root
            and re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(root))
            and root.is_dir() and root.stat().st_uid == os.geteuid()
            and stat.S_IMODE(root.stat().st_mode) == 0o700)
    mounts = []
    for name, target in (("state", "/run/pool/state"), ("vault", "/run/pool/vault"),
                         ("config", "/opt/pool/project/config"), ("data", "/opt/pool/project/data")):
        source = root / name
        meta = source.lstat()
        require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == UID["engine"]
                and stat.S_IMODE(meta.st_mode) == 0o700)
        mounts.append(bind(source, target, False))
    vault = (root / "vault/vault.json").lstat()
    require(stat.S_ISREG(vault.st_mode) and vault.st_nlink == 1 and vault.st_size
            and vault.st_uid == UID["engine"] and stat.S_IMODE(vault.st_mode) == 0o600)
    files = {"secrets.key": "secrets.key", "tailscale.yaml": "tailscale.yaml"}
    if backend == "onepassword":
        files["bootstrap"] = "onepassword/bootstrap"
    for name, target in files.items():
        source = root / name
        meta = source.lstat()
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_size
                and meta.st_uid == UID["engine"] and stat.S_IMODE(meta.st_mode) in (0o400, 0o600))
        mounts.append(bind(source, "/private/" + target))
    return mounts


class InvalidStart(ValueError):
    pass


def profile_enabled(profile, manifest):
    selected = profile == "supervised-front"
    if selected:
        require(manifest.get("managedGateway") is True)
    return selected


@contextmanager
def checking(code):
    try:
        yield
    except (OSError, KeyError, ValueError, TypeError, subprocess.SubprocessError, RecursionError):
        raise InvalidStart(code) from None


def check_origin(origin):
    with checking("origin_invalid"):
        url = urlsplit(origin)
        require(url.scheme == "https" and url.hostname and re.fullmatch(r"[a-z0-9][a-z0-9.-]*", url.hostname))
        port = "" if url.port in (None, 443) else f":{url.port}"
        require(origin == f"{url.scheme}://{url.hostname}{port}" and url.port != 0)


def base(images, backend, root, origin, limits, *, supervised_front=False, console=False, provisioning=False,
         slack=False):
    require(all(type(option) is bool for option in (supervised_front, console, provisioning, slack))
            and (supervised_front or not console))
    check_origin(origin)
    with checking("limits_invalid"):
        require(set(limits) == set(SERVICES))
        services = {}
        for name in SERVICES:
            size = limits[name]
            require(set(size) == {"cpus", "memoryMiB"}
                    and type(size["cpus"]) in (int, float) and 0.01 <= size["cpus"] <= 1024
                    and type(size["memoryMiB"]) is int and size["memoryMiB"] > 0)
            service = {"init": True, "cpus": size["cpus"], "mem_limit": str(size["memoryMiB"]) + "m",
                       "logging": {"driver": "none"}}
            services[name] = service
            if name == "pools":
                # compose.yaml supplies the digest, identity and capabilities.
                service["environment"] = {"POOL_SECRETS_BACKEND": backend, "POOL_CONSOLE_ORIGIN": origin}
                continue
            service.update(image=images[name], read_only=True, cap_drop=["ALL"],
                           security_opt=["no-new-privileges:true"])
            if name not in ("proxy", "gateway"):
                service["user"] = "10001:10001"
    services["engine"].update(
        # Docker applies this before the first outbound connection in the namespace.
        sysctls={RESERVATION: RESERVED_PORTS},
        volumes=engine_mounts(root, backend),
        # Compose locks its cache and materializes the pinned executables in the project.
        tmpfs=[path + ":uid=10001,gid=10001,mode=0700,nosuid,nodev,exec"
               for path in ("/run/pool/home", "/opt/pool/project/.iii", "/tmp")],
    )
    if slack:
        services["engine"]["volumes"].append(slack_alarms.mount(root))
        services["engine"]["environment"] = dict(slack_alarms.ENGINE_ENV)
    if supervised_front:
        # Gateway shares the engine namespace, so publish its listener on the
        # namespace owner rather than on the Gateway service.
        services["engine"]["ports"] = [{
            "host_ip": "127.0.0.1", "published": 18317, "target": 8317, "protocol": "tcp",
        }]
        services["gateway"]["environment"] = {
            "III_DISABLE_TRACE_PAYLOADS": "1",
            "III_EFFECT_FAILURE_WIRE_MODE": "redacted",
        }
    if console:
        services["engine"]["ports"].append(dict(console_port.PUBLISHED))
        services["engine"].setdefault("environment", {}).update(console_port.ENGINE_ENV)
        services["gateway"]["environment"].update(console_port.GATEWAY_ENV)
    if provisioning:
        services["engine"].setdefault("ports", []).append(dict(provisioning_port.PUBLISHED))
        services["access"]["environment"] = dict(provisioning_port.ACCESS_ENV)
    return {"services": services}


def loopback_enforced():
    """Whether this Docker keeps other hosts away from ports published on loopback.

    Before 28.0.0 hosts on the same network segment could reach them. 28.2.0 to 28.3.2 open them after a
    firewalld reload (CVE-2025-54388).
    """
    # The same Docker as the launcher asks later, which gets no other variables either.
    version = subprocess.check_output(["docker", "version", "--format", "{{.Server.Version}}"],
                                      env={name: os.environ[name] for name in ("PATH", "HOME")},
                                      timeout=10, stderr=subprocess.DEVNULL).decode("ascii")
    match = re.match(r"([0-9]+)\.([0-9]+)\.([0-9]+)", version)
    if match is None:
        return False
    number = tuple(map(int, match.groups()))
    return number >= (28, 0, 0) and not (28, 2, 0) <= number < (28, 3, 3)


def draft_inventory(args, image):
    # Run the bundled reader with the live worker's files and private socket.
    # No data from the declaration or the container belongs in supervisor output.
    require(re.fullmatch(r"managed-[0-9a-f]{24}", args.project))
    if not args.check:
        directory = args.output.parent
        require(args.output.is_absolute() and directory.resolve(strict=True) == directory
                and directory.stat().st_uid == os.geteuid() and stat.S_IMODE(directory.stat().st_mode) == 0o700
                and args.output.name != "expected-inventory.json")
    container = subprocess.check_output([
        "docker", "ps", "--no-trunc", "-q", "--filter", "label=com.docker.compose.project=" + args.project,
        "--filter", "label=com.docker.compose.service=pools",
    ], timeout=10, stderr=subprocess.DEVNULL).decode("ascii").strip()
    require(re.fullmatch("[0-9a-f]{64}", container))
    actual = subprocess.check_output(["docker", "inspect", "--format", "{{.Config.Image}}", container],
                                     timeout=10, stderr=subprocess.DEVNULL)
    require(actual.strip() == image.encode())
    reader = HERE.parent / "commands/draft-inventory.mjs"
    try:
        result = subprocess.run([
            "docker", "exec", "-i", "--workdir", "/opt/pool/worker/dist", container,
            "node", "--input-type=module", "-", str(args.valid_from), str(args.valid_until),
        ], input=reader.read_bytes(), capture_output=True, timeout=35, check=True)
    except subprocess.CalledProcessError as error:
        missing = re.fullmatch(rb"subscription_windows_missing count=([1-9][0-9]{0,7})\n?", error.stderr or b"")
        if missing:
            sys.exit("subscription_windows_missing count=" + missing[1].decode("ascii"))
        raise
    require(0 < len(result.stdout) <= 1048576)
    value = json.loads(result.stdout, object_pairs_hook=unique_fields)
    require(isinstance(value, dict) and value.get("schema") == "pool-expected-inventory-v1")
    if args.check:
        print("Draft checks passed. No file written.")
        return 0
    with args.output.open("xb") as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(result.stdout)
    print("Private draft written. Review every slot and plan before installing it.")
    return 0


def legacy_archive(path, checksum):
    """Use only the manifest inside the independently verified predecessor archive."""
    require(re.fullmatch("[0-9a-f]{64}", checksum))
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        require(stat.S_ISREG(os.fstat(source.fileno()).st_mode))
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
        require(digest.hexdigest() == checksum)
        source.seek(0)
        with tarfile.open(fileobj=source, mode="r:gz") as archive:
            manifest, = [item for item in archive if item.name == "release.json"]
            require(manifest.isfile() and 0 < manifest.size <= 65536)
            previous = json.loads(archive.extractfile(manifest).read(), object_pairs_hook=unique_fields)
    images = previous["images"]
    require(type(images) is dict and set(images) == set(SERVICES)
            and all(re.fullmatch(PIN, pin) for pin in images.values())
            and re.fullmatch("[0-9a-f]{64}", previous["stage"]))
    if "engineTracePolicy" in previous:
        require(previous["engineTracePolicy"] == POLICY)
        return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="action")
    commands.add_parser("pull")
    start = argparse.ArgumentParser(add_help=False)
    for key in ("engine", "limits", "task", "inputs"):
        start.add_argument("--" + key, type=Path, required=True)
    start.add_argument("--pool", required=True)
    start.add_argument("--origin", required=True)
    start.add_argument("--drain-ms", type=int, default=90000)
    start.add_argument("--profile", choices=("supervised-front",),
                       help="start the ordinary Gateway behind the supervised loopback listener")
    start.add_argument("--console", action="store_true",
                       help="with supervised-front, publish the restricted console port on host loopback")
    start.add_argument("--slack", action="store_true",
                       help="let Watch post its alarms and digests through the packaged Slack worker")
    start.add_argument("--provisioning", action="store_true",
                       help="publish Access's provisioning (SCIM) port on host loopback")
    launch.sampling_options(start)
    explicit = commands.add_parser("start", parents=[start])
    explicit.add_argument("--new-engine", action="store_true",
                          help="confirm that no engine has ever used this engine directory, on a host that has run another")
    upgrade = commands.add_parser("upgrade", parents=[start])
    upgrade.add_argument("--previous-archive", type=Path, required=True)
    upgrade.add_argument("--previous-sha256", required=True)
    draft = commands.add_parser("draft-inventory")
    draft.add_argument("--project", required=True)
    draft.add_argument("--valid-from", type=int, required=True)
    draft.add_argument("--valid-until", type=int, required=True)
    destination = draft.add_mutually_exclusive_group(required=True)
    destination.add_argument("--check", action="store_true", help="check the snapshot without writing a file")
    destination.add_argument("--output", type=Path)
    beside = commands.add_parser("console", help="run this release's console beside the pool")
    beside.add_argument("--origin", help="the private HTTPS address it is also served under")
    beside.add_argument("--stop", action="store_true", help="remove the console and leave the pool alone")
    args = parser.parse_args()
    with checking("release_invalid"):
        manifest = read_json(HERE.parent / "release.json")
        images = manifest["images"]
        require(set(images) == set(SERVICES) and all(re.fullmatch(PIN, pin) for pin in images.values()))
    if args.action == "draft-inventory":
        try:
            return draft_inventory(args, images["pools"])
        except (OSError, ValueError, subprocess.SubprocessError):
            sys.exit("Cannot draft inventory. Check the project, snapshot, slot observations, dates and new private path.")
    if args.action == "console":
        with checking("this release was built without a console"):
            image = manifest["consoleImage"]
            require(re.fullmatch(PIN, image))
        if args.origin is not None:
            check_origin(args.origin)
        try:
            return console_host.run(image, origin=args.origin, stop=args.stop)
        except (OSError, subprocess.SubprocessError):
            sys.exit("Docker could not change the console. The pool was not touched.")
    if args.action == "pull":
        for name in SERVICES:
            subprocess.run(["docker", "pull", "--platform", "linux/arm64", images[name]], check=True)
        return 0
    with checking("runtime_invalid"):
        require(subprocess.check_output(["node", "--version"]).strip() == b"v26.15.0")
    with checking("limits_invalid"):
        limits = read_json(args.limits)
    with checking("release_invalid"):
        backend = manifest["backend"]
        require(manifest["engineTracePolicy"] == POLICY)
    with checking("supervised-front requires managedGateway=true in the verified release"):
        supervised_front = profile_enabled(args.profile, manifest)
    with checking("console requires --profile supervised-front"):
        require(supervised_front or not args.console)
    with checking("provisioning requires Docker Engine 28 or newer, but not 28.2.0 to 28.3.2"):
        require(not args.provisioning or loopback_enforced())
    previous = (partial(legacy_archive, args.previous_archive, args.previous_sha256)
                if args.action == "upgrade" else None)
    try:
        plan = base(images, backend, args.engine, args.origin, limits,
                    supervised_front=supervised_front, console=args.console,
                    provisioning=args.provisioning, slack=args.slack)
    except InvalidStart:
        raise
    except (OSError, ValueError):
        raise InvalidStart("engine_layout_invalid") from None
    if args.slack and not slack_alarms.token_readable(args.engine):
        print("Slack has no usable token. The pool starts without it and Watch reports deliveryFailed.",
              file=sys.stderr, flush=True)
    os.environ["POOLS_IMAGE"] = images["pools"]
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "base.json"
        path.write_text(json.dumps(plan))
        launch_args = ["--base", str(path), "--inputs", str(args.inputs), "--task", str(args.task),
                       "--pool", args.pool, "--drain-ms", str(args.drain_ms),
                       *(["--snapshot-only"] if args.snapshot_only else []),
                       *(["--sampling-inputs"] if args.sampling_inputs else [])]
        policy = InstalledPolicy(args.engine, previous, getattr(args, "new_engine", False))
        options = {"supervised_front": supervised_front, "console": args.console, "provisioning": args.provisioning}
        return launch.main(launch_args, backend=backend, trace_policy=policy,
                           **{name: True for name, chosen in options.items() if chosen})


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except InvalidStart as error:
        sys.exit(f"Managed preflight refused: {error}")
    except (OSError, KeyError, ValueError, TypeError, subprocess.SubprocessError):
        sys.exit("Check the release, local runtime, engine file owners and modes, origin and service limits.")
