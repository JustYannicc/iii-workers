"""Exercise the locked observer with a real filesystem and synthetic service checks."""
from contextlib import ExitStack, redirect_stderr
from io import StringIO
import errno
from itertools import product
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event, Thread
import unittest
import uuid
from unittest.mock import patch

from managed import host_control as control, host_schema, host_signals, host_store
from managed import host_task, installed, launch, release, signals, supervision
from managed.tests.release_linux.host_observer import HostObserver
from test_managed_launch import Driver

PROJECT = "managed-" + "b" * 24
PRIVATE = "private-material.example"


class HostSignals(unittest.TestCase):
    def task_driver(self):
        driver = Driver()
        driver.inputs = self.root / "inputs"
        driver.task = self.root / "task"
        driver.base = self.root / "base"
        driver.sampling = False
        driver.startup_deadline = None
        driver.death = driver.recovery = None
        return driver

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        stack.enter_context(patch.object(control, "ROOT", self.root / "control"))
        stack.enter_context(patch.object(control, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(control, "require_empty_host"))
        self.directory = control.ROOT / "operator"
        self.path = self.directory / "host.json"
        self.stopping = host_task.SupervisorShutdown()
        self.driver = self.task_driver()
        self.driver.stopping = self.stopping
        self.driver.writer_exit = (0, False)
        self.driver.cleanup = lambda: None
        self.errors = stack.enter_context(redirect_stderr(StringIO()))
        stack.callback(os.umask, os.umask(0o077))

    def check(self, **kwargs):
        return signals.check_host(self.directory, **kwargs)

    def run_task(self):
        with control.running(PROJECT, observe=lambda run: host_signals.observing(
                run, self.driver, self.stopping)) as run, patch.object(self.stopping, "wait"):
            return host_task.run_locked(run, self.driver, self.stopping, 90_000, launch.supervise)

    def test_trace_warnings_and_failures_are_decoded_only_by_the_reader(self):
        def preflight():
            self.driver.observer.record(*host_schema.MIGRATION_INTENT)
            for state, cause, stage, service in host_schema.TRACE_EVENTS:
                self.driver.observer.record(state, cause, stage, service)
            raise ValueError

        self.driver.preflight = preflight
        self.assertEqual(self.run_task(), 1)
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual([row["traceCause"] for row in value["history"] if "traceCause" in row],
                         ["trace_archive_present", "trace_policy_migrated",
                          "trace_policy_invalid", "trace_policy_unconfirmed"])
        self.assertNotIn("traceCause", self.path.read_text())

    def test_interrupted_upgrade_does_not_report_a_confirmed_policy_change(self):
        def preflight():
            self.driver.observer.record(*host_schema.MIGRATION_INTENT)
            self.driver.observer.publish()
            raise ValueError

        self.driver.preflight = preflight
        self.assertEqual(self.run_task(), 1)
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual([row["traceCause"] for row in value["history"] if "traceCause" in row],
                         ["trace_policy_migration_pending"])

    def test_heartbeat_and_terminal_history_follow_the_host_lock(self):
        advanced = Event()
        write = host_store.write

        def capture(value):
            self.assertNotIn(PROJECT, json.dumps(value))
            with self.assertRaises(control.Refused), control.running(PROJECT):
                self.fail("publisher outlived lock")
            write(value)
            if value["sequence"] >= 2:
                advanced.set()

        def admit(_):
            self.stopping.request()

        self.driver.admission = admit
        with patch.object(host_signals, "HEARTBEAT_SECONDS", 0.01), patch.object(host_store, "write", capture):
            def preflight():
                self.assertTrue(advanced.wait(3))
                value, code = self.check()
                self.assertEqual((code, value["status"]), (0, "fresh_snapshot"))
                self.assertGreaterEqual(value["sequence"], 2)
            self.driver.preflight = preflight
            self.assertEqual(self.run_task(), 0)
        self.assertEqual(self.errors.getvalue(), "")
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list(self.directory.iterdir()), [self.path])
        value, code = self.check(now_ms=host_signals.now() + 100_000)
        self.assertEqual((code, value["status"], value["lifecycle"]), (0, "terminal_history", "stopped"))
        self.assertEqual((value["generation"], value["runSequence"], value["launchOrdinal"]), (7, 1, 0))
        self.assertTrue(value["stopRequested"])
        causes = [row["cause"] for row in value["history"]]
        self.assertLess(causes.index("task_ready"), causes.index("writer_clean"))
        self.assertEqual(causes[-1], "task_stopped")
        with control.running(PROJECT):
            self.assertEqual(self.check()[1], 1)  # Previous terminal record.

    def test_final_read_retries_only_a_transition_in_the_same_run(self):
        self.assertEqual(self.run_task(), 0)
        stopped = json.loads((control.ROOT / control.CONTROL).read_bytes())
        active = {**stopped, "state": "active"}
        with patch.object(host_store.time, "sleep") as sleep:
            with patch.object(control, "read", side_effect=[active, stopped]):
                value, code = self.check()
                self.assertEqual((code, value["lifecycle"]), (0, "stopped"))
                sleep.assert_called_once_with(0.05)
            sleep.reset_mock()
            terminal = json.loads(self.path.read_bytes())
            with patch.object(host_store, "_snapshot", side_effect=[{**terminal, "lifecycle": "active"}, terminal]):
                value, code = self.check()
                self.assertEqual((code, value["lifecycle"]), (0, "stopped"))
                sleep.assert_called_once_with(0.05)
            sleep.reset_mock()
            with patch.object(control, "read", return_value=active):
                self.assertEqual(self.check(), ({"status": "alarm", "reason": "invalid_snapshot"}, 1))
                self.assertEqual(sleep.call_count, 5)
            sleep.reset_mock()
            with patch.object(control, "read", return_value={**active, "runSequence": 2}):
                self.assertEqual(self.check()[1], 1)
                sleep.assert_not_called()

    def test_a_preflight_failure_and_a_cleanup_failure_both_survive(self):
        def refuse():
            self.driver.failure_cause = "access_config_invalid"
            self.driver.failure_service = "access"
            raise ValueError(PRIVATE)
        self.driver.preflight = refuse
        self.driver.cleanup = lambda: (_ for _ in ()).throw(OSError(PRIVATE))
        with self.assertRaisesRegex(SystemExit, "cleanup failed"):
            self.run_task()
        value, code = self.check()
        self.assertEqual((code, value["lifecycle"], value["stopRequested"]), (0, "blocked", False))
        failed = [row for row in value["history"] if row["state"] == "failure"]
        self.assertEqual([(row["cause"], row["stage"], row["service"]) for row in failed],
                         [("access_config_invalid", "preflight", "access"), ("cleanup_failed", "cleanup", None)])
        self.assertNotIn(PRIVATE, self.path.read_text() + self.errors.getvalue())

    def test_a_missing_worker_is_named_only_by_the_reader(self):
        names = ("state", "cron", "secrets", "tailscale", "events", "onepassword", "pools", "access", "ledger", "watch")
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                for name in names:
                    observer.record("failure", "registration_missing", *host_schema.missing_worker(name))
        self.assertNotIn("secrets", self.path.read_text())
        value, code = self.check()
        self.assertEqual(code, 0)
        rows = [row for row in value["history"] if row["cause"] == "registration_missing"]
        self.assertEqual([row["worker"] for row in rows],
                         ["secret store" if name == "onepassword" else name for name in names])
        self.assertTrue(all(row["explanation"] for row in rows))

    def test_socket_cleanup_explanations_leave_the_private_record_compatible(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                observer.record("failure", "host_not_empty", "preflight")
                for cause in ("host_not_empty", "command_failed", "host_state_unverified"):
                    observer.record("failure", cause, "cleanup")
                observer.record("failure", "cleanup_failed", "cleanup")
        raw = json.loads(self.path.read_bytes())
        self.assertNotIn("volumeCause", self.path.read_text())
        self.assertNotIn("explanation", self.path.read_text())
        value, code = self.check()
        self.assertEqual((code, value["lifecycle"]), (0, "blocked"))
        self.assertEqual([row.get("volumeCause") for row in value["history"][-6:]],
                         [None, "volume_attached", "volume_removal_failed", "volume_inspection_unavailable", None, None])
        for row in value["history"][-5:-2]:
            self.assertTrue(row["explanation"])
        self.assertEqual([row["cause"] for row in raw["history"][-2:]], ["cleanup_failed", "task_blocked"])

    def test_failed_stop_reports_only_current_launch_codes(self):
        reader = HostObserver(self.root)
        value = {"runSequence": 3, "generation": 7, "launchOrdinal": 1, "publicationFailed": False,
                 "history": [
                     {"launchOrdinal": 0, "state": "failure", "stage": "drain", "cause": "service_exited"},
                     {"launchOrdinal": 1, "state": "writer_exit", "exitCode": 137},
                     {"launchOrdinal": 1, "state": "failure", "stage": "drain",
                      "service": "watch", "cause": "stop_unverified", "extra": PRIVATE},
                     {"launchOrdinal": 1, "state": "failure", "stage": "cleanup", "cause": "cleanup_failed"},
                 ]}
        unknown = "service=unknown cause=unknown writer_exit=unknown"
        with patch.object(reader, "_read", return_value=value):
            self.assertEqual(reader.stop_detail(3, 7), "service=watch cause=stop_unverified writer_exit=137")
            self.assertEqual(reader.stop_detail(2, 7), unknown)
            self.assertEqual(reader.stop_detail(3, 6), unknown)
            value["history"][2].update(service=PRIVATE, cause=PRIVATE)
            self.assertEqual(reader.stop_detail(3, 7), "service=unknown cause=unknown writer_exit=137")
            value["history"] = [{"launchOrdinal": 1, "state": "writer_exit", "service": "pools",
                                 "cause": "writer_identity_refused", "exitCode": 72}]
            self.assertEqual(reader.stop_detail(3, 7),
                             "service=pools cause=writer_identity_refused writer_exit=72")
            value["history"][0].update(cause="oom", exitCode=0)
            self.assertEqual(reader.stop_detail(3, 7), "service=pools cause=oom writer_exit=0")
        with patch.object(reader, "_read", side_effect=AssertionError(PRIVATE)):
            self.assertEqual(reader.stop_detail(3, 7), unknown)

    def test_unverified_docker_cleanup_never_publishes_clean_stop(self):
        with patch.object(control, "require_empty_host", side_effect=[None, control.Refused()]):
            with self.assertRaises(control.Refused):
                self.run_task()
        value, _ = self.check()
        self.assertEqual(value["lifecycle"], "blocked")
        self.assertEqual(value["history"][-2]["cause"], "stop_unverified")

    def test_verified_exits_survive_task_removal_and_oom_takes_precedence(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                for code in [*host_schema.WRITER_EXITS, 1, 137]:
                    observer.writer_exit((code, False))
                observer.writer_exit((81, True))
                observer.writer_exit(None)
        value, code = self.check()
        self.assertEqual(code, 0)
        exits = [row for row in value["history"] if row["state"] == "writer_exit"]
        self.assertEqual([row["cause"] for row in exits], [
            "writer_clean", "writer_config_refused", "writer_files_refused", "writer_identity_refused",
            "writer_database_refused", "writer_lease_refused", "writer_schema_refused",
            "writer_recovery_refused", "writer_listener_refused", "writer_database_config_refused",
            "writer_fault", "freshness_expired", "shutdown_timeout", "task_stop_requested", "forced_stop",
            "unclassified_exit", "unclassified_exit", "oom",
        ])
        self.assertEqual(value["history"][-2]["cause"], "stop_unverified")

    def test_two_bounded_histories_preserve_counts_and_ordinal_on_refill(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                for generation in (5, 6, 7):
                    run.replace("managed-" + str(generation) * 24, str(uuid.uuid4()), generation)
                    if generation < 7:
                        run.recovered_once()
                for i in range(90):
                    observer.restart("restart_waiting", "database_unavailable", "database",
                                     trigger="admission_unknown", probeCount=i, delayMs=30_000, remainingMs=5)
                    observer.record("stage", "checking", "database")
                observer.restart("restart_starting", "admission_unknown", "engine",
                                 priorGeneration=7, expectedGeneration=8, remainingMs=90_000)
                run.recovered_once()
                observer.restart("restart_recovered", "admission_unknown", "serving",
                                 priorGeneration=7, generation=8, elapsedMs=70)
                run.refill()
                observer.record("stage", "task_ready", "serving", generation=8)
                observer.restart("restart_exhausted", "attempt_limit", "wait",
                                 lastProbeCause=None, elapsedMs=1)
                observer.restart("restart_blocked", "forced_stop", "drain", exitCode=130)
                observer.restart("restart_blocked", "supervisor_stopped_writer", "drain",
                                 trigger="database_grace_expired", exitCode=None)
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual((value["launchOrdinal"], value["launches"], value["recovered"]), (3, 0, 3))
        self.assertEqual(len(value["history"]), 120)
        counts = {row["code"]: row["count"] for row in value["rows"]}
        self.assertEqual(counts["restart_waiting"], 90)
        decision = value["history"][-2]
        self.assertTrue(decision["needsPerson"])
        self.assertEqual(decision["explanation"], "Database grace expired. The writer was still running, "
                         "so the supervisor stopped it. No automatic restart. Start manually after verification.")
        self.assertNotIn("explanation", self.path.read_text())

    def test_a_day_of_short_closings_pushes_out_nothing_else_and_counts_nowhere(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                run.replace("managed-" + "5" * 24, str(uuid.uuid4()), 5)
                observer.restart("restart_starting", "admission_unknown", "engine",
                                 priorGeneration=4, expectedGeneration=5, remainingMs=90_000)
                run.recovered_once()
                observer.restart("restart_recovered", "admission_unknown", "serving",
                                 priorGeneration=4, generation=5, elapsedMs=70)
                observer.record("failure", "registration_missing", "serving", "ledger")
                observer.record("stage", "task_ready", "serving", generation=5)
                before = host_schema.validate(observer.snapshot("active"))
                for turn in range(24 * 60):
                    observer.record(*list(host_schema.CLOSINGS)[turn % len(host_schema.CLOSINGS)], short=True)
                    observer.record("stage", "task_ready", "serving", generation=5, short=True)
                after = host_schema.validate(observer.snapshot("active"))
                self.assertFalse(observer.failed)
        # What was there stays, and of the closings only the last ones do.
        self.assertEqual(after["history"][:len(before["history"])], before["history"])
        self.assertEqual(len(after["history"]), len(before["history"]) + host_schema.CLOSING_HISTORY)
        for key in ("launches", "launchOrdinal", "recovered", "limit", "generation", "publicationFailed"):
            self.assertEqual(after[key], before[key], key)

    def test_a_clock_set_back_after_a_short_closing_keeps_automatic_replacement(self):
        """A failed observation rules out every replacement for the rest of the run."""
        with control.running(PROJECT) as run:
            for back, after in product((0, 500, 1_500, 4_900), (100, 500, 2_500, 4_900)):
                with self.subTest(back=back, after=after):
                    clock = [2_000_000_000_000]
                    with patch.object(host_signals, "now", lambda clock=clock: clock[0]):
                        observer = host_signals.Observer(run, self.stopping)
                        observer.record("stage", "task_ready", "serving", generation=5)
                        observer.dirty.clear()
                        observer.publish()
                        clock[0] += after
                        observer.record(*next(iter(host_schema.CLOSINGS)), short=True)
                        observer.record("stage", "task_ready", "serving", generation=5, short=True)
                        # It waits for the heartbeat instead of writing at once.
                        self.assertFalse(observer.dirty.is_set())
                        clock[0] += 5_000 - after - back
                        observer.publish()
                        self.assertFalse(observer.failed)
                        written = host_schema.validate(json.loads(self.path.read_bytes()))
                        self.assertEqual(len(written["history"]), 3)
                        # A clock that is behind the last write is still no evidence.
                        clock[0] -= 60_000
                        observer.publish()
                        self.assertTrue(observer.failed)

    def test_a_row_later_than_the_clock_is_no_bar_for_the_next_write(self):
        with control.running(PROJECT) as run:
            clock = [2_000_000_000_000]
            with patch.object(host_signals, "now", lambda: clock[0]):
                observer = host_signals.Observer(run, self.stopping)
                observer.record("stage", "task_ready", "serving", generation=5)
                observer.publish()
                clock[0] += 4_500
                observer.record(*next(iter(host_schema.CLOSINGS)), short=True)
                # Set back by two seconds. The heartbeat comes, and a second later the pool ends.
                clock[0] += 500 - 2_000
                observer.publish()
                first = host_schema.validate(json.loads(self.path.read_bytes()))
                clock[0] += 1_000
                observer.record("failure", "readiness_grace_expired", "serving")
                observer.publish()
                last = host_schema.validate(json.loads(self.path.read_bytes()))
                self.assertFalse(observer.failed)
        self.assertGreaterEqual(last["checkedAt"], first["checkedAt"])

    def test_no_history_is_longer_than_an_earlier_release_reads(self):
        with control.running(PROJECT) as run:
            observer = host_signals.Observer(run, self.stopping)
            for _ in range(200):
                observer.record("stage", "checking", "database")
                observer.record(*next(iter(host_schema.CLOSINGS)), short=True)
            history = host_schema.validate(observer.snapshot("active"))["history"]
        self.assertEqual(len(history), host_schema.MAX_HISTORY)

    def test_the_report_says_in_words_which_look_closed_the_pool(self):
        with control.running(PROJECT) as run, host_signals.observing(run, self.driver, self.stopping) as observer:
            for key in list(host_schema.CLOSINGS)[:8]:
                observer.record(*key, short=True)
        value, code = self.check()
        self.assertEqual(code, 0)
        said = [row["explanation"] for row in value["history"] if row["state"] == "failure"]
        self.assertEqual([text.split(" The pool refused")[0] for text in said], list(host_schema.CLOSINGS.values())[:8])
        self.assertNotIn("explanation", self.path.read_text())

    def test_staging_failures_block_before_launch_and_retired_directory_only_warns(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                observer.record("failure", "retired_directory_remaining", "cleanup")
                for cause in ("task_storage_full", "task_storage_failed"):
                    observer.restart("restart_blocked", cause, "preflight")
                self.assertFalse(observer.failed)
        value, code = self.check()
        self.assertEqual(code, 0)
        rows = value["history"][1:-1]
        self.assertEqual([(row["cause"], row["needsPerson"], row["launches"]) for row in rows], [
            ("retired_directory_remaining", False, 0),
            ("task_storage_full", True, 0),
            ("task_storage_failed", True, 0),
        ])
        for row in rows:
            with self.assertRaises(ValueError):
                host_schema.transition({**row, "stage": "serving"})

    def test_closed_checker_does_not_echo_untrusted_content(self):
        self.run_task()
        original = self.path.read_bytes()
        def forged(**changes):
            value = json.loads(original)
            value["history"][0].update(changes)
            return json.dumps(value).encode()
        for data in [b"x" * (signals.MAX_BYTES + 1), b'{"version":1,' + original[1:],
                     b"[" * 4096, forged(service=PRIVATE), forged(cause=PRIVATE),
                     forged(stage=PRIVATE), forged(path=PRIVATE), forged(launchOrdinal=True),
                     forged(exitCode=81), forged(state="writer_exit", cause="writer_clean",
                                                exitCode=81, stage="inspect", service="pools"),
                     forged(state="restart_blocked", cause="supervisor_stopped_writer",
                            trigger="lease_lost", stage="drain", needsPerson=True, holdKind=None)]:
            self.path.write_bytes(data)
            self.assertEqual(self.check(), ({"status": "alarm", "reason": "invalid_snapshot"}, 1))
        self.path.write_bytes(original)
        os.link(self.path, self.root / "other")
        self.assertEqual(self.check()[1], 1)
        self.path.unlink()
        self.path.symlink_to(self.root / "other")
        self.assertEqual(self.check()[1], 1)
        self.path.unlink()
        self.assertEqual(self.check()[0]["reason"], "missing_snapshot")
        self.directory.chmod(0o755)
        self.assertEqual(self.check()[0]["reason"], "unreadable_snapshot")

    def test_bad_publication_keeps_the_last_good_snapshot_and_vetoes_restart(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                prior = self.path.read_bytes()
                checked = json.loads(prior)["checkedAt"]
                for delta, reason in ((-1, "future_snapshot"), (30_001, "stale_snapshot")):
                    self.assertEqual(self.check(now_ms=checked + delta)[0]["reason"], reason)
                with patch.object(os, "replace", side_effect=OSError(PRIVATE)):
                    observer.publish()
                self.assertTrue(observer.failed)
                self.assertEqual(self.path.read_bytes(), prior)
                observer.record("failure", PRIVATE, "serving")
                observer.publish()
                self.assertTrue(observer.failed)
                self.assertEqual(list(self.directory.iterdir()), [self.path])
        self.assertNotIn(PRIVATE, self.path.read_text() + self.errors.getvalue())
        self.assertEqual(self.errors.getvalue().count("Host observation failed"), 1)

    def test_release_uses_the_admin_reader_and_never_echoes_an_alternate_path(self):
        for module in ("host_signals.py", "host_store.py", "host_schema.py", "host_task.py"):
            self.assertIn(module, release.HOST_FILES)
        result = subprocess.run([sys.executable, "-IBS", release.HERE / "signals.py",
                                 "--operator-state", self.root / PRIVATE], capture_output=True)
        self.assertEqual((result.returncode, result.stderr), (1, b""))
        self.assertEqual(json.loads(result.stdout), {"status": "alarm", "reason": "invalid_directory"})

    def test_foreground_before_lock_has_grouped_refusals_without_starting_a_run(self):
        args = ["installed.py", "start", "--engine", PRIVATE, "--task", PRIVATE,
                "--inputs", PRIVATE, "--pool", PRIVATE, "--limits", PRIVATE, "--origin", PRIVATE]
        images = dict.fromkeys(installed.SERVICES, "example.invalid/image@sha256:" + "1" * 64)
        limits = {name: {"cpus": 1, "memoryMiB": 8} for name in installed.SERVICES}
        cases = (
            ("release_invalid", {}, "v26.15.0", "https://example.org", limits),
            ("runtime_invalid", images, "v0.0.1", "https://example.org", limits),
            ("origin_invalid", images, "v26.15.0", PRIVATE, limits),
            ("limits_invalid", images, "v26.15.0", "https://example.org", {}),
            ("engine_layout_invalid", images, "v26.15.0", "https://example.org", limits),
        )
        for reason, pins, version, origin, settings in cases:
            manifest = {"images": pins, "backend": "onepassword", "engineTracePolicy": "off-v1"}
            with self.subTest(reason=reason), patch.object(sys, "argv", [*args[:-1], origin]), \
                    patch.object(installed, "read_json", side_effect=[manifest, settings]), \
                    patch.object(subprocess, "check_output", return_value=version.encode()), \
                    self.assertRaisesRegex(installed.InvalidStart, "^" + reason + "$"):
                installed.main()
        with patch.object(launch.signal, "signal"), self.assertRaisesRegex(SystemExit, "drain_budget_invalid"):
            launch.main(["--base", PRIVATE, "--inputs", PRIVATE, "--task", PRIVATE, "--pool", PRIVATE,
                         "--drain-ms", "999999"])
        self.assertFalse(control.ROOT.exists())

    def test_terminal_inspection_keeps_verified_exit_and_independent_service_failure(self):
        self.driver.writer_exit = (72, False)
        self.driver.fail = "force pools"
        self.driver.admission = lambda _: self.stopping.request()
        self.assertEqual(self.run_task(), 1)
        value, _ = self.check()
        self.assertTrue(value["stopRequested"])
        self.assertEqual(value["lifecycle"], "blocked")
        self.assertIn("writer_identity_refused", [row["cause"] for row in value["history"]])
        self.assertNotIn("stop_unverified", [row["cause"] for row in value["history"]])

    def test_failed_wait_retains_the_last_check_without_counting_each_retry(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping):
                task = launch.Task(self.driver, self.stopping)
                self.driver.failure_cause = "proxy_liveness_failed"
                self.driver.failure_service = "proxy"
                with patch.object(self.stopping, "wait"), patch.object(
                    launch.time, "monotonic", side_effect=[0, 1, 2, 181]
                ):
                    try:
                        task.wait_for("proxy", lambda: False, step="proxy")
                    except launch.Failed as error:
                        task.progress.failure(error)
        value, _ = self.check()
        failed = [row for row in value["history"] if row["state"] == "failure"]
        self.assertEqual([row["cause"] for row in failed], ["proxy_liveness_failed", "startup_timeout"])
        self.assertEqual(failed[0]["service"], "proxy")

    def test_disk_full_before_rename_never_exposes_an_incomplete_record(self):
        with control.running(PROJECT) as run:
            manager = host_signals.Observer(run, self.stopping)
            manager.record("stage", "checking", "preflight")
            manager.publish()
            prior = self.path.read_bytes()
            with patch.object(os, "fsync", side_effect=OSError(errno.ENOSPC, PRIVATE)):
                manager.publish()
            self.assertTrue(manager.failed)
            self.assertIn("disk full", self.errors.getvalue())
            self.assertIn("Automatic restart is off", self.errors.getvalue())
            self.assertNotIn(PRIVATE, self.errors.getvalue())
            self.assertEqual(self.path.read_bytes(), prior)
            self.assertEqual(list(self.directory.iterdir()), [self.path])
            manager.publish()
            self.assertTrue(self.check()[0]["publicationFailed"])

    def test_unwritable_first_snapshot_warns_immediately_but_manual_launch_runs(self):
        for index, (error, reason) in enumerate((
                (PermissionError(PRIVATE), "permission denied"),
                (OSError(errno.ELOOP, PRIVATE), "invalid path"),
                (OSError(errno.ENOSPC, PRIVATE), "disk full"))):
            driver = self.task_driver()
            stopping = host_task.SupervisorShutdown()
            driver.stopping = stopping
            driver.writer_exit = (0, False)
            driver.cleanup = lambda: None
            def preflight():
                self.assertTrue(driver.observer.failed)
                self.assertIn(reason, self.errors.getvalue())
            driver.preflight = preflight
            with patch.object(host_store, "write", side_effect=error), control.running(
                    PROJECT, observe=lambda run: host_signals.observing(run, driver, stopping)) as run:
                self.assertEqual(host_task.run_locked(run, driver, stopping, 90_000, launch.supervise), 0)
            self.assertIn("ready 7", driver.trace)
            self.assertEqual(self.errors.getvalue().count("Automatic restart is off"), index + 1)
            self.assertNotIn(PRIVATE, self.errors.getvalue())
            self.assertEqual(self.check()[1], 1)

    def test_only_verified_same_generation_terminal_evidence_accompanies_the_exit(self):
        with control.running(PROJECT) as run:
            with host_signals.observing(run, self.driver, self.stopping) as observer:
                observer.record("stage", "task_ready", "serving", generation=7)
                terminal = supervision.Terminal(7, "admission_deadline", True, 12)
                observer.writer_exit((81, False), terminal)
                observer.writer_exit((82, True), terminal)
                observer.writer_exit((130, False), supervision.Terminal(6, "lease_lost", True, 12))
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertFalse(value["stopRequested"])
        rows = [row for row in value["history"] if row["state"] == "writer_exit"]
        self.assertEqual([(r["firstFault"], r["writerStopRequested"], r["writerSequence"]) for r in rows],
                         [("admission_deadline", True, 12), (None, None, None), (None, None, None)])

    def test_old_heartbeat_cannot_overwrite_synchronous_restart_publication(self):
        entered, release_write = Event(), Event()
        writes = []
        def slow(value):
            if not writes:
                entered.set()
                release_write.wait(2)
            writes.append(value["eventSequence"])
        with control.running(PROJECT) as run, patch.object(host_store, "write", slow):
            observer = host_signals.Observer(run, self.stopping)
            observer.record("stage", "checking", "preflight")
            heartbeat = Thread(target=observer.publish)
            heartbeat.start()
            self.assertTrue(entered.wait(2))
            observer.restart("restart_waiting", "lease_wait", "database", probeCount=34,
                             delayMs=30_000, remainingMs=60_000)
            second = Thread(target=observer.publish)
            second.start()
            try:
                self.assertTrue(observer.publication.locked())
            finally:
                release_write.set()
                heartbeat.join()
                second.join()
            self.assertFalse(observer.failed)
            self.assertEqual(writes, [1, 2])
