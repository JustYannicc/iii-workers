"""Only fixed labels may leave the private fixture, even on startup failure."""
from pathlib import Path


def label(output):
    for needle, description in (
        (b"Invalid scratch engine", "scratch engine ownership check"),
        (b"Could not identify", "scratch engine process identity"),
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


def failure():
    output = Path("/mnt/fixture.log").read_bytes()
    engine = Path("/mnt/fixture/run/engine.log")
    if engine.exists():
        output += engine.read_bytes()
    return "FAIL " + label(output)
