"""Stage offline, then build the seven images and seal their digests with the host tools."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed.app_release import stage_proxy, stage_worker
from managed.console_release import stage_console
from managed.engine_release import stage_engine
from managed.installed import PIN, REPOSITORY, SERVICES, read_json
from managed.pack_commands import stage_commands
from managed.task_files import WORKERS

HOST_FILES = ("restart.py", "restart_files.py", "restart_loop.py", "restart_stop.py",
              "supervision.py", "serving.py", "host_control.py", "host_schema.py", "host_store.py", "host_signals.py", "host_task.py",
              "outside_reader.py", "reader_rules.py",
              "launch.py", "installed.py", "docker_task.py", "task_files.py", "failure_modes.py",
              "trace_policy.py", "trace_admission.py", "start_help.py",
              "console_port.py",
              "docker_version.py",
              "office_lock.py",
              "console_host.py",
              "slack_alarms.py",
              "provisioning_port.py",
              "front_control.py",
              "front_dispatch.py",
              "front_history.py",
              "front_lifecycle.py",
              "front_peer.py",
              "front_retire.py",
              "front_serial.py",
              "front_work.py",
              "gateway_container.py",
              "gateway_front.py",
              "check_layout.py", "compose.yaml", "release.md", "README.md",
              "run_socket.py", "socket_access.py", "signals.py", "managed-engine.yaml")


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def fingerprint(root):
    rows = []
    for path in sorted(root.rglob("*")):
        meta = path.lstat()
        if stat.S_ISDIR(meta.st_mode):
            checksum = None
        elif stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1:
            checksum = digest(path)
        else:
            raise ValueError("Only plain files and directories belong in a staged release")
        rows.append([str(path.relative_to(root)), stat.S_IMODE(meta.st_mode), checksum])
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def fresh(path):
    if (path.exists() or path.is_symlink() or not path.is_absolute()
            or path.parent.resolve(strict=True) != path.parent):
        raise ValueError("Choose a new absolute destination under a physical directory")


def guide_links(guide, original, destination, files):
    def rewrite(match):
        label, path, anchor = match.groups()
        # Registry READMEs must use absolute links outside their own worker.
        prefix = "https://github.com/JustYannicc/iii-workers/blob/main/"
        if path.startswith(prefix):
            source = HERE.parents[2] / path.removeprefix(prefix)
            if source not in files:
                return match[0]
        elif ":" in path:
            return match[0]
        else:
            source = Path(os.path.normpath(original.parent / path))
        target = files.get(source)
        if target is None:
            return f"{label} (matching source checkout: `{source.relative_to(HERE.parents[2])}`)"
        return f"[{label}]({os.path.relpath(target, destination.parent)}{anchor or ''})"

    return re.sub(r"\[([^]\n]+)\]\(([^)#\s]+)(#[^)]*)?\)", rewrite, guide)


def stage_host(host):
    (host / "managed").mkdir(parents=True)
    files = {HERE.parent / name: host / name for name in ("supervise.py", "check-zone.mjs")}
    for name in HOST_FILES:
        files[HERE / name] = host / "managed" / name
    guides = host / "guides"
    guides.mkdir()
    root = HERE.parents[2]
    pages = {root / "workers" / name / "README.md": guides / (name + ".md")
             for name in ("access", "watch", "pools", "onepassword", "ledger")}
    pages[root / "workers/gateway/TEAM.md"] = guides / "team.md"
    pages[root / "examples/cliproxy/README.md"] = guides / "proxy.md"
    pages[root / "examples/cliproxy/GEMINI.md"] = guides / "GEMINI.md"
    for name in ("supervisor.md", "database.md", "README.md", "release.md", "outside-reader.md"):
        pages[HERE / name] = host / "managed" / name
    commands = host / "commands"
    stage_commands(commands)
    recovery = host / "recovery"
    source = HERE.parents[2] / "packages/pool-restore"
    (recovery / "examples").mkdir(parents=True)
    for name in ("reader.sql", "enable-reader.sql"):
        files[source / "examples" / name] = recovery / "examples" / name
    pages[source / "README.md"] = recovery / "README.md"
    files.update(pages)
    for original, destination in files.items():
        if original not in pages:
            shutil.copyfile(original, destination)
            continue
        guide = original.read_text()
        if destination == recovery / "README.md":
            guide = (guide.split("For the disposable synthetic drill,")[0]
                     .replace("packages/pool-restore/examples/", "recovery/examples/")
                     .replace("workers/pools/src/restore/command.ts", "recovery/restore.mjs")
                     .replace("root of a trusted checkout with its pinned Node and dependencies",
                              "root of the verified release with the pinned Node"))
        destination.write_text(guide_links(guide, original, destination, files))
    # The restore command reads four SQL projections relative to import.meta.url.
    # Preserve that layout inside recovery, including when installed without a checkout.
    entry = Path("workers/pools/src/restore/command.mjs")
    (recovery / entry.parent).mkdir(parents=True)
    (commands / "restore.mjs").rename(recovery / entry)
    projections = recovery / "packages/pool-restore/examples"
    projections.mkdir(parents=True)
    for name in ("access", "telemetry", "telemetry-with-tools", "restart"):
        sql = name + ".sql"
        shutil.copyfile(source / "examples" / sql, projections / sql)
    (recovery / "restore.mjs").write_text(f'import "./{entry.as_posix()}";\n')


def stage(args):
    fresh(args.output)
    if not re.fullmatch(PIN, args.runtime):
        raise ValueError("Pin the runtime by digest")
    with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
        root = Path(directory) / "stage"
        root.mkdir()
        workers = HERE.parents[2] / "workers"
        stage_engine(root / "engine", workers, args.iii, args.tailscale, args.tailscale_sha256,
                     args.backend, args.vault, args.archives, args.receipts, args.slack)
        stage_proxy(root / "proxy", args.proxy)
        for name in (*WORKERS, "gateway"):
            stage_worker(root / name, workers, name)
        if args.console:
            stage_console(root / "console", args.console)
        stage_host(root / "host")
        (root / "inputs.json").write_text(json.dumps({
            "runtime": args.runtime, "backend": args.backend,
            "automaticWriterRestart": True,
            "managedSocketStatusProducer": 1,
            "engineTracePolicy": "off-v1",
            "managedGateway": True,
        }))
        checksum = fingerprint(root)
        root.rename(args.output)
        return checksum


def build(root, name, runtime, repository, metadata):
    ref = repository + "/" + name
    subprocess.run([
        "docker", "buildx", "build", "--platform", "linux/arm64", "--network", "none",
        "--build-arg", "RUNTIME=" + runtime, "--metadata-file", metadata,
        "--output", "type=image,name=" + ref + ",push=true,push-by-digest=true",
        root / name,
    ], check=True, stdin=subprocess.DEVNULL)
    image = ref + "@" + read_json(metadata)["containerimage.digest"]
    if not re.fullmatch(PIN, image):
        raise ValueError("Missing image digest")
    return image


def publish(args):
    root = args.stage
    fresh(args.output)
    if (root.resolve(strict=True) != root or not root.is_dir() or root in args.output.parents
            or not re.fullmatch(REPOSITORY, args.repository)
            or fingerprint(root) != args.sha256):
        raise ValueError("Check the stage path, digest and registry prefix")
    inputs = read_json(root / "inputs.json")
    with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
        temporary = Path(directory)
        images = {name: build(root, name, inputs["runtime"], args.repository, temporary / name)
                  for name in SERVICES}
        # Beside the pool's seven, whose exact set an upgrade compares.
        extra = {"consoleImage": build(root, "console", inputs["runtime"], args.repository, temporary / "console")
                 } if (root / "console").is_dir() else {}
        if fingerprint(root) != args.sha256:
            raise ValueError("Staged release changed while building")
        manifest = temporary / "release.json"
        manifest.write_text(json.dumps(dict(inputs, images=images, stage=args.sha256, **extra), indent=2) + "\n")
        archive = temporary / "release.tar.gz"
        with tarfile.open(archive, "w:gz") as output:
            output.add(manifest, arcname="release.json")
            for item in sorted((root / "host").iterdir()):
                output.add(item, arcname=item.name)
        checksum = digest(archive)
        # Publish the archive only after every image has a registry digest.
        os.link(archive, args.output)
        return checksum


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(required=True, dest="operation")
    prepare = actions.add_parser("stage")
    for key in ("iii", "tailscale", "slack", "proxy", "archives", "receipts", "output"):
        prepare.add_argument("--" + key, required=True, type=Path)
    for key in ("tailscale-sha256", "backend", "runtime"):
        prepare.add_argument("--" + key, required=True)
    prepare.add_argument("--vault")
    prepare.add_argument("--console", type=Path, help="the console archive pinned in console-release.json")
    publish_images = actions.add_parser("publish")
    publish_images.add_argument("--stage", type=Path, required=True)
    publish_images.add_argument("--sha256", required=True)
    publish_images.add_argument("--repository", required=True)
    publish_images.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.operation == "stage":
        print("Stage SHA256", stage(args))
    else:
        print("Release SHA256", publish(args))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        sys.exit("Release failed. Check the build inputs, digests and output path. Discard any partial image set.")
