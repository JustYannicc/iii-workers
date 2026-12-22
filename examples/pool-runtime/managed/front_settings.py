"""Offline operations only. No Gateway, port publication or active pool task."""
from contextlib import contextmanager
import os
import re
import secrets

from managed import front_engine, front_store as store, host_control
from managed.front_store import encode, require, validate


@contextmanager
def stopped():
    with host_control.locked() as (directory, record):
        require(record and record["state"] == "stopped")
        host_control.require_empty_host()
        yield directory, record


def confirm(root, excluded, image, gateway, value, ident):
    """Check physical evidence on both sides of a read from the original engine."""
    receipt = store.verify(root, excluded, image, gateway, value)
    front_engine.inspect_engine(ident, image, root / "config", False, "running")
    require(encode(front_engine.raw(ident)) == encode(value))
    require(receipt == store.verify(root, excluded, image, gateway, value))
    return receipt


@contextmanager
def checked(root, excluded, image, gateway, value):
    with stopped() as control:
        store.verify(root, excluded, image, gateway, value)
        with front_engine.engine(control, root / "config", image) as ident:
            confirm(root, excluded, image, gateway, value, ident)
            yield ident
            confirm(root, excluded, image, gateway, value, ident)


def provision(root, excluded, image, gateway, value, *, previous=None):
    """Require a new empty store, or a verified prior approval for an explicit update."""
    validate(value)
    require(re.fullmatch(store.PIN, image) and re.fullmatch(store.PIN, gateway))
    with stopped() as control:
        directory = store.directory(root, excluded)
        front_engine.isolated(root)
        if previous is None:
            require(os.listdir(root) == ["config"] and not os.listdir(directory))
            store_id = secrets.token_hex(16)
        else:
            receipt = store.verify(root, excluded, image, gateway, previous)
            with front_engine.engine(control, directory, image) as ident:
                confirm(root, excluded, image, gateway, previous, ident)
            store.backup(root, receipt)
            store_id = receipt["store"]

        # An interrupted operation stays visibly incomplete, even before the first write.
        pending = root / "maintenance"
        store.save(pending, encode({"store": store_id, "value": store.digest(encode(value))}))
        with front_engine.engine(control, directory, image, writable=True) as ident:
            front_engine.call(ident, "register", name="Gateway", description="Managed Gateway settings",
                              schema={"type": "object", "const": value}, initial_value=value)
            front_engine.call(ident, "set", value=value, flush=True)
            require(encode(front_engine.raw(ident)) == encode(value))

        store.finish_writes(directory)
        evidence = store.snapshot(root, excluded, image, gateway, value)
        store.sync(directory / store.ENTRY)
        store.sync(directory)
        with front_engine.engine(control, directory, image) as ident:
            require(encode(front_engine.raw(ident)) == encode(value))
        require(evidence == store.snapshot(root, excluded, image, gateway, value))
        store.seal(root, evidence, store_id)
        pending.unlink()
        store.sync(root)
        store.verify(root, excluded, image, gateway, value)
