"""Seed only the three locked single-file packages for the Linux ARM64 image."""

import hashlib
import io
import os
from pathlib import Path
import re
import stat
import tarfile

TARGET = "aarch64-unknown-linux-gnu"
# Review the cache format and single-file packaging again when this lock changes.
LOCK = "80b948fe9dfc365f354abbe1e0b479a04263d1ca064ef639017c30229e6a1c01"
RECEIPT = ".iii-compose-integrity.json"


def locked_packages(lock):
    if hashlib.sha256(lock).hexdigest() != LOCK:
        raise ValueError("Unrecognized offline stock lock")
    # Read only the approved platform rows of the exact lock. No YAML dependency on the build host.
    rows = re.findall(
        rf"^        {TARGET}:\n          sha256: ([a-f0-9]{{64}})\n"
        rf"          url: https://api\.workers\.iii\.dev/download/(\w+)/([0-9.]+)/{TARGET}$",
        lock.decode("ascii"), re.MULTILINE,
    )
    if [name for _, name, _ in rows] != ["cron", "secrets", "state"]:
        raise ValueError("Incomplete offline stock lock")
    return rows


def read_input(path, limit):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("Use absolute physical paths for offline stock inputs")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= limit:
            raise ValueError("Expected one bounded regular stock input")
        data = source.read(info.st_size + 1)
    if len(data) != info.st_size:
        raise ValueError("Stock input changed during read")
    return data


def verified_binary(name, digest, archive, receipt):
    if hashlib.sha256(archive).hexdigest() != digest:
        raise ValueError(f"Wrong {name} archive")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        member = tar.next()
        if (member is None or member.name != name or not member.isfile() or member.issparse()
                or member.mode != 0o755 or not 0 < member.size <= 32 * 1024 * 1024):
            raise ValueError(f"Unexpected {name} package")
        data = tar.extractfile(member).read(member.size + 1)
        if len(data) != member.size or tar.next() is not None:
            raise ValueError(f"Expected a single binary for {name}")

    # iii-compose 0.28.0 registry.rs tree_digest includes the full Unix mode and file type.
    key = name.encode("ascii")
    tree = hashlib.sha256(len(key).to_bytes(8, "big") + key)
    tree.update((stat.S_IFREG | 0o755).to_bytes(4, "big"))
    tree.update(b"file")
    tree.update(data)
    match = re.fullmatch(rb'\{"archive_sha256":"([0-9a-f]{64})","tree_sha256":"([0-9a-f]{64})"\}', receipt)
    if not match or match.groups() != (digest.encode("ascii"), tree.hexdigest().encode("ascii")):
        raise ValueError(f"Wrong original integrity receipt for {name}")
    return data


def seed(home, project, inputs, system, arch):
    if (system, arch) != ("linux", "arm64"):
        raise ValueError("Offline stock packages require Linux ARM64")
    archives, receipts = inputs
    packages = home / ".iii/compose/packages"
    packages.mkdir(parents=True)
    for digest, name, version in locked_packages((project / "worker-compose.lock").read_bytes()):
        try:
            archive = read_input(Path(archives) / f"{name}.tar.gz", 16 * 1024 * 1024)
            receipt = read_input(Path(receipts) / name / RECEIPT, 1024)
            binary = verified_binary(name, digest, archive, receipt)
        except (OSError, RuntimeError, tarfile.TarError, EOFError) as exc:
            raise ValueError(f"Cannot read offline stock inputs for {name}") from exc
        directory = packages / f"{name}-{version}-{TARGET}-{digest}"
        directory.mkdir()
        for leaf, content, mode in ((name, binary, 0o755), (RECEIPT, receipt, 0o644)):
            with (directory / leaf).open("xb") as dest:
                dest.write(content)
                os.fchmod(dest.fileno(), mode)
