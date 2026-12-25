"""Verify launch attribution against real private writer snapshots and synthetic Docker replies."""
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

from managed import docker_task, host_control, launch, release, signals, supervision, task_files
import test_managed_task

CONTAINER = "1" * 64


class SupervisionInput(unittest.TestCase):
    def test_launcher_passes_the_locked_attempt_through_preflight(self):
        fixture = test_managed_task.TaskFiles()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        fixture.base.touch()
        self.addCleanup(os.umask, os.umask(0o077))
        owner = str(uuid.uuid4())
        for ordinal in (0, 1):
            task = fixture.root / f"launch-{ordinal}"
            record = dict(runSequence=9, launchOrdinal=ordinal, recovered=0)
            previous = dict(previous_owner=owner, previous_generation=7) if ordinal else {}
            run = host_control.Run(record, **previous)
            # Stop at the first Compose call, after the real preflight writes its inputs.
            captured = []
            def capture(*args, **kwargs):
                captured.append(json.loads((task / "supervision.json").read_bytes()))
                raise ValueError

            @contextmanager
            def locked(_project, *, observe):
                with observe(run):
                    yield run

            with patch.object(host_control, "ROOT", fixture.root / "control"), \
                    patch.object(host_control, "running", side_effect=locked), \
                    patch.object(launch.signal, "signal"), patch("os.fchown"), patch("os.chown"), \
                    patch.object(docker_task, "validate_report_zone"), \
                    patch.object(host_control, "require_empty_host"), \
                    patch.object(docker_task.DockerTask, "dc", side_effect=capture) as compose, \
                    redirect_stderr(StringIO()), redirect_stdout(StringIO()):
                self.assertEqual(launch.main(["--base", str(fixture.base), "--inputs", str(fixture.inputs),
                                              "--pool", "example", "--task", str(task)]), 1)
            compose.assert_called_once_with("config", "--format", "json", timeout=15)
            self.assertFalse(task.exists())
            self.assertEqual(captured, [{
                "version": 1, "runSequence": 9, "launchOrdinal": ordinal,
                "previous": {"owner": owner, "generation": 7} if ordinal else None,
            }])

    def test_only_pools_gets_the_generated_private_file(self):
        self.assertIn("supervision.py", release.HOST_FILES)
        fixture = test_managed_task.TaskFiles()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        for ordinal in (0, 1):
            previous = str(uuid.uuid4()) if ordinal else None
            attempt = supervision.Attempt(8, ordinal, previous, 7 if ordinal else None)
            task = fixture.root / ("task-" + str(ordinal))
            with patch("os.fchown") as chown, patch("os.chown"):
                services = task_files.prepare(fixture.inputs, task, "example", 90000, supervision=attempt)
            source = task / "supervision.json"
            self.assertEqual(source.stat().st_mode & 0o777, 0o400)
            self.assertEqual(source.stat().st_nlink, 1)
            self.assertEqual(json.loads(source.read_bytes()), {
                "version": 1, "runSequence": 8, "launchOrdinal": ordinal,
                "previous": {"owner": previous, "generation": 7} if ordinal else None,
            })
            self.assertIn(task_files.UID["pools"], [call.args[1] for call in chown.call_args_list])
            for name, service in services.items():
                writer = name == "pools"
                self.assertEqual(service["environment"].get("POOL_SUPERVISION_FILE"),
                                 "/identity/supervision.json" if writer else None)
                mounts = [v for v in service["volumes"] if v["source"] == str(source)]
                self.assertEqual(mounts, [task_files.bind(source, "/identity/supervision.json")] if writer else [])
            self.assertNotIn("supervision", (task / "observers.json").read_text())
            if previous:
                self.assertNotIn(previous, (task / "task.json").read_text())

    def test_no_other_service_can_bind_the_file_or_its_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            task = root / "task"
            task.mkdir()
            file = task / "supervision.json"
            file.touch()
            link = root / "alias"
            link.symlink_to(file)
            for role in ("proxy", "gateway", "engine", "access", "ledger", "watch"):
                for path in (file, link, task, root):
                    with self.subTest(role=role, source=path), self.assertRaises(ValueError):
                        task_files.check_storage({"services": {role: {
                            "volumes": [task_files.bind(path, "/proof")]}}}, task)

    def test_invalid_predecessor_or_counters_never_fall_back_to_initial_launch(self):
        owner = str(uuid.uuid4())
        for args in ((0, 0), (True, 0), (1, False), (1, -1), (1, 1), (1, 0, owner, 1),
                     (1, 0, None, 1), (1, 1, "unknown", 3), (1, 1, owner, True),
                     (1, 1, owner, 0), (1, 1, owner, signals.MAX_SAFE_INTEGER)):
            with self.subTest(args=args), self.assertRaises(ValueError):
                supervision.Attempt(*args)


