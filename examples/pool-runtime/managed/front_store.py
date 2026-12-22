"""Private approval for one physical, administrator-provisioned Gateway store."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat

from managed import host_control
from managed.installed import PIN

OWNER = 10009
ENTRY = "gateway.yaml"
RECEIPT = "approved.json"
ENDPOINT = "127.0.0.1:18317"
MAX_BYTES = 65536

# Narrow subset of Gateway settings accepted by the offline release check.
# All fields must be submitted, including those fixed by the managed profile.
FIXED = {
    "listen": "0.0.0.0:8317", "instances": [], "caps": [], "timeZone": "UTC",
    "capacitySampleMinutes": 10, "capacityPaceHours": 3,
    "historyMaxPageBytes": 16777216, "historyMaxPagesPerSync": 100,
    "historyMaxFileBytes": 1073741824, "historyPagePauseMs": 250,
    "historyRetentionDays": 400, "historyStaleMinutes": 10,
    "historyReconcileDays": 35, "historyReconcileRequests": 40,
    "balance": {"minTimeSeconds": 60, "pins": {}, "planSize": False, "reservePercent": 0,
                "unknown": "even", "window": "long", "mode": {}, "rule": "gateway::balance::shares",
                "staleMinutes": 10},
}
LIMITS = {"connectSeconds": 120, "requestSeconds": 120, "streamIdleSeconds": 3600, "streamTotalMinutes": 240}


def require(ok):
    if not ok:
        raise ValueError("Front settings evidence refused")


def encode(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode("ascii")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def validate(value):
    require(type(value) is dict and value.keys() == FIXED.keys() | LIMITS.keys())
    require(encode({key: value[key] for key in FIXED}) == encode(FIXED))
    for key, upper in LIMITS.items():
        limit = value[key]
        require(type(limit) is int and 1 <= limit <= upper)
    return value


def separate(root, path):
    return root != path and root not in path.parents and path not in root.parents


def physical(root):
    # Require a plain subtree of one filesystem, with no other host bind of
    # the directory, a child or an ancestor. Docker sees the host namespace.
    rows = [line.split() for line in Path("/proc/self/mountinfo").read_text().splitlines()]
    paths = [(row[2], Path(row[3]), Path(row[4])) for row in rows]
    require(not any(target == root or root in target.parents for _, _, target in paths))
    parent = max((target for _, _, target in paths if target in root.parents),
                 key=lambda path: len(path.parts))
    device, source, _ = next(item for item in paths if item[2] == parent)
    require(source == Path("/"))
    location = source / root.relative_to(parent)
    require(all(separate(location, other) for dev, other, target in paths
                if dev == device and target != parent))


def directory(root, excluded):
    require(root.is_absolute() and root.resolve(strict=True) == root
            and re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(root))
            and host_control.outside_control(root))
    physical(root)
    for path in excluded:
        require(separate(root, path.resolve()))
    for path in root.parents:
        info = path.stat()
        require(info.st_uid == 0 and (not info.st_mode & 0o022 or info.st_mode & stat.S_ISVTX))
    store = root / "config"
    for path, owner in ((root, 0), (store, OWNER)):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == owner
                and stat.S_IMODE(info.st_mode) == 0o700)
    return store


def read(path, owner):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == info.st_gid == owner
                and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= MAX_BYTES)
        data = source.read(MAX_BYTES + 1)
        require(len(data) == info.st_size)
        return data, info


def identity(info):
    return [info.st_dev, info.st_ino]


def snapshot(root, excluded, image, gateway, value):
    require(re.fullmatch(PIN, image) and re.fullmatch(PIN, gateway))
    store = directory(root, excluded)
    require(os.listdir(store) == [ENTRY])
    data, info = read(store / ENTRY, OWNER)
    return {"version": 1, "root": str(root), "directory": identity(store.stat()),
            "entry": identity(info), "file": digest(data), "value": digest(encode(validate(value))),
            "image": image, "gateway": gateway, "endpoint": ENDPOINT, "listener": FIXED["listen"],
            "schema": digest(encode([FIXED, LIMITS]))}


def verify(root, excluded, image, gateway, value):
    expected = snapshot(root, excluded, image, gateway, value)
    for path in root.iterdir():
        if path.name not in {"config", RECEIPT}:
            require(re.fullmatch(r"backup-[a-f0-9]{32}", path.name)
                    and stat.S_ISDIR(path.lstat().st_mode))
    receipt, _ = read(root / RECEIPT, 0)
    saved = json.loads(receipt, object_pairs_hook=host_control.unique_fields)
    require(isinstance(saved, dict) and re.fullmatch("[a-f0-9]{32}", saved.get("store", "")))
    require(encode({**expected, "store": saved["store"]}) == receipt)
    return saved


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(path, data):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "wb") as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
    sync(path.parent)


def finish_writes(directory):
    # iii registers its own observability defaults on writable boots. The
    # verified pre-write directory never contained that disposable entry.
    automatic = directory / "iii-observability.yaml"
    if automatic.name in os.listdir(directory):
        read(automatic, OWNER)
        automatic.unlink()
        sync(directory)


def backup(root, previous):
    data, _ = read(root / "config" / ENTRY, OWNER)
    require(digest(data) == previous["file"])
    target = root / ("backup-" + secrets.token_hex(16))
    target.mkdir(mode=0o700)
    save(target / ENTRY, data)
    save(target / RECEIPT, encode(previous))
    sync(root)


def seal(root, evidence, store_id):
    temporary = root / (".approval-" + secrets.token_hex(16))
    save(temporary, encode({**evidence, "store": store_id}))
    os.replace(temporary, root / RECEIPT)
    sync(root)
