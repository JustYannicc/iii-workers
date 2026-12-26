"""Check task isolation without starting services or requiring elevated privileges."""
from contextlib import redirect_stderr
from copy import deepcopy
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlunsplit

from managed import docker_task as docker
from managed import task_files as files

IMAGE = "example@sha256:" + "a" * 64


class TaskFiles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.inputs = self.root / "inputs"
        self.inputs.mkdir(mode=0o700)
        self.task = self.root / "task"
        for name in {"writer.dsn", *(n for row in files.INPUTS.values() for n in row.values())}:
            path = self.inputs / name
            if name == "vault.key":
                path.write_bytes(b"a" * 64)
            elif name.endswith(".dsn"):
                authority = f"pool_{path.stem}@127.0.0.1"
                path.write_text(urlunsplit(("postgresql", authority, "/managed", "", "")))
            else:
                path.write_bytes(b"synthetic")
            path.chmod(0o600)
        (self.inputs / "access.json").write_text('{"databaseUrl":"private-address"}')
        (self.inputs / "watch.json").write_text('{"policy":{"zone":"UTC"}}')
        self.base = self.root / "base.json"
        env = patch.dict(os.environ, POOLS_IMAGE=IMAGE)
        env.start()
        self.addCleanup(env.stop)
        self.driver = docker.DockerTask(self.base, self.inputs, self.task, "example", 90000)

    def prepare(self, task=None):
        with patch("os.fchown"), patch("os.chown"):
            return files.prepare(self.inputs, task or self.task, "example", 90000)

    def test_separate_private_inputs_and_replacement(self):
        services = self.prepare()
        self.assert_workers_redacted(services)
        self.assertNotIn("gateway", services)
        self.assertNotIn("private-address", (self.task / "task.json").read_text())
        self.assertEqual((self.task / "access.dsn").read_text(), "private-address")
        self.assertEqual((self.task / "writer.dsn").read_bytes(), (self.task / "pools.dsn").read_bytes())
        for role in files.WORKERS:
            self.assertEqual((self.task / (role + "-owner")).read_bytes(), (self.task / "owner").read_bytes())
        for name in ("admin.key", "owner", "proxy.key"):
            path = self.task / ("pools-" + name)
            self.assertEqual(path.stat().st_mode & 0o777, 0o400)
        for peer, filename in (("proxy", "proxy.key"), ("engine", "admin.key")):
            self.assertEqual((self.task / (peer + "-" + filename)).read_bytes(),
                             (self.task / ("pools-" + filename)).read_bytes())
        with self.assertRaises(FileExistsError):
            self.prepare()
        self.prepare(self.root / "next")
        for name in ("owner", "pools-admin.key", "proxy-proxy.key"):
            self.assertNotEqual((self.task / name).read_bytes(), (self.root / "next" / name).read_bytes())

    def assert_workers_redacted(self, services):
        key = "III_EFFECT_FAILURE_WIRE_MODE"
        self.assertEqual({role: service["environment"][key] for role, service in services.items()
                          if key in service.get("environment", {})}, {
                              "pools": "redacted", "access": "redacted", "ledger": "redacted", "watch": "redacted",
                          })

    def test_watch_mode_required_in_generated_and_rendered_environments_before_setup(self):
        key = "III_EFFECT_FAILURE_WIRE_MODE"
        original = self.prepare()
        for value in (None, "", "legacy", "private-input"):
            for source in ("generated", "rendered", "both"):
                generated, rendered = deepcopy(original), deepcopy(original)
                for name, services in (("generated", generated), ("rendered", rendered)):
                    if source in (name, "both"):
                        env = services["watch"]["environment"]
                        if value is None:
                            env.pop(key)
                        else:
                            env[key] = value
                output = StringIO()
                with self.subTest(source=source, value=value), patch.object(docker, "prepare", return_value=generated), \
                        patch.object(docker, "validate_report_zone"), patch.object(self.driver, "setup") as setup, \
                        patch.object(self.driver, "dc", return_value=json.dumps({"services": rendered}).encode()), \
                        redirect_stderr(output), self.assertRaises(ValueError):
                    self.driver.preflight()
                self.assertEqual(output.getvalue(), "Preflight failed checking Watch: "
                                 "III_EFFECT_FAILURE_WIRE_MODE must be redacted.\n")
                self.assertEqual(self.driver.failure_service, "watch")
                self.assertEqual(self.driver.failure_cause, "service_layout_invalid")
                setup.assert_not_called()
                self.assertFalse(self.driver.created)

    def test_worker_mode_required_in_generated_and_rendered_environments_before_setup(self):
        key = "III_EFFECT_FAILURE_WIRE_MODE"
        original = self.prepare()
        for role in ("pools", "access", "ledger", "watch"):
            for value in (None, "", "legacy", "private-input"):
                for source in ("generated", "rendered", "both"):
                    generated, rendered = deepcopy(original), deepcopy(original)
                    for name, services in (("generated", generated), ("rendered", rendered)):
                        if source in (name, "both"):
                            env = services[role]["environment"]
                            if value is None:
                                env.pop(key)
                            else:
                                env[key] = value
                    output = StringIO()
                    self.driver.staged = generated
                    with self.subTest(role=role, source=source, value=value), \
                            patch.object(docker, "validate_report_zone"), patch.object(self.driver, "setup") as setup, \
                            patch.object(self.driver, "dc", return_value=json.dumps({"services": rendered}).encode()), \
                            redirect_stderr(output), self.assertRaises(ValueError):
                        self.driver.preflight()
                    self.assertEqual(output.getvalue(), f"Preflight failed checking {role.title()}: "
                                     "III_EFFECT_FAILURE_WIRE_MODE must be redacted.\n")
                    self.assertEqual(self.driver.failure_service, role)
                    self.assertEqual(self.driver.failure_cause, "service_layout_invalid")
                    setup.assert_not_called()
                    self.assertFalse(self.driver.created)

    def test_child_modes_are_generated_for_the_installed_backend_only(self):
        for backend in ("keeper", "onepassword"):
            with patch("os.fchown"), patch("os.chown"):
                services = files.prepare(self.inputs, self.root / backend, "example", 90000, backend=backend)
            env = services["engine"]["environment"]
            self.assertEqual(env.get("POOL_EVENTS_FAILURE_MODE"), "redacted")
            self.assertEqual(env.get("POOL_ONEPASSWORD_FAILURE_MODE"),
                             "redacted" if backend == "onepassword" else None)
            self.assert_workers_redacted(services)

    def test_engine_wide_mode_and_unselected_backend_input_are_refused(self):
        for key in ("POOL_ONEPASSWORD_FAILURE_MODE", "III_EFFECT_FAILURE_WIRE_MODE"):
            services = {"engine": {"environment": {"POOL_EVENTS_FAILURE_MODE": "redacted", key: "redacted"}}}
            with self.subTest(key=key), self.assertRaises(files.FailureModeError):
                files.check_children(services, "keeper")

    def test_bad_child_mode_in_either_environment_names_the_worker_before_setup(self):
        original = self.prepare()
        self.driver.release_backend = "onepassword"
        original["pools"]["environment"]["POOL_SECRETS_BACKEND"] = "onepassword"
        original["engine"]["environment"].update(POOL_EVENTS_FAILURE_MODE="redacted",
                                                  POOL_ONEPASSWORD_FAILURE_MODE="redacted")
        for name in ("Events", "OnePassword"):
            key = "POOL_" + name.upper() + "_FAILURE_MODE"
            for value in (None, "", "legacy", "private-input"):
                for source in ("generated", "rendered", "both"):
                    generated, rendered = deepcopy(original), deepcopy(original)
                    for where, services in (("generated", generated), ("rendered", rendered)):
                        if source in (where, "both"):
                            env = services["engine"]["environment"]
                            if value is None:
                                del env[key]
                            else:
                                env[key] = value
                    self.driver.staged = generated
                    output = StringIO()
                    with self.subTest(name=name, value=value, source=source), redirect_stderr(output), \
                            patch.object(docker, "validate_report_zone"), patch.object(self.driver, "setup") as setup, \
                            patch.object(self.driver, "dc", return_value=json.dumps({"services": rendered}).encode()), \
                            self.assertRaises(files.FailureModeError):
                        self.driver.preflight()
                    self.assertEqual(output.getvalue(), f"Preflight failed checking {name}: "
                                     "III_EFFECT_FAILURE_WIRE_MODE must be redacted.\n")
                    self.assertEqual(self.driver.failure_service, "engine")
                    self.assertEqual(self.driver.failure_cause, "service_layout_invalid")
                    setup.assert_not_called()
                    self.assertFalse(self.driver.created)

    def test_database_pause_is_base_configured_and_pinned(self):
        services = self.prepare()
        self.assertNotIn("POOL_DB_PAUSE_MS", services["pools"]["environment"])
        for value in ("0", "10000"):
            with self.subTest(value=value):
                files.check_pause_setting({"pools": {"environment": {"POOL_DB_PAUSE_MS": value}}})
        for role, value in (("pools", "1000"), ("pools", "010000"), ("engine", "0")):
            with self.subTest(role=role, value=value), self.assertRaises(ValueError):
                files.check_pause_setting({role: {"environment": {"POOL_DB_PAUSE_MS": value}}})
        files.check_pause_setting({"pools": {"environment": {
            "POOL_DB_PAUSE_MS": "0", "POOL_LEASE_MS": "60000",
        }}})
        with self.assertRaises(ValueError):
            files.check_pause_setting({"pools": {"environment": {
                "POOL_DB_PAUSE_MS": "10000", "POOL_LEASE_MS": "60000",
            }}})

    def test_observer_sees_only_the_readonly_health_directory(self):
        services = self.prepare()
        readers = json.loads((self.task / "observers.json").read_bytes())["services"]
        self.assertEqual({
            role: service["environment"]["POOLS_OPERATOR_HEALTH"]
            for role, service in services.items() if "POOLS_OPERATOR_HEALTH" in service["environment"]
        }, {"pools": "/run/pool/state/operator.json"})
        for role, name in (("pools", "POOL_AUDIT_HEALTH"), ("watch", "POOL_WATCH_HEALTH")):
            service = services[role]
            directory = self.task / (role + "-health")
            self.assertEqual(Path(service["environment"][name]).parent, Path(files.STATE))
            self.assertFalse(any(directory.iterdir()))
            self.assertIn(files.bind(directory, files.STATE, False), service["volumes"])
            self.assertEqual(readers[role + "-observer"]["volumes"], [files.bind(directory, "/health")])

    def test_different_database_is_refused_before_start(self):
        (self.inputs / "watch.dsn").write_text("postgresql://pool_watch@127.0.0.1/other")
        with self.assertRaises(ValueError):
            self.prepare()

    def test_proxy_key_format_precedes_service_start(self):
        for index, key in enumerate((b"a" * 64 + b"\n", b"f" * 63, b"A" * 64, b"g" * 64)):
            self.driver.task = self.root / f"invalid-key-{index}"
            (self.inputs / "vault.key").write_bytes(key)
            output = StringIO()
            with self.assertRaises(files.VaultKeyError), redirect_stderr(output):
                self.driver.preflight()
            self.assertEqual(output.getvalue(),
                             "Preflight failed checking vault.key. Supply 64 lowercase hex digits with no newline.\n")
            self.assertFalse(self.driver.created)

    def test_bad_inputs_never_start_a_service(self):
        for name in ("writer.dsn", "accounts.json", "watch-alias.key", "routing.key", "vault.key"):
            path = self.inputs / name
            path.chmod(0o640)
            with self.assertRaises(ValueError):
                self.prepare(self.root / ("task-" + name))
            path.chmod(0o600)
        (self.inputs / "vault.key").unlink()
        (self.inputs / "vault.key").symlink_to(self.inputs / "routing.key")
        with self.assertRaises(OSError):
            self.prepare()

    def test_no_readiness_on_early_connections(self):
        self.driver.backend = "backend"
        members = self.driver.expected().union(files.WORKERS)
        status = {"function_id": "watch::status", "worker_name": "watch"}
        # Redacted serve pins this id in packages/iii-effect/tests/view.test.ts.
        detail = {"function_id": "watch::failure-detail", "worker_name": "watch"}
        functions = {"functions": [status, detail]}
        for state, registered, ready in (
            ("waiting", functions, False), ("disabled", functions, False),
            ("unavailable", functions, False), ("ready", {}, False),
            ("ready", {"functions": [detail]}, False),
            ("ready", {"functions": [detail, {**status, "worker_name": "other"}]}, False),
            ("ready", functions, True),
        ):
            with patch.object(self.driver, "workers", return_value=members), \
                    patch.object(self.driver, "status", return_value={"state": state}), \
                    patch.object(self.driver, "call", return_value=registered) as call:
                self.assertEqual(self.driver.registered(), ready)
                if state == "ready":
                    call.assert_called_once_with("engine::functions::list", "include_internal=true", "prefix=watch::")

    def test_watch_redaction_is_confirmed_once_before_serving(self):
        self.driver.backend = "backend"
        members = self.driver.expected().union(files.WORKERS)
        status = {"function_id": "watch::status", "worker_name": "watch"}
        detail = {"function_id": "watch::failure-detail", "worker_name": "watch"}
        output = StringIO()
        with patch.object(self.driver, "workers", return_value=members), redirect_stderr(output), \
                patch.object(self.driver, "status", return_value={"state": "ready"}), \
                patch.object(self.driver, "call") as listing:
            for rows in ([status], [status, {**detail, "worker_name": "other"}], [status]):
                listing.return_value = {"functions": rows}
                self.assertFalse(self.driver.registered())
                self.assertEqual(self.driver.failure_service, "watch")
                self.assertEqual(self.driver.failure_cause, "registration_missing")
            self.assertEqual(output.getvalue(), "Watch redacted failure format unconfirmed. "
                             "Waiting for watch::failure-detail.\n")
            listing.return_value = {"functions": [status, detail]}
            self.assertTrue(self.driver.registered())
            listing.return_value = {"functions": [status]}
            self.assertTrue(self.driver.registered())
            self.assertTrue(self.driver.serving_registered())
            listing.return_value = {"functions": [detail]}
            self.assertFalse(self.driver.registered())
            self.assertFalse(self.driver.serving_registered())

    def test_internal_status_listing_uses_the_pinned_cli_flags(self):
        self.driver.started["engine"] = "unit"
        self.driver.backend = "backend"
        members = self.driver.expected().union(files.WORKERS)
        with patch.object(self.driver, "workers", return_value=members), \
                patch.object(self.driver, "status", return_value={"state": "ready"}), \
                patch.object(self.driver, "docker", return_value=b'{"functions":[]}') as run:
            self.assertFalse(self.driver.registered())
            run.assert_called_once_with("exec", "unit", "iii", "--no-update-check",
                                        "call", "engine::functions::list", "include_internal=true",
                                        "prefix=watch::", "--engine", files.MANAGER, "--no-follow")

    def test_installed_admission_refuses_an_unverified_trace_policy(self):
        self.driver.trace_policy = object()
        self.driver.backend = "keeper"
        roles = ("pools", "access", "ledger", "events", "events-recorder")
        rows = [{"function_id": identity, "worker_name": role} for role in roles for identity in (
            "events::on-log" if role == "events-recorder" else role + "::status", role + "::failure-detail")]
        output = StringIO()
        with patch.object(self.driver, "registered", return_value=True), \
                patch.object(self.driver, "call", side_effect=[{"functions": rows}, {"private": "hidden"}]), \
                redirect_stderr(output), self.assertRaises(ValueError):
            self.driver.startup_registered()
        self.assertEqual((self.driver.failure_cause, self.driver.failure_service), ("readiness_failed", "engine"))
        self.assertNotIn("hidden", output.getvalue())
        self.assertFalse((self.driver.task / "ready").exists())

    def test_startup_retries_partial_or_misowned_results_in_one_batch(self):
        self.driver.backend = "onepassword"
        roles = ("pools", "access", "ledger", "events", "events-recorder", "onepassword")
        rows = [{"function_id": identity, "worker_name": role} for role in roles for identity in (
            "events::on-log" if role == "events-recorder" else role + "::status", role + "::failure-detail")]
        output = StringIO()
        with patch.object(self.driver, "registered", return_value=True), \
                patch.object(self.driver, "call") as listing, redirect_stderr(output):
            for role in roles:
                for missing in (row["function_id"] for row in rows if row["worker_name"] == role):
                    rest = [row for row in rows if row["function_id"] != missing]
                    for supplied in (rest, [*rest, {"function_id": missing, "worker_name": "other"}]):
                        self.driver.clear_failure()
                        listing.return_value = {"functions": supplied}
                        self.assertFalse(self.driver.startup_registered())
                        self.assertEqual(self.driver.failure_service, role if role in files.WORKERS else "engine")
                        self.assertEqual(self.driver.failure_cause, "registration_missing")
                self.assertEqual(output.getvalue().lower().count(role + " redacted failure format unconfirmed"), 1)
                self.assertIn(role + "::failure-detail", output.getvalue())
            self.driver.clear_failure()
            listing.reset_mock()
            listing.return_value = {"functions": rows}
            self.assertTrue(self.driver.startup_registered())
            listing.assert_called_once_with("engine::functions::list", "--json",
                                            json.dumps({"include_internal": True, "workers": roles}))

            self.driver.backend = "keeper"
            listing.return_value = {"functions": [row for row in rows if row["worker_name"] != "onepassword"]}
            self.assertTrue(self.driver.startup_registered())
            self.assertNotIn("onepassword", listing.call_args.args[-1])

    def test_term_interrupts_a_slow_probe_and_preserves_stop_budgets(self):
        stopping = threading.Event()
        timer = threading.Timer(0.1, stopping.set)
        timer.start()
        start = time.monotonic()
        try:
            with self.assertRaises((subprocess.TimeoutExpired, TimeoutError)):
                docker.command(sys.executable, "-IBS", "-c", "import time; time.sleep(12)",
                               timeout=10, stopping=stopping)
        finally:
            timer.join()
        self.assertLess(time.monotonic() - start, 5)
        for role, seconds in (("watch", 10), ("pools", 96), ("access", 2), ("engine", 8)):
            self.driver.started[role] = "unit"
            with patch.object(self.driver, "docker", side_effect=[b"unit", b"exited 0 false"]) as run:
                self.assertTrue(self.driver.stop(role, seconds, time.monotonic() + 119))
                self.assertEqual(run.call_args_list[0].args, ("stop", "--time", str(seconds), "unit"))

    def test_a_second_interrupt_in_the_terminal_does_not_reach_docker(self):
        output = docker.command(sys.executable, "-IBS", "-c", "import os; print(os.getsid(0) == os.getpid())")
        self.assertEqual(output, b"True")

    def test_stop_inspects_exit_and_reports_forced_stop(self):
        self.driver.started["watch"] = "unit"
        with patch.object(self.driver, "docker", side_effect=[b"unit", b"exited 137 false"]):
            self.assertFalse(self.driver.stop("watch", 10, float("inf")))
        with patch.object(self.driver, "docker", side_effect=[subprocess.TimeoutExpired("stop", 1), b""]) as run:
            self.assertFalse(self.driver.stop("watch", 10, float("inf")))
            self.assertEqual(run.call_args.args, ("kill", "unit"))

    def test_foreground_supervisor_reports_the_writer_code_once_even_after_kill(self):
        self.driver.started["pools"] = "writer"
        for code, reason in ((81, "writer_fault"), (82, "freshness_expired"), (83, "shutdown_timeout")):
            result = f"exited {code} false".encode()
            self.driver.watchdog_reported = False
            with self.subTest(code=code), redirect_stderr(StringIO()) as error, patch.object(
                self.driver, "docker", side_effect=[b"writer", result, b"writer", result]
            ) as run:
                self.assertFalse(self.driver.stop("pools", 96, float("inf")))
                self.driver.kill_writer()
                self.assertEqual(error.getvalue(), f"Pools watchdog exit {code} {reason}\n")
                for call in (run.call_args_list[1], run.call_args_list[3]):
                    self.assertEqual(call.args, ("inspect", "--format",
                        "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}", "writer"))

    def test_writer_already_exited_when_watch_could_not_drain(self):
        self.driver.started["pools"] = "writer"
        with redirect_stderr(StringIO()) as error, patch.object(
            self.driver, "docker", side_effect=[subprocess.CalledProcessError(1, "kill"), b"exited 82 false"]
        ):
            self.driver.kill_writer()
            self.assertFalse(self.driver.release_blocked)
            self.assertEqual(error.getvalue(), "Pools watchdog exit 82 freshness_expired\n")

    def test_no_watchdog_report_for_other_services_oom_or_signals(self):
        for role, result in (("watch", b"exited 81 false"), ("pools", b"exited 82 true"),
                             ("pools", b"exited 130 false"), ("pools", b"exited 137 false")):
            self.driver.started[role] = "unit"
            with redirect_stderr(StringIO()) as error, patch.object(self.driver, "docker", side_effect=[b"unit", result]):
                self.assertFalse(self.driver.stop(role, 10, float("inf")))
                self.assertEqual(error.getvalue(), "")

    def test_unconfirmed_watch_stop_cannot_trigger_a_graceful_release(self):
        self.driver.started["pools"] = "writer"
        self.driver.created = True
        with patch.object(self.driver, "docker", side_effect=[
            subprocess.TimeoutExpired("kill", 3), b"running"
        ]), patch.object(self.driver, "dc") as dc:
            with self.assertRaises(RuntimeError):
                self.driver.kill_writer()
            with self.assertRaises(RuntimeError):
                self.driver.cleanup()
            dc.assert_not_called()

    def test_unrecognized_bind_has_a_fixed_preflight_error(self):
        output = StringIO()
        with patch.object(self.driver, "dc", return_value=b"{}"), \
                patch.object(docker, "check_plan", side_effect=docker.BindLayoutError("private input")), \
                patch.object(docker, "validate_report_zone"), patch("os.fchown"), patch("os.chown"), \
                self.assertRaises(docker.BindLayoutError), redirect_stderr(output):
            self.driver.preflight()
        self.assertIn("Preflight failed checking Compose bind options", output.getvalue())
        self.assertNotIn("private input", output.getvalue())
        self.assertFalse(self.driver.created)

    def test_no_start_before_outbox_check(self):
        with patch.object(self.driver, "dc") as dc, patch.object(self.driver, "setup") as setup, \
                patch.object(docker, "check_plan", return_value="backend"), \
                patch.object(docker, "validate_report_zone"), patch("os.fchown"), patch("os.chown"):
            dc.side_effect = [json.dumps({"name": self.driver.project, "services": {"pools": {"environment": {}}}}).encode(), b""]
            setup.side_effect = subprocess.CalledProcessError(1, "sensitive input")
            output = StringIO()
            with self.assertRaises(subprocess.CalledProcessError), redirect_stderr(output):
                self.driver.preflight()
            self.assertIn("shared audit outbox", output.getvalue())
            self.assertNotIn("sensitive", output.getvalue())
            self.assertFalse(self.driver.created)
            self.assertEqual(setup.call_args.args, ("outbox.ts",))
            self.assertEqual(dc.call_count, 2)

    @unittest.skipUnless(os.environ.get("GITHUB_ACTIONS") == "true", "Linux Compose render in CI")
    def test_real_compose_merge_without_starting_services(self):
        additions = self.prepare()
        base = {
            name: {"image": IMAGE, "user": "10001:10001", "read_only": True,
                   "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"]}
            for name in ("engine", "proxy", "gateway", "access", "watch", "ledger")
        }
        base["pools"] = {"environment": {
            "POOL_SECRETS_BACKEND": "backend",
            "POOL_DB_PAUSE_MS": "0",
        }}
        self.base.write_text(json.dumps({"services": base}))
        self.driver.host["POOLS_IMAGE"] = IMAGE
        plan = json.loads(self.driver.dc("config", "--format", "json", timeout=docker.COMPOSE_CONFIG_SECONDS))
        self.assert_workers_redacted(plan["services"])
        self.assertEqual(
            plan["services"]["pools"]["environment"]["POOL_DB_PAUSE_MS"],
            "0",
        )
        self.assertEqual(files.check_plan(plan, additions, self.task), "backend")
        for role, field, value in (("pools", "restart", "always"), ("watch", "network_mode", "host"),
                                   ("proxy", "entrypoint", ["other"]), ("ledger", "ports", [123])):
            bad = deepcopy(plan)
            bad["services"][role][field] = value
            with self.assertRaises(ValueError):
                files.check_plan(bad, additions, self.task)

    def test_preflight_names_linked_directories_before_compose(self):
        link = self.root / "private-name"
        link.symlink_to(self.root, target_is_directory=True)
        for inputs, task, role in ((link / "inputs", self.task, "input directory"),
                                   (self.inputs, link / "task", "task parent")):
            driver = docker.DockerTask(self.base, inputs, task, "example", 90000)
            output = StringIO()
            with redirect_stderr(output), patch.object(driver, "dc") as dc, self.assertRaises(files.TaskPathError):
                driver.preflight()
            dc.assert_not_called()
            self.assertEqual(output.getvalue().strip(), f"Preflight failed checking {role}. "
                             "Supply an existing canonical absolute path without symlinks.")
            self.assertFalse(self.task.exists())

    def test_sampler_preflight_names_the_input_without_disclosing_a_path(self):
        self.driver.sampling = True
        for name in ("expected-inventory.json", "sampler.dsn"):
            (self.inputs / name).write_bytes(b"private")
        for name, role in (("expected-inventory.json", "expected inventory"),
                           ("watch-alias.key", "Watch alias"), ("sampler.dsn", "sampler login")):
            target = self.inputs / name
            hidden = self.root / "private-file"
            target.rename(hidden)
            target.symlink_to(hidden)
            output = StringIO()
            with redirect_stderr(output), self.assertRaises(files.TaskPathError):
                self.driver.preflight()
            self.assertEqual(output.getvalue(), f"Preflight failed checking {role}. "
                             "Supply an existing canonical absolute path without symlinks.\n")
            self.assertFalse(self.driver.created)
            self.assertFalse(self.task.exists())
            target.unlink()
            hidden.rename(target)

    def test_snapshot_only_can_bootstrap_before_sampler_inputs_exist(self):
        self.driver.snapshot_only = True
        output = StringIO()
        with patch("os.fchown"), patch("os.chown"):
            services = files.prepare(self.inputs, self.task, "example", 90000, snapshot_only=True)
            self.assert_workers_redacted(services)
            with self.assertRaises(ValueError):
                files.prepare(self.inputs, self.root / "both", "example", 90000, True, True)
        for role, service in services.items():
            env = service["environment"]
            self.assertEqual(env.get("POOL_PROXY_SNAPSHOT"), "1" if role == "proxy" else None)
            self.assertEqual(env.get("POOLS_SAMPLING_MODE"), "snapshot_only" if role == "pools" else None)
            self.assertNotIn("POOLS_EXPECTED_INVENTORY_FILE", env)
            self.assertNotIn("POOLS_SAMPLER_DATABASE_URL_FILE", env)
        self.assertFalse((self.task / "sampler.dsn").exists())
        self.assertFalse((self.task / "inventory").exists())
        with patch("sys.stdout", output):
            self.driver.admission(1)
        self.assertIn("Sampling off: snapshot-only", output.getvalue())

    def test_sampling_is_opt_in_and_private(self):
        services = self.prepare()
        self.assertEqual(services["pools"]["environment"]["POOLS_SAMPLING_MODE"], "off")
        self.assertNotIn("POOLS_SAMPLER_DATABASE_URL_FILE", services["pools"]["environment"])
        self.assertNotIn("POOL_PROXY_SNAPSHOT", services["proxy"]["environment"])
        self.assertFalse((self.task / "sampler.dsn").exists())
        dsn = self.inputs / "sampler.dsn"
        inventory = self.inputs / "expected-inventory.json"
        inventory.write_text("{}")
        inventory.chmod(0o600)
        dsn.write_text("postgresql://pool_sampler@127.0.0.1/other")
        dsn.chmod(0o600)
        with patch("os.fchown"), patch("os.chown"):
            with self.assertRaises(ValueError):
                files.prepare(self.inputs, self.root / "wrong", "example", 90000, True)
            dsn.write_text("postgresql://pool_sampler@127.0.0.1/managed?host=example.com")
            with self.assertRaises(ValueError):
                files.prepare(self.inputs, self.root / "redirected", "example", 90000, True)
            dsn.write_text("postgresql://pool_sampler@127.0.0.1/managed")
            task = self.root / "next"
            services = files.prepare(self.inputs, task, "example", 90000, True)
        self.assert_workers_redacted(services)
        for role, service in services.items():
            env = service["environment"]
            self.assertEqual(env.get("POOLS_SAMPLING_MODE"), "expected" if role == "pools" else None)
            self.assertEqual("POOLS_EXPECTED_INVENTORY_FILE" in env, role == "pools")
            self.assertEqual("POOLS_SAMPLER_DATABASE_URL_FILE" in env, role == "pools")
            self.assertEqual(env.get("POOL_PROXY_SNAPSHOT"), "1" if role == "proxy" else None)
        for name in ("inventory/expected.json", "sampler.dsn"):
            self.assertEqual((task / name).stat().st_mode & 0o777, 0o600)
        self.assertIn(files.bind(task / "inventory", "/inventory"), services["pools"]["volumes"])

    def test_sampling_grant_before_any_container(self):
        self.driver.sampling = True
        additions = self.prepare()
        with patch.object(docker, "prepare", return_value=additions), \
                patch.object(self.driver, "dc") as dc, patch.object(self.driver, "setup") as setup, \
                patch.object(docker, "check_plan", return_value="backend"), patch.object(docker, "validate_report_zone"):
            dc.side_effect = [json.dumps({"name": self.driver.project, "services": {"pools": {"environment": {}}}}).encode(), b""]
            setup.side_effect = [b"", b"", subprocess.CalledProcessError(1, "node")]
            with self.assertRaises(subprocess.CalledProcessError):
                self.driver.preflight()
            self.assertFalse(self.driver.created)
            self.assertEqual(setup.call_args.args, ("database.ts", "grant-sampling"))
            self.assertEqual(setup.call_args.kwargs["role"], "writer")
            self.assertEqual(dc.call_count, 2)