class WriterEvidence(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.task = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.directory = self.task / "pools-health"
        self.directory.mkdir(mode=0o700)
        self.file = self.directory / "operator.json"
        reader = signals.read_private_snapshot
        stack.enter_context(patch.object(signals, "read_private_snapshot",
                            side_effect=lambda path: reader(path, expected_uid=os.geteuid())))
        self.now = 100_000
        stack.enter_context(patch.object(supervision, "now_ms", side_effect=lambda: self.now))
        self.attempt = supervision.Attempt(4, 2, str(uuid.uuid4()), 7)
        self.start = dict(version=1, source="writer", runSequence=4, launchOrdinal=2,
                          generation=8, startedAt=95_000, checkedAt=99_000, sequence=1,
                          stopRequested=False, firstFault=None, rows=[])
        self.fault = {"code": "admission_unknown", "at": 101_000}
        self.end = dict(self.start, checkedAt=101_500, sequence=2, firstFault=self.fault)

    def write(self, data):
        self.file.write_text(json.dumps(data))
        self.file.chmod(0o600)

    def serving(self):
        evidence = supervision.WriterEvidence(self.attempt, self.directory, CONTAINER, 90_000)
        self.now = 100_000
        self.write(self.start)
        evidence.admitted(8)
        self.now = 102_000
        self.write(self.end)
        return evidence

    def test_terminal_keeps_the_actual_fault_and_independent_stop_flag(self):
        for code in signals.FAULT_CODES:
            evidence = self.serving()
            self.write(dict(self.end, firstFault=dict(self.fault, code=code), stopRequested=True))
            self.assertEqual(evidence.terminal(CONTAINER), supervision.Terminal(8, code, True, 2))
        evidence = self.serving()
        self.write(dict(self.end, firstFault=None, stopRequested=True))
        self.assertEqual(evidence.terminal(CONTAINER), supervision.Terminal(8, None, True, 2))

    def test_cannot_borrow_another_container_run_attempt_generation_or_incarnation(self):
        self.assertIsNone(self.serving().terminal("2" * 64))
        for change in (dict(runSequence=5), dict(launchOrdinal=1), dict(generation=9),
                       dict(startedAt=96_000), dict(startedAt=89_000), dict(generation=None),
                       dict(runSequence=None, launchOrdinal=None), dict(extra="private")):
            with self.subTest(change=change):
                evidence = self.serving()
                self.write({**self.end, **change})
                self.assertIsNone(evidence.terminal(CONTAINER))
        self.attempt = supervision.Attempt(4, 2, str(uuid.uuid4()), 6)
        self.assertIsNone(self.serving().terminal(CONTAINER))

    def test_missing_stale_and_conflicting_evidence_cannot_be_reused(self):
        for change in (dict(sequence=1), dict(checkedAt=105_000),
                       dict(firstFault=dict(self.fault, at=99_999)), dict(firstFault=None)):
            evidence = self.serving()
            self.write({**self.end, **change})
            self.assertIsNone(evidence.terminal(CONTAINER))
        evidence = self.serving()
        self.now += signals.SNAPSHOT_MAX_AGE_MS
        self.assertIsNone(evidence.terminal(CONTAINER))
        for mutation in (lambda: self.file.unlink(), lambda: self.file.chmod(0o644),
                         lambda: self.file.write_text('{"sequence":1,"sequence":2}')):
            evidence = self.serving()
            evidence.observe()
            mutation()
            self.assertIsNone(evidence.terminal(CONTAINER))

    def test_observed_fault_and_stop_cannot_disappear_on_resume(self):
        for change in (dict(firstFault=dict(self.fault, code="lease_lost")), dict(stopRequested=False),
                       dict(sequence=1), dict(checkedAt=101_100)):
            evidence = self.serving()
            self.write(dict(self.end, stopRequested=True))
            evidence.observe()
            evidence.admitted(8)
            self.write({**self.end, "sequence": 3, "stopRequested": True, **change})
            self.assertIsNone(evidence.terminal(CONTAINER))

    def test_only_a_live_writer_without_a_fault_can_say_what_is_away(self):
        evidence = self.serving()
        live = dict(self.end, firstFault=None)

        def away(snapshot=live, **changes):
            self.write(snapshot)
            path = self.directory / "operator.json.outside"
            path.write_text(json.dumps({
                **{key: snapshot[key] for key in ("version", "runSequence", "launchOrdinal", "generation",
                                                  "startedAt", "sequence", "checkedAt")},
                "state": "office_route", "since": 101_000, **changes}))
            path.chmod(0o600)
            return evidence.outside()

        with patch.object(signals.dated_state, "__kwdefaults__", {"expected_uid": os.geteuid()}), \
                patch.object(supervision.time, "sleep"):
            self.write(live)
            self.assertIsNone(evidence.outside())
            self.assertEqual(away(), "office_route")
            self.assertEqual(away(state="address_check"), "address_check")
            for change in ({"generation": 9}, {"runSequence": 3}, {"sequence": 9}, {"state": "database"}):
                self.assertIsNone(away(**change), change)
            self.now = 101_500 + 12_001
            self.assertIsNone(away())
            self.now = 102_000
            self.assertEqual(away(), "office_route")
            self.assertIsNone(away(dict(live, sequence=3, stopRequested=True)))
        with patch.object(signals.dated_state, "__kwdefaults__", {"expected_uid": os.geteuid()}), \
                patch.object(supervision.time, "sleep"):
            evidence = self.serving()
            self.assertIsNone(away(self.end))
            # A snapshot of another writer ends its word for good.
            evidence = self.serving()
            self.assertIsNone(away(dict(live, generation=9)))
            self.assertIsNone(away())

    def test_no_serving_sample_means_no_terminal_proof(self):
        evidence = supervision.WriterEvidence(self.attempt, self.directory, CONTAINER, 90_000)
        self.write(self.end)
        self.assertIsNone(evidence.terminal(CONTAINER))
        evidence.admitted(8)
        self.assertIsNone(evidence.terminal(CONTAINER))

    def test_startup_is_not_a_baseline_and_account_holds_do_not_hide_a_fault(self):
        evidence = supervision.WriterEvidence(self.attempt, self.directory, CONTAINER, 90_000)
        self.write(dict(self.start, generation=None))
        evidence.admitted(8)
        self.assertFalse(evidence.baseline)
        self.write(dict(self.start, sequence=2))
        evidence.observe()
        self.now = 102_000
        self.write(dict(self.end, sequence=3, rows=[{
            "code": "reconciliation_required_codex", "lastAt": 101_000,
            "observedAt": 101_000, "count": 1, "current": True,
        }]))
        self.assertEqual(evidence.terminal(CONTAINER), supervision.Terminal(8, "admission_unknown", False, 3))

    def test_driver_reads_the_confirmed_container_before_cleanup(self):
        with patch.dict(os.environ, POOLS_IMAGE="synthetic"):
            driver = docker_task.DockerTask(self.task / "base", self.task / "inputs", self.task,
                                            "example", 90000)
        with self.assertRaises(ValueError):
            driver.start("engine")
        driver.supervision = self.attempt
        with patch.object(driver, "dc", side_effect=[b"", CONTAINER.encode()]):
            self.now = 90_000
            driver.start("pools")
        self.now = 100_000
        self.write(self.start)
        with redirect_stdout(StringIO()):
            driver.admission(8)
        self.now = 102_000
        self.write(self.end)
        with patch.object(driver, "docker", side_effect=[b"", b"exited 81 false"]), redirect_stderr(StringIO()):
            self.assertFalse(driver.stop("pools", 96, float("inf")))
        self.assertEqual(driver.writer_terminal, supervision.Terminal(8, "admission_unknown", False, 2))
        driver.report_writer_exit(b"exited 81 true", CONTAINER)
        self.assertIsNone(driver.writer_terminal)
