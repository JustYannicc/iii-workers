"""Verify release manifest fields and rebuild the same candidate from a second export."""

import gzip
import hashlib
import json
import re
import shutil
import tempfile
import tarfile
from pathlib import Path


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def archive_entries(path):
    with tarfile.open(path, "r:gz") as archive:
        entries = {}
        for item in archive.getmembers():
            content = archive.extractfile(item) if item.isfile() else None
            entries[item.name] = (item.mode, item.mtime, item.uid, item.gid,
                                  content.read() if content is not None else None)
        return entries


def check_manifest(path, expected):
    with tarfile.open(path, "r:gz") as archive:
        source = archive.extractfile("release.json")
        assert source is not None
        manifest = json.load(source)
        names = set(archive.getnames())

    assert manifest["stage"] == expected["stage"]
    assert manifest["runtime"] == expected["runtime"]
    assert manifest["automaticWriterRestart"] is True
    assert manifest["managedSocketStatusProducer"] == 1
    assert manifest["engineTracePolicy"] == "off-v1"
    assert manifest["managedGateway"] is True
    assert set(manifest["images"]) == {"engine", "access", "ledger", "watch", "proxy", "pools", "gateway"}
    for role, ref in manifest["images"].items():
        assert re.fullmatch(r"127\.0\.0\.1:5057/proof/" + role + "@sha256:[0-9a-f]{64}", ref)
    for name in ("managed/launch.py", "managed/installed.py", "managed/gateway_front.py",
                 "managed/gateway_container.py", "managed/serving.py"):
        assert name in names, f"release archive omitted {name}"
    return manifest


def exercise(work, approved, backend, build, archive_gateway):
    """Export the candidate commit again and independently build its archive."""
    original = work / "release-2.tar.gz"
    assert sha256(original) == approved[1]["sha256"]
    original_manifest = check_manifest(original, approved[1])

    source = build.export_source(work, 3, approved[1]["commit"])
    for name in ("pools", "access", "ledger", "watch", "gateway", "events"):
        build.run("pnpm", "pack-worker", name, cwd=source)
    shutil.copytree(Path.cwd() / "workers" / backend, source / "workers" / backend)
    proxy_dir = work / "proxy-3"
    build.proxy(source, proxy_dir)
    rebuilt = build.assemble(work, 3, backend, approved[1]["runtime"], source, proxy_dir)
    duplicate = work / "release-3.tar.gz"
    assert rebuilt["runtime"] == approved[1]["runtime"]
    for n, record in ((2, approved[1]), (3, rebuilt)):
        assert build.release.fingerprint(work / f"stage-{n}") == record["stage"]
        print("Candidate build", n, "stage", record["stage"], "archive", record["sha256"])
    if rebuilt["stage"] != approved[1]["stage"]:
        def inventory(root):
            return {str(p.relative_to(root)): (p.stat().st_mode, sha256(p))
                    for p in root.rglob("*") if p.is_file()}
        a, b = inventory(work / "stage-2"), inventory(work / "stage-3")
        changes = sorted(k for k in a.keys() | b.keys() if a.get(k) != b.get(k))
        print("Stage differences by top-level entry", sorted({k.split("/")[0] for k in changes}), len(changes))
    assert duplicate.is_file()
    assert sha256(duplicate) == rebuilt["sha256"]
    repeated_manifest = check_manifest(duplicate, rebuilt)

    with tempfile.TemporaryDirectory(dir=work) as unpacked:
        build.run("tar", "-xzf", duplicate, "-C", unpacked)
        archive_gateway.isolated(Path(unpacked), imports=True)
    print("Release manifest checked: all seven image digests and restart, socket-status, trace, and Gateway declarations passed.")

    if sha256(original) == sha256(duplicate):
        print("Two builds of the same commit produced byte-identical release archives.")
        return

    gzip_header = original.read_bytes()[4:8] != duplicate.read_bytes()[4:8]
    print("Gzip mtime differs", gzip_header)
    with gzip.open(original) as a, gzip.open(duplicate) as b:
        if a.read() == b.read():
            print("Same uncompressed tar archive. Gzip bytes differ.")
            return
    left, right = archive_entries(original), archive_entries(duplicate)
    assert left.keys() == right.keys()
    print("Tar metadata differs", sum(left[k][:4] != right[k][:4] for k in left))
    changed = sorted(k for k in left if left[k][4] != right[k][4])
    print("Changed archive payloads", changed)
    print("Changed manifest fields", sorted(k for k in original_manifest
                                           if original_manifest[k] != repeated_manifest[k]))
    images = original_manifest["images"]
    print("Changed image digests", sorted(k for k in images if images[k] != repeated_manifest["images"][k]))
