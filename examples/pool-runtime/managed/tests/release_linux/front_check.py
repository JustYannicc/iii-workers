"""Exercise the separate settings image on a stopped host, without a Gateway."""
from contextlib import contextmanager
import json
import os
import subprocess

from build import PREFIX, run
from managed import front_engine as engine, front_settings as settings, front_store as store, host_control, release

FIRST = {**store.FIXED, "connectSeconds": 10, "requestSeconds": 15,
         "streamIdleSeconds": 120, "streamTotalMinutes": 25}
UPDATED = {**FIRST, "streamIdleSeconds": 75}


def build_image(work, source, runtime):
    # Detect schema drift, including fields that a decoder would silently fill or drop.
    run("node", "--input-type=module", "-e", """
        import assert from "node:assert/strict";
        import { Schema } from "effect";
        import { settings } from "./src/settings.ts";
        for (const value of JSON.parse(process.argv[1]))
          assert.deepEqual(Schema.decodeUnknownSync(settings.schema)(value), value);
    """, json.dumps([FIRST, UPDATED]), cwd=source / "workers/gateway")
    engine.stage(work / "front-settings", work / "iii")
    return release.build(work, "front-settings", runtime, PREFIX, work / "front-metadata.json")


def boot(image):
    # No host binds, CLI payloads or approved values in this disposable image check.
    # Run the actual entry point with a private scratch store. Emit only fixed categories.
    run("docker", "pull", image)
    ident = run("docker", "create", "--pull=never", "--network=none", "--read-only",
                "--cap-drop=ALL", "--security-opt", "no-new-privileges:true", "--log-driver=none",
                "--tmpfs", engine.HOME + ":" + engine.TMPFS, "--tmpfs", engine.TARGET + ":" + engine.TMPFS,
                image)
    try:
        with subprocess.Popen(["docker", "start", "--attach", ident], stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
            try:
                engine.wait_manager(ident)
            finally:
                try:
                    run("docker", "stop", "--time", "5", ident, timeout=15)
                    output, _ = child.communicate(timeout=10)
                finally:
                    if child.poll() is None:
                        child.kill()
                if child.returncode:
                    print("Isolated settings boot exited", child.returncode)
                    for label in (b"permission denied", b"read-only file system", b"no such file", b"not found",
                                  b"failed to parse", b"unsupported_config_workers", b"panicked", b"address already in use",
                                  b"operation not permitted", b"failed to read", b"error while loading shared libraries"):
                        if label in output.lower():
                            print("Settings diagnostic", label.decode())
    finally:
        run("docker", "rm", ident, timeout=10)
    print("Isolated settings manager answered with a private scratch store")


@contextmanager
def refused(*errors):
    try:
        yield
    except errors:
        return
    raise AssertionError("Expected settings refusal")


def exercise(host, tasks, release_root, image, gateway):
    root = host / "front"
    excluded = (host / "engine", host / "inputs", tasks, release_root)
    args = root, excluded, image, gateway
    directory = root / "config"
    root.mkdir(mode=0o700)
    with refused(FileNotFoundError), settings.checked(*args, FIRST):
        raise AssertionError
    assert not directory.exists()
    directory.mkdir(mode=0o700)
    os.chown(directory, store.OWNER, store.OWNER)
    with refused(ValueError), settings.checked(*args, FIRST):
        raise AssertionError
    assert not os.listdir(directory)
    with host_control.locked(), refused(host_control.Refused):
        settings.provision(*args, FIRST)

    print("Cold provisioning the isolated settings engine with no Gateway")
    settings.provision(*args, FIRST)
    entry = directory / store.ENTRY
    assert os.listdir(directory) == [store.ENTRY]
    original = entry.read_bytes()
    receipt = store.verify(*args, FIRST)
    with settings.checked(*args, FIRST) as ident:
        assert run("docker", "exec", ident, "id", "-G") == "10009"
        assert run("docker", "port", ident) == ""
        assert run("docker", "exec", ident, "stat", "-c", "%u:%g:%a", "/opt/front/engine.yaml") == "0:0:444"
        run("docker", "exec", ident, "/usr/bin/python3", "-IBS", "-c", """
import errno
import os
try:
    os.open("/var/lib/front/config/gateway.yaml", os.O_WRONLY)
except OSError as error:
    assert error.errno == errno.EROFS
else:
    raise AssertionError
""")
        with refused(RuntimeError):
            engine.call(ident, "set", value=UPDATED, flush=True)
        assert entry.read_bytes() == original and engine.raw(ident) == FIRST
        # A memory-only update succeeds even on a read-only fs. Never trust disk alone.
        engine.call(ident, "set", value=UPDATED, flush=False)
        assert engine.raw(ident) == UPDATED and entry.read_bytes() == original
        with refused(ValueError):
            settings.confirm(*args, FIRST, ident)
        engine.call(ident, "set", value=FIRST, flush=False)

    settings.provision(*args, UPDATED, previous=FIRST)
    assert store.verify(*args, UPDATED)["store"] == receipt["store"]
    backup, = root.glob("backup-*")
    assert (backup / store.ENTRY).read_bytes() == original
    assert (backup / store.RECEIPT).read_bytes() == store.encode(receipt)
    with settings.checked(*args, UPDATED) as ident:
        assert engine.raw(ident) == UPDATED
    with refused(ValueError):
        store.verify(*args, FIRST)
    print("Read-only cold restart retained the update. Memory-only drift and stale approval refused")

    holder = run("docker", "create", "--network=none", "--pull=never",
                 "--mount", f"type=bind,source={root},target=/held,readonly", image)
    try:
        with refused(ValueError), settings.checked(*args, UPDATED):
            raise AssertionError
    finally:
        run("docker", "rm", holder)
    saved = host / "old-config"
    directory.rename(saved)
    directory.mkdir(mode=0o700)
    os.chown(directory, store.OWNER, store.OWNER)
    with refused(ValueError), settings.checked(*args, UPDATED):
        raise AssertionError
    assert not os.listdir(directory)
    entry.write_bytes((saved / store.ENTRY).read_bytes())
    os.chown(entry, store.OWNER, store.OWNER)
    with refused(ValueError), settings.checked(*args, UPDATED):
        raise AssertionError
    print("Ancestor holder, reset and byte-identical replacement store refused")
