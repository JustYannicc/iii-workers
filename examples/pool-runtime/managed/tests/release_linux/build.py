"""Supply verified Linux inputs and keep BuildKit's digest exports on loopback."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANAGED = HERE.parents[1]
sys.path.insert(0, str(MANAGED.parent))
import fixtures
import offline_stock
from managed import console_release, engine_release, release, slack_alarms
from managed.failure_modes import child_modes

REGISTRY = "127.0.0.1:5057"
PREFIX = REGISTRY + "/proof"
DISTRIBUTION = "registry@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a"
BUILDKIT = "moby/buildkit@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c"


def run(*args, **kwargs):
    result = subprocess.run(args, capture_output=True, check=False, **kwargs)
    if result.returncode:
        # No raw subprocess output. Keep anonymous rate limits distinguishable.
        for cause in (b"http 429", b"error: 429", b"toomanyrequests", b"rate limit", b"no matching manifest",
                      b"no space left", b"permission denied", b"connection refused",
                      b"not found", b"timed out", b"unauthorized", b"checksum mismatch",
                      b"failed to resolve", b"invalid reference", b"not supported", b"exec format",
                      b"no such file", b"read-only file system", b"frozen", b"cache is unavailable",
                      b"failed to solve", b"no such host", b"dockerfile:", b"failed to authorize",
                      b"libatomic.so.1", b"libstdc++.so.6", b"libssl.so.3", b"libcrypto.so.3",
                      b"error while loading shared libraries", b"cannot open shared object file",
                      b"operation not permitted", b"invalid argument", b"no matching platform"):
            if cause in result.stderr.lower():
                print("Diagnostic:", cause.decode(), flush=True)
        for line in re.findall(rb"(?m)^Dockerfile:([0-9]{1,3})$", result.stderr):
            print("Failed Dockerfile line", int(line))
        result.check_returncode()
    return result.stdout.decode().strip()


def download(url, target, digest):
    run("curl", "--fail", "--show-error", "--silent", "--location", "--proto", "=https",
        "--max-time", "100", "-o", target, url)
    assert release.digest(target) == digest


def stock(work, backend, source):
    print("Fetching pinned ARM64 engine and three locked stock archives")
    pin = engine_release.RELEASES["0.28.0"]
    package = pin["platforms"]["linux-arm64"]
    archive = work / "iii.tar.gz"
    download(f"https://github.com/iii-hq/iii/releases/download/{pin['tag']}/{package['asset']}",
             archive, package["sha256"])
    run("tar", "-xzf", archive, "-C", work, "iii")
    assert release.digest(work / "iii") == package["binarySha256"]
    archives, receipts = work / "archives", work / "receipts"
    archives.mkdir()
    project = work / "stock"
    project.mkdir()
    lock = MANAGED.parent / "worker-compose.lock"
    shutil.copyfile(lock, project / lock.name)
    # Obtain the actual integrity receipts with a clean pinned Compose install.
    for name in ("events", backend):
        engine_release._copy_worker(source / "workers", project, name, ())
    (project / "workers/tailscale").mkdir()
    shutil.copyfile(work / "tailscale", project / "workers/tailscale/tailscale")
    (project / "workers/tailscale/tailscale").chmod(0o555)
    (project / "worker-compose.yaml").write_text(engine_release._compose(backend, None))
    home = work / "home"
    home.mkdir()
    run(work / "iii", "--no-update-check", "compose", "build", "--frozen", cwd=project,
        env={"PATH": os.defpath, "HOME": str(home), "III_TELEMETRY_ENABLED": "false",
             **child_modes(backend)}, timeout=180)
    for digest, name, version in offline_stock.locked_packages(lock.read_bytes()):
        target = offline_stock.TARGET
        download(f"https://api.workers.iii.dev/download/{name}/{version}/{target}",
                 archives / (name + ".tar.gz"), digest)
        directory = home / ".iii/compose/packages" / f"{name}-{version}-{target}-{digest}"
        (receipts / name).mkdir(parents=True)
        shutil.copyfile(directory / offline_stock.RECEIPT, receipts / name / offline_stock.RECEIPT)
    download(console_release.URL, archives / "ade.tar.gz", console_release.PIN["sha256"])
    print("Frozen installation supplied all three original receipts")
    package = work / "slack.tar.gz"
    download(slack_alarms.URL, package, slack_alarms.ARCHIVE_SHA256)
    run("tar", "-xzf", package, "-C", work, "slack")
    assert release.digest(work / "slack") == slack_alarms.BINARY_SHA256


def proxy(root, path):
    path.mkdir()
    source = root / "examples/cliproxy"
    run("go", "build", "-mod=readonly", "-tags", "timetzdata", "-trimpath", "-o",
        path / "pool-proxy", ".", cwd=source, env={**os.environ, "CGO_ENABLED": "0"})
    run("cc", "-O2", "-static", "-o", path / "restrict", root / "examples/pool-runtime/restrict.c")
    shutil.copyfile(source / "CLIProxyAPI-LICENSE", path / "CLIProxyAPI-LICENSE")
    (path / "DEPENDENCY-NOTICES.txt").write_text("Disposable test build only. Not for distribution.\n")
    print("Built static proxy and restrict")


def stop_registry(ident):
    try:
        run("docker", "stop", ident)
    except subprocess.CalledProcessError:
        # --rm may have removed it already. The list below decides.
        print("Docker did not confirm stopping the loopback registry")
    # Docker answers stop before its list has the new state, so the registry can
    # still be listed as running, and --rm removes it only after that. Wait for it
    # to be gone in whatever state it is listed, but never for another container.
    deadline = time.monotonic() + 10
    reported = None
    while rows := run("docker", "ps", "-a", "--no-trunc", "--format", "{{.ID}} {{.State}}"):
        states = dict(row.split(" ", 1) for row in rows.splitlines())
        if set(states) != {ident}:
            print("Unexpected container after registry stop. Listed states:", ", ".join(sorted(states.values())))
            raise AssertionError
        if states[ident] != reported:
            reported = states[ident]
            print("Stopped loopback registry still awaiting automatic removal. Listed state:", reported)
        if time.monotonic() >= deadline:
            print("Registry removal timed out. Last listed state:", reported)
            raise TimeoutError
        time.sleep(0.1)


@contextmanager
def local_images(work, pins, *, offline_backend=False):
    assert not run("docker", "ps", "-aq"), "expected a fresh disposable daemon"
    ident = run("docker", "run", "--rm", "-d", "-p", REGISTRY + ":5000", DISTRIBUTION)
    try:
        assert run("docker", "port", ident, "5000/tcp") == REGISTRY
        config = work / "buildkitd.toml"
        config.write_text(f'[registry."{REGISTRY}"]\n  http = true\n')
        run("docker", "buildx", "create", "--driver", "docker-container", "--name", "proof",
            "--driver-opt", "network=host", "--driver-opt", "image=" + BUILDKIT,
            "--buildkitd-config", config, "--use")
        try:
            run("docker", "buildx", "inspect", "--bootstrap")
            run("curl", "-fsS", "http://" + REGISTRY + "/v2/")
            build(work, pins, offline_backend=offline_backend)
        finally:
            run("docker", "buildx", "rm", "proof")
        yield
        if run("docker", "ps", "-aq", "--no-trunc") != ident:
            print("Expected only the loopback registry after host shutdown")
            raise AssertionError
        print("Only the loopback registry remains after host shutdown")
    finally:
        stop_registry(ident)


def runtime(work, number):
    base = work / "base"
    if not base.exists():
        base.mkdir()
        shutil.copyfile(work / "ca/ca.crt", base / "test.crt")
        shutil.copyfile("node_modules/.bin/node", base / "node")
        tools = work / "tailscale.tar.gz"
        download("https://pkgs.tailscale.com/stable/tailscale_1.106.6_arm64.tgz", tools,
                 "76acc25127c51ea02241030e996e986144d8b9e1097140bba84bd37853ed0c28")
        run("tar", "-xzf", tools, "--strip-components=1", "-C", base,
            "tailscale_1.106.6_arm64/tailscale", "tailscale_1.106.6_arm64/tailscaled")
        shutil.copyfile(HERE / "Runtime.Dockerfile", base / "Dockerfile")
    metadata = work / f"runtime-{number}.json"
    name = PREFIX + "/runtime"
    run("docker", "buildx", "build", "--progress=plain", "--platform", "linux/arm64", "--metadata-file", metadata,
        *(["--target", "without-atomic"] if number == 0 else []),
        "--build-arg", f"REVISION={number}", "--output",
        f"type=image,name={name},push=true,push-by-digest=true", base)
    return name + "@" + json.loads(metadata.read_bytes())["containerimage.digest"]


def assemble(work, number, backend, base, source, proxy_dir):
    builder = [sys.executable, "-IBS", source / "examples/pool-runtime/managed/release.py"]
    stage = work / f"stage-{number}"
    # A release from before the console has no place for it.
    beside = (["--console", work / "archives/ade.tar.gz"]
              if (source / "examples/pool-runtime/managed/console_release.py").exists() else [])
    archive = work / f"release-{number}.tar.gz"
    response = run(*builder, "stage", "--output", stage, "--runtime", base,
                   "--iii", work / "iii", "--tailscale", work / "tailscale",
                   "--tailscale-sha256", release.digest(work / "tailscale"),
                   "--archives", work / "archives", "--receipts", work / "receipts",
                   *(["--slack", work / "slack"] if (builder[-1].parent / "slack_alarms.py").exists() else []),
                   "--proxy", proxy_dir, "--backend", backend, *beside, cwd=source)
    assert re.fullmatch(r"Stage SHA256 [0-9a-f]{64}", response)
    fingerprint = response.split()[-1]
    print(response)
    publish = [*builder, "publish", "--stage", stage, "--sha256", fingerprint,
               "--repository", PREFIX, "--output", archive]
    if number == 1:
        # Exercise the actual staged Dockerfile with the original incomplete base.
        missing = runtime(work, 0)
        failed = subprocess.run([
            "docker", "buildx", "build", "--progress=plain", "--network", "none",
            "--platform", "linux/arm64", "--build-arg", "RUNTIME=" + missing,
            "--output", "type=cacheonly", stage / "engine",
        ], capture_output=True, check=False)
        assert failed.returncode != 0 and b"Cannot load runtime dependency libatomic.so.1." in failed.stderr
        print("Engine image refused base missing libatomic.so.1 by name")
    marker = stage / "unexpected"
    marker.touch()
    refused = subprocess.run(publish, capture_output=True, check=False, cwd=source)
    assert refused.returncode == 1 and b"Release failed" in refused.stderr and not archive.exists()
    marker.unlink()
    assert release.fingerprint(stage) == fingerprint
    print("Changed stage refused. Building", 8 if beside else 7, "images for release", number)
    response = run(*publish, cwd=source)
    assert re.fullmatch(r"Release SHA256 [0-9a-f]{64}", response)
    print(response)
    return {"sha256": response.split()[-1], "stage": fingerprint, "runtime": base}


def revisions(earlier, later):
    assert not run("git", "status", "--porcelain")
    assert earlier != later
    for pin in (earlier, later):
        assert re.fullmatch(r"[0-9a-f]{40}", pin)
        assert run("git", "rev-parse", "--verify", pin + "^{commit}") == pin
    run("git", "merge-base", "--is-ancestor", earlier, later)
    run("git", "merge-base", "--is-ancestor", later, "HEAD")
    # Both releases share a Node runtime, stock archives and test services.
    for pin in (earlier, later):
        run("git", "diff", "--quiet", pin, "HEAD", "--", ".node-version",
            "scripts/iii-release.json", "examples/pool-runtime/worker-compose.lock")
    return earlier, later


def export_source(work, number, pin):
    source = work / f"source-{number}"
    source.mkdir()
    archive = work / f"source-{number}.tar"
    run("git", "archive", "--format=tar", "--output", archive, pin)
    run("tar", "-xf", archive, "-C", source)
    archive.unlink()
    run(sys.executable, "-IBS", HERE / "add_notes.py", source)
    run("pnpm", "install", "--frozen-lockfile", "--reporter=append-only", cwd=source)
    return source


def build(work, pins, *, offline_backend):
    backend = fixtures.build(work)
    approved = []
    with ThreadPoolExecutor(max_workers=2) as executor:
        for number, pin in enumerate(pins, 1):
            print("Building release", number, "from", pin)
            source = export_source(work, number, pin)
            # Compare the transition introducing optional front hooks. Later releases
            # can change operator messages independently.
            old = work / "source-1/examples/pool-runtime/managed"
            if number == 2 and (not (old / "front_dispatch.py").exists() or
                                (not (old / "gateway_front.py").exists() and
                                 (source / "examples/pool-runtime/managed/gateway_front.py").exists())):
                import default_launch
                default_launch.compare(work)
            proxy_dir = work / f"proxy-{number}"
            go = executor.submit(proxy, source, proxy_dir)
            base = executor.submit(runtime, work, number)
            for name in ("pools", "access", "ledger", "watch", "gateway", "events"):
                print("Packing", name)
                run("pnpm", "pack-worker", name, cwd=source)
            shutil.copytree(Path.cwd() / "workers" / backend, source / "workers" / backend)
            if number == 1:
                stock(work, backend, source)
            go.result()
            result = assemble(work, number, backend, base.result(), source, proxy_dir)
            if number == 2 and (source / "examples/pool-runtime/managed/gateway_front.py").exists():
                import archive_gateway
                if not (old / "gateway_front.py").exists():
                    archive_gateway.compare(work)
                else:
                    archive_gateway.isolated(work / "stage-2/host", imports=True)
            approved.append({**result, "commit": pin})
            if offline_backend:
                import offline_backend_check
                offline_backend_check.exercise(work, source, number, result["runtime"])
    import front_check
    image = front_check.build_image(work, source, approved[1]["runtime"])
    (work / "front-image").write_text(image)
    one, two = approved
    assert one["runtime"] != two["runtime"] and one["stage"] != two["stage"]
    (work / "approved.json").write_text(json.dumps(approved))
