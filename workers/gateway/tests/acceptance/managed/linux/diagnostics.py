"""Only fixed labels may leave the private fixture, even on startup failure."""
import json
from pathlib import Path


def label(output):
    for needle, description in (
        (b"Invalid scratch engine", "scratch engine ownership check"),
        (b"did not come up", "engine compose startup"),
        (b"did not register compose", "compose registration"),
        (b"Adding package://secrets", "stock secrets startup"),
        (b"Listening beyond", "engine listener isolation"),
        (b"Downloading https://", "pinned engine download"),
        (b"fetch failed", "fixture download or loopback request"),
        (b"ERR_MODULE_NOT_FOUND", "missing Node module"),
        (b"Cannot find module", "missing Node entry"),
        (b"Permission denied", "file permission"),
        (b"EACCES", "file access"),
        (b"EROFS", "write on read-only mount"),
        (b"ENOENT", "missing file or executable"),
        (b"initdb", "PostgreSQL initialization"),
        (b"pg_ctl", "PostgreSQL lifecycle"),
        (b"setfacl", "fixture ACL"),
        (b"openssl", "issuer certificate"),
        (b"at startEngine ", "scratch engine"),
        (b"at startCluster ", "PostgreSQL setup"),
        (b"at startAccess ", "Access setup"),
        (b"at checkPolicy ", "policy or audit assertion"),
        (b"at prepare ", "Pools inputs"),
        (b"at routes ", "managed routes"),
        (b"at openRun ", "fixture dependencies"),
    ):
        if needle in output:
            return description
    return "fixture process"


def ownership():
    root = Path("/mnt/proxy/engine/.iii/engine")
    marker = root / "engine.json"
    if not marker.is_file():
        return "missing engine marker"
    pid = int(json.loads(marker.read_bytes())["pid"])
    process = Path("/proc") / str(pid)
    if not process.is_dir():
        return "engine process absent"
    if (process / "comm").read_text().strip() != "iii":
        return "engine process name mismatch"
    args = (process / "cmdline").read_bytes().split(b"\x00")
    if not args[0].endswith(b"/iii") and args[0] != b"iii":
        return "engine executable name mismatch"
    if args[1:2] != [b"--config"]:
        return "engine config argument position"
    if not args[2].startswith(bytes(root / ".iii/compose") + b"/"):
        return "engine config directory mismatch"
    return "engine marker, process listing or listener mismatch"


def failure():
    output = Path("/mnt/fixture.log").read_bytes()
    engine = Path("/mnt/fixture/run/engine.log")
    if engine.exists():
        output += engine.read_bytes()
    return "FAIL " + (ownership() if b"Invalid scratch engine" in output else label(output))
