"""Unpack a verified release and check its declared capabilities on the rehearsal host."""
from dataclasses import dataclass
import json
from pathlib import Path
import re
import shutil
import sys

import build
import observe
from build import run


@dataclass(frozen=True, kw_only=True)
class InstalledRelease:
    directory: Path
    images: dict[str, str]
    restart: bool
    traces_off: bool


def install(work, host, approval, revision, step) -> InstalledRelease:
    print("Installing verified release", revision, "from", approval["commit"], "in fresh host directory", step)
    archive = host / f"copy-{step}.tar.gz"
    shutil.copyfile(work / f"release-{revision}.tar.gz", archive)
    digest = run("sha256sum", archive).split()[0]
    assert digest == approval["sha256"]
    release = host / f"unpacked-{step}"
    release.mkdir(mode=0o700)
    run("tar", "-xzf", archive, "--no-same-owner", "-C", release)
    assert run("node", "--version", cwd=release) == "v26.15.0"
    manifest = json.loads((release / "release.json").read_bytes())
    assert manifest["stage"] == approval["stage"] and manifest["runtime"] == approval["runtime"]
    images = manifest["images"]
    assert set(images) == {*observe.IDENTITIES, "gateway"}
    for role, ref in images.items():
        assert re.fullmatch(re.escape(build.PREFIX + "/" + role) + "@sha256:[0-9a-f]{64}", ref)
    run(sys.executable, "-IBS", "managed/installed.py", "pull", cwd=release)
    for name, ref in images.items():
        row, = json.loads(run("docker", "image", "inspect", ref))
        assert ref in row["RepoDigests"] and (row["Os"], row["Architecture"]) == ("linux", "arm64")
        print("Pinned", name, ref.split("@")[1])
    restart = observe.declared_feature(
        revision, "restart", manifest, "automaticWriterRestart", True, commit=approval["commit"])
    observe.declared_feature(
        revision, "managed socket status producer", manifest, "managedSocketStatusProducer", 1,
        commit=approval["commit"])
    traces_off = observe.declared_feature(
        revision, "engine trace policy", manifest, "engineTracePolicy", "off-v1", commit=approval["commit"])
    return InstalledRelease(directory=release, images=images, restart=restart, traces_off=traces_off)
