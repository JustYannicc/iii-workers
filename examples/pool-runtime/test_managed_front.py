"""Exercise approval and readback failures without Docker or a Gateway."""
from contextlib import nullcontext
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from managed import front_engine as engine, front_settings as settings, front_store as store, host_control

IMAGE = "example.invalid/front@sha256:" + "1" * 64
GATEWAY = "example.invalid/gateway@sha256:" + "2" * 64
VALUE = {**store.FIXED, "requestSeconds": 15, "connectSeconds": 10,
         "streamIdleSeconds": 120, "streamTotalMinutes": 25}


class FrontSettings(unittest.TestCase):
    def test_uncertain_docker_operation_leaves_the_host_blocked(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(host_control, "ADMIN", os.geteuid()), \
             patch.object(host_control, "ROOT", Path(tmp).resolve() / "control"), \
             patch.object(host_control, "require_empty_host"), patch.object(engine, "isolated"), \
             patch.object(engine, "inspect_engine"), patch.object(engine, "wait_manager"):
            with host_control.running("managed-" + "a" * 24) as run:
                run.stopped()
            for failure in ("create", "rm"):
                def docker(command, *args, **kwargs):
                    if command == failure:
                        raise TimeoutError
                    return {"create": "a" * 64, "inspect": "false"}.get(command, "")
                with self.subTest(failure=failure), patch.object(engine, "docker", side_effect=docker), \
                     self.assertRaises(TimeoutError), settings.stopped() as control, \
                     engine.engine(control, Path(tmp) / "config", IMAGE, writable=True):
                    pass
                with self.assertRaises(host_control.Refused), host_control.running("managed-" + "b" * 24):
                    self.fail("an uncertain maintenance engine must block an ordinary start")
                with host_control.locked() as (_, record):
                    self.assertEqual(record["state"], "blocked")
                    self.assertEqual(record["runSequence"], 1)
                host_control.acknowledge(record["project"])

    def test_complete_explicit_value_only(self):
        for invalid in (None, {}, [], {"listen": "0.0.0.0:8317"}, {**VALUE, "unknown": 1}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                store.validate(invalid)
        for key in VALUE:
            with self.subTest(missing=key), self.assertRaises(ValueError):
                store.validate({k: v for k, v in VALUE.items() if k != key})
        for field, bad in (("listen", "127.0.0.1:8317"), ("listen", ""), ("listen", "0.0.0.0:8318"),
                           ("listen", "${LISTEN}"), ("timeZone", "${ZONE}"), ("caps", [{}]),
                           ("instances", [{}]), ("balance", {}), ("capacityPaceHours", 3.0)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                store.validate({**VALUE, field: bad})
        for key, maximum in store.LIMITS.items():
            for bad in (False, True, 0, maximum + 1, "1", None, 1.5):
                with self.subTest(key=key, bad=bad), self.assertRaises(ValueError):
                    store.validate({**VALUE, key: bad})
            for accepted in (1, maximum):
                store.validate({**VALUE, key: accepted})

    def test_offline_inventory_refuses_a_live_bind_after_its_source_moves(self):
        ident = "a" * 64
        with tempfile.TemporaryDirectory() as tmp, patch.object(host_control, "require_empty_host"), \
             patch.object(engine, "inventory", return_value=[ident]), patch.object(engine, "docker") as docker:
            root = Path(tmp).resolve() / "front"
            root.mkdir()
            source = root.parent / "other"
            source.mkdir()
            mount = {"Type": "bind", "Source": str(source)}
            source.rename(root / "config")
            source.mkdir()
            for status in ("running", "paused", "restarting"):
                docker.return_value = json.dumps([ident, {}, [mount], status])[1:-1]
                with self.subTest(status=status), self.assertRaises(ValueError):
                    engine.isolated(root)
            docker.return_value = json.dumps([ident, {}, [mount], "exited"])[1:-1]
            engine.isolated(root)
            mount["Source"] = str(root.parent)
            docker.return_value = json.dumps([ident, {}, [mount], "created"])[1:-1]
            with self.assertRaises(ValueError):
                engine.isolated(root)

    def test_mount_must_match_in_both_modes(self):
        directory = Path("/example/config")
        for writable in (True, False):
            mount = {"Type": "bind", "Source": str(directory), "Destination": engine.TARGET,
                     "RW": writable, "Propagation": "rprivate"}
            engine.inspect_store({"Mounts": [mount]}, directory, writable)
            for key, value in (("Type", "volume"), ("Source", "/example"), ("Destination", "/other"),
                               ("RW", not writable), ("Propagation", "rshared")):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    engine.inspect_store({"Mounts": [{**mount, key: value}]}, directory, writable)
            with self.assertRaises(ValueError):
                engine.inspect_store({"Mounts": [mount, mount]}, directory, writable)

    def test_only_the_new_engine_entry_leaves_the_stopped_store(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            automatic = directory / "iii-observability.yaml"
            automatic.touch()
            (directory / store.ENTRY).touch()
            (directory / "other.yaml").touch()
            with patch.object(store, "read", side_effect=ValueError()), self.assertRaises(ValueError):
                store.finish_writes(directory)
            self.assertTrue(automatic.exists())
            with patch.object(store, "read") as read:
                store.finish_writes(directory)
                read.assert_called_once_with(automatic, store.OWNER)
            self.assertEqual(set(directory.iterdir()), {directory / store.ENTRY, directory / "other.yaml"})

    def test_no_receipt_after_partial_write_or_bad_cold_read(self):
        for failure in ("write", "raw", "cold", "removed"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                directory = root / "config"
                directory.mkdir()
                with patch.object(settings, "stopped", return_value=nullcontext()), \
                     patch.object(store, "directory", return_value=directory), \
                     patch.object(engine, "isolated"), \
                     patch.object(engine, "engine", side_effect=[nullcontext("write"), nullcontext("cold")]), \
                     patch.object(engine, "call") as call, patch.object(engine, "raw") as raw, \
                     patch.object(store, "snapshot", side_effect=[{"file": "a"}, {"file": "b"}]):
                    def write(*args, **kwargs):
                        (directory / store.ENTRY).write_bytes(b"partial")
                        if failure == "write":
                            raise OSError
                    call.side_effect = write
                    raw.side_effect = [TimeoutError() if failure == "raw" else VALUE,
                                       None if failure == "cold" else VALUE]
                    with self.assertRaises((ValueError, OSError)):
                        settings.provision(root, (), IMAGE, GATEWAY, VALUE)
                    self.assertTrue((root / "maintenance").exists())
                    self.assertFalse((root / store.RECEIPT).exists())

    def test_receipt_must_match_every_field_and_survive_the_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "config").mkdir()
            args = root, (), IMAGE, GATEWAY, VALUE
            with patch.object(store, "snapshot", return_value={"version": 1, "endpoint": store.ENDPOINT}), \
                 patch.object(store, "read") as read:
                good = {"version": 1, "endpoint": store.ENDPOINT, "store": "f" * 32}
                read.return_value = store.encode(good), None
                self.assertEqual(store.verify(*args), good)
                for invalid in ({**good, "version": True}, {**good, "endpoint": "wrong"},
                                {**good, "extra": 1}, {**good, "store": ""}):
                    read.return_value = store.encode(invalid), None
                    with self.assertRaises(ValueError):
                        store.verify(*args)
                read.return_value = b'{"version":1,' + store.encode(good)[1:], None
                with self.assertRaises(ValueError):
                    store.verify(*args)
                read.return_value = store.encode(good), None
                (root / "maintenance").touch()
                with self.assertRaises(ValueError):
                    store.verify(*args)
            with patch.object(store, "verify", side_effect=[good, ValueError()]), \
                 patch.object(engine, "inspect_engine"), patch.object(engine, "raw", return_value=VALUE), \
                 self.assertRaises(ValueError):
                settings.confirm(*args, "cold")
