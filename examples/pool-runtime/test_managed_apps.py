"""Check managed application staging without building or running containers."""
import json
from pathlib import Path
import struct
import tempfile
import unittest

from managed import app_release, check_runtime
from unittest.mock import patch


class ManagedApplicationStaging(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.root = Path()
        self.workers = Path()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.workers = self.root / "workers"
        self.workers.mkdir()

    def worker(self, name, *, ui=True):
        build = self.workers / name / "build"
        (build / "dist").mkdir(parents=True)
        (build / "package.json").write_text(json.dumps({
            "name": name,
            "private": True,
            "type": "module",
            "version": "0.0.1",
        }))
        (build / "iii.worker.yaml").write_text(f"name: {name}\n")
        markers = " ".join(app_release.SURFACES[name])
        panel = ' data-gateway-team":"tools" Weekly tool usage' if name == "gateway" else ""
        (build / "dist/index.js").write_text(f"runMain {markers}{panel}\n")
        if name == "gateway" and ui:
            (build / "ui/dist").mkdir(parents=True)
            for page in app_release.PAGES:
                (build / "ui/dist" / page).write_text('gateway page data-gateway-team":"tools" Weekly tool usage')
            (build / "ui/dist/styles.css").write_text("gateway styles")
        return build

    def proxy_inputs(self, *, snapshot=True):
        inputs = self.root / "proxy-inputs"
        inputs.mkdir()
        for name in ("pool-proxy", "restrict"):
            data = bytearray(64)
            data[:4] = b"\x7fELF"
            data[4] = 2
            data[5] = 1
            struct.pack_into("<H", data, 16, 2)
            struct.pack_into("<H", data, 18, 183)
            if name == "pool-proxy" and snapshot:
                data.extend(b"POOL_PROXY_SNAPSHOT")
            (inputs / name).write_bytes(data)
        (inputs / "CLIProxyAPI-LICENSE").write_text("Synthetic license\n")
        (inputs / "DEPENDENCY-NOTICES.txt").write_text("Synthetic notices\n")
        return inputs

    def check_common_runtime(self, context, dockerfile):
        self.assertEqual((context / "check_runtime.py").read_bytes(), Path(check_runtime.__file__).read_bytes())
        self.assertIn("/usr/bin/python3 -IBS /check_runtime.py", dockerfile)

    def test_missing_library_named_before_node_start(self):
        for library in ("libatomic.so.1", "libstdc++.so.6", "libgcc_s.so.1"):
            def load(name):
                if name == library:
                    raise OSError("private loader output")
            with self.subTest(library=library), patch("platform.machine", return_value="aarch64"), \
                    patch.object(check_runtime.sys, "version_info", (3, 12)), \
                    patch("ctypes.CDLL", side_effect=load), patch("subprocess.check_output") as node:
                with self.assertRaises(SystemExit) as error:
                    check_runtime.check_runtime()
                self.assertIn(library, str(error.exception))
                self.assertNotIn("private", str(error.exception))
                node.assert_not_called()

    def test_workers_stage_with_single_runtime_arg_and_gateway_ui(self):
        for name in sorted(app_release.WORKERS):
            with self.subTest(worker=name):
                self.worker(name)
                context = self.root / (name + "-image")
                app_release.stage_worker(context, self.workers, name)
                dockerfile = (context / "Dockerfile").read_text()
                self.assertIn("FROM ${RUNTIME}", dockerfile)
                self.check_common_runtime(context, dockerfile)
                self.assertNotIn("${{RUNTIME}}", dockerfile)
                self.assertIn('chown root:root "$dir"; chmod 0755 "$dir"', dockerfile)
                self.assertEqual((context / "dist/index.js").read_bytes(),
                                 (self.workers / name / "build/dist/index.js").read_bytes())
                if name == "gateway":
                    for page in ("page.js", "pool.js"):
                        self.assertIn('data-gateway-team":"tools"', (context / "ui/dist" / page).read_text())
                        self.assertIn(f"ui/dist/{page} ./ui/dist/{page}", dockerfile)
                    self.assertEqual((context / "ui/dist/styles.css").read_text(), "gateway styles")
                    self.assertIn("ui/dist/styles.css", dockerfile)
                if name == "pools":
                    self.assertTrue((context / "run_socket.py").is_file())
                    self.assertTrue((context / "socket_access.py").is_file())

    def test_gateway_requires_both_ui_assets_before_creating_context(self):
        self.worker("gateway", ui=False)
        context = self.root / "gateway-image"
        with self.assertRaises((OSError, ValueError)):
            app_release.stage_worker(context, self.workers, "gateway")
        self.assertFalse(context.exists())

    def test_watch_requires_the_delivery_failure_health_marker(self):
        build = self.worker("watch")
        bundle = build / "dist/index.js"
        bundle.write_bytes(bundle.read_bytes().replace(b"deliveryFailed", b""))
        context = self.root / "watch-image"
        with self.assertRaises(ValueError):
            app_release.stage_worker(context, self.workers, "watch")
        self.assertFalse(context.exists())

    def test_proxy_stages_only_supported_inputs_and_uses_socket_entry(self):
        inputs = self.proxy_inputs()
        context = self.root / "proxy-image"
        app_release.stage_proxy(context, inputs)
        dockerfile = (context / "Dockerfile").read_text()
        self.assertIn("FROM ${RUNTIME}", dockerfile)
        self.assertNotIn("${{RUNTIME}}", dockerfile)
        self.check_common_runtime(context, dockerfile)
        self.assertNotIn("start-proxy.sh", dockerfile)
        self.assertIn('ENTRYPOINT ["/usr/bin/python3", "-IBS", "/opt/pool/run_socket.py", "proxy"]', dockerfile)
        self.assertIn("POOL_PROXY_SNAPSHOT", (context / "pool-proxy").read_bytes().decode("latin-1"))
        self.assertFalse((context / "start-proxy.sh").exists())
        self.assertTrue((context / "run_socket.py").is_file())
        self.assertIn("chown root:root \"$dir\"", dockerfile)
        self.assertIn("chmod 0700 /run/pool/in", dockerfile)

    def test_proxy_requires_snapshot_support_and_rejects_extra_inputs(self):
        inputs = self.proxy_inputs(snapshot=False)
        context = self.root / "unsupported-proxy"
        with self.assertRaises(ValueError):
            app_release.stage_proxy(context, inputs)
        self.assertFalse(context.exists())

        (inputs / "start-proxy.sh").write_text("unexpected input\n")
        with self.assertRaises(ValueError):
            app_release.stage_proxy(context, inputs)
        self.assertFalse(context.exists())


if __name__ == "__main__":
    unittest.main()
