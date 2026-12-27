"""Require positive proof of death of the original writer and all its peers."""
from contextlib import redirect_stderr
from io import StringIO
import subprocess
import unittest
from unittest.mock import Mock, patch

from managed import restart_stop
from managed.docker_task import GenerationLost, NoAnswer
from managed.serving import Failed, Serving
from managed.supervision import Terminal


class Teardown(unittest.TestCase):
    def setUp(self):
        self.now = 123
        clock = patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.stopping = Mock(requested=False)
        marker = patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False)
        self.marker = marker.start()
        self.addCleanup(marker.stop)
        self.driver = Mock(serving_failure="database_grace_expired", pause_enabled=True,
                           project="managed-" + "a" * 24, writer_exit=None, writer_terminal=None)
        self.driver.started = {role: str(i) * 64 for i, role in enumerate(sorted(restart_stop.EXPECTED))}
        self.driver.docker.side_effect = self.docker
        self.driver.writer_evidence.deadline_exit.return_value = None
        self.driver.report_writer_exit.side_effect = self.exited
        self.finished = b"1970-01-01T00:02:08.000000001Z"
        self.members = list(self.driver.started.values())
        self.states = dict.fromkeys(self.driver.started, "running 0 false 0 8")
        self.proof = restart_stop.ShutdownProof(self.driver, self.stopping, 7)

    def exited(self, result, ident):
        self.assertEqual(ident, self.driver.started["pools"])
        self.assertEqual(result, b"exited 82 false")
        self.driver.writer_exit = (82, False)
        self.driver.writer_terminal = Terminal(7, "freshness_expired", False, 10)

    def docker(self, command, *args, timeout):
        self.assertTrue(0 < timeout <= 2)
        if command == "ps":
            return "\n".join(self.members).encode()
        if command == "wait":
            raise subprocess.TimeoutExpired(command, timeout)
        self.assertEqual(command, "inspect")
        return b"\n".join(f"{ident} {name} {self.states[name]} ".encode() + self.finished
                          for name, ident in self.driver.started.items())

    def test_confirmed_autonomous_exit_waits_inside_the_original_budget(self):
        self.proof.before_drain(240)
        self.states["watch"] = "exited 0 false 0 0"
        def advance(seconds):
            self.now += seconds
            if self.now >= 128:
                self.states["pools"] = "exited 82 false 0 0"
        with patch.object(restart_stop.time, "sleep", side_effect=advance):
            self.proof.observe(219, 96)
        self.assertEqual(self.proof.confirmed_at, 128)
        self.driver.writer_evidence.deadline_exit.assert_called_once_with(self.driver.started["pools"], 128_000_000_001)
        self.assertEqual(self.proof.finish(True).veto(), "evidence_missing")
        self.assertEqual(self.proof.finish(False).veto(), "shutdown_unverified")

    def test_failed_or_contradictory_inspect_cannot_be_repaired_by_later_success(self):
        self.members.append("9" * 64)
        self.proof.before_drain(240)
        self.members.pop()
        self.states.update(watch="exited 0 false 0 0", pools="exited 82 false 0 0")
        self.proof.observe(219, 96)
        self.assertEqual(self.proof.finish(True).veto(), "shutdown_unverified")
        for name, state in (("pools", "exited 82 false 1 0"), ("pools", "exited 82 false 0 5"),
                            ("access", "exited 0 false 0 0"), ("engine", "running 0 false 1 9"),
                            ("watch", "exited 0 true 0 0"), ("ledger", "unavailable")):
            with self.subTest(name=name), patch.dict(self.states, {name: state}), self.assertRaises(ValueError):
                restart_stop.inspect(self.driver, 219, watch_stopped=True)

    def test_verified_finish_keeps_nanoseconds_and_rejects_missing_or_ambiguous_time(self):
        self.assertEqual(restart_stop.finished_ns(self.finished), 128_000_000_001)
        for suffix, extra in ((b"", 0), (b".1", 100_000_000), (b".0001", 100_000)):
            finished = b"1970-01-01T00:02:08" + suffix + b"Z"
            self.assertEqual(restart_stop.finished_ns(finished), 128_000_000_000 + extra)
        for value in (b"", b"0001-01-01T00:00:00Z", self.finished[:-1], self.finished[:-1] + b"0Z",
                      b"2026-02-30T00:00:00Z", b"1970-01-01T00:02:08+01:00"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                restart_stop.finished_ns(value)

    def test_exit_identity_cannot_change_during_watch_drain(self):
        self.states["pools"] = "exited 82 false 0 0"
        self.proof.before_drain(240)
        self.finished = b"1970-01-01T00:02:08.000000002Z"
        self.states["watch"] = "exited 0 false 0 0"
        self.proof.observe(219, 96)
        self.assertIsNone(self.proof.confirmed_at)
        self.assertEqual(self.proof.finish(True).veto(), "shutdown_unverified")

    def test_task_stop_stays_latched_and_unreadable_marker_vetoes(self):
        self.marker.return_value = True
        self.proof.before_drain(240)
        self.marker.return_value = False
        self.assertTrue(self.proof.stop_requested())
        self.driver.writer_exit = (81, False)
        self.proof.confirmed_at = self.now
        self.assertEqual(self.proof.finish(True).veto(), "forced_stop")
        unverified = restart_stop.ShutdownProof(self.driver, self.stopping, 7)
        self.marker.side_effect = OSError
        unverified.before_drain(240)
        self.marker.side_effect = None
        unverified.confirmed_at = self.now
        self.assertEqual(unverified.finish(True).veto(), "shutdown_unverified")

    def test_supervisor_term_keeps_its_reason_when_the_wrapper_records_the_signal(self):
        self.proof.before_drain(240)
        self.marker.return_value = True
        self.proof.stopped_by_host(True)
        self.driver.writer_exit = (0, False)
        self.assertEqual(self.proof.finish(True).veto(), "supervisor_stopped_writer")

    def test_operator_signal_cancels_autonomous_exit_wait(self):
        self.states["watch"] = "exited 0 false 0 0"
        with patch.object(restart_stop.time, "sleep", side_effect=lambda _: setattr(self.stopping, "requested", True)):
            self.proof.observe(219, 96)
        self.assertIsNone(self.proof.confirmed_at)
        self.driver.report_writer_exit.assert_not_called()


class Deadline(unittest.TestCase):
    """The publisher and stop marker are independent of Docker's exit observation."""

    def setUp(self):
        from managed import supervision

        self.wall = 100_000
        self.step = 0
        self.stopped = False
        self.requested = False
        self.driver = Mock(started={"pools": "1" * 64})
        self.container = self.driver.started["pools"]
        self.snapshot = dict(runSequence=8, launchOrdinal=0, generation=7, sequence=4,
                             firstFault=None, stopRequested=False, startedAt=90_000,
                             checkedAt=99_000, freshnessDeadlineAt=104_000)
        for obj, name, answer in (
            (supervision.time, "time_ns", lambda: (self.wall + self.step) * 1_000_000),
            (supervision.time, "monotonic_ns", lambda: self.wall * 1_000_000),
            (supervision.signals, "read_private_snapshot", lambda _: b""),
            (supervision.signals, "decode_snapshot", lambda _: dict(self.snapshot)),
        ):
            change = patch.object(obj, name, side_effect=answer)
            change.start()
            self.addCleanup(change.stop)
        self.evidence = supervision.WriterEvidence(supervision.Attempt(8, 0), "/health", self.container, 89_000)
        self.driver.writer_evidence = self.evidence
        self.evidence.admitted(7)

    def wait(self, seconds):
        self.wall += int(seconds * 1000)

    def changed(self, **fields):
        self.snapshot["sequence"] += 1
        self.snapshot.update(checkedAt=self.wall)
        self.snapshot.update(fields)

    def resume(self, inspection=lambda *_: None):
        with patch.object(restart_stop, "inspect", side_effect=inspection):
            return restart_stop.await_renewal(self.driver, self, lambda: self.stopped)

    def test_renewal_ends_the_wait_without_chasing_a_new_deadline(self):
        def renewed(*_):
            self.changed(freshnessDeadlineAt=125_000)
        self.assertTrue(self.resume(renewed))
        self.assertEqual(self.wall, 100_000)

    def test_exit_during_wait_requires_independent_timestamp_proof(self):
        self.wall = 103_900
        def exited(*_):
            self.wall = 104_100
            return b"exited 82 false", 104_000_000_000
        self.assertFalse(self.resume(exited))
        proof = self.evidence.deadline_exit(self.container, 104_000_000_000)
        self.assertEqual(proof, Terminal(7, None, False, 4))

    def test_alive_at_bound_ends_the_wait(self):
        self.assertFalse(self.resume())
        self.assertEqual(self.wall, 105_000)
        self.changed(freshnessDeadlineAt=115_000)
        self.assertFalse(self.resume())
        self.assertEqual(self.wall, 115_000)

    def test_out_of_range_or_absent_declaration_never_waits(self):
        for deadline in (110_001, 100_000, 99_999, None):
            with patch.object(self.evidence, "observed_deadline", return_value=(
                    dict(self.snapshot, freshnessDeadlineAt=deadline) if deadline else None)):
                self.assertFalse(self.resume(lambda *_: self.fail("unexpected wait")))
        self.assertEqual(self.wall, 100_000)

    def test_wrapper_or_supervisor_stop_beats_renewal(self):
        for flag in ("stopped", "requested"):
            def interrupt(*_):
                self.changed(freshnessDeadlineAt=self.snapshot["freshnessDeadlineAt"] + 1000)
                setattr(self, flag, True)
            self.assertFalse(self.resume(interrupt))
            setattr(self, flag, False)

    def test_exact_bound_no_rounding_and_late_inspection(self):
        self.wall = 111_000
        for offset in (-1_000_000_000, 1_000_000_000):
            self.assertIsNotNone(self.evidence.deadline_exit(self.container, 104_000_000_000 + offset))
        for offset in (-1_000_000_001, 1_000_000_001):
            self.assertIsNone(self.evidence.deadline_exit(self.container, 104_000_000_000 + offset))
        self.assertIsNone(self.evidence.deadline_exit("2" * 64, 104_000_000_000))
        self.changed(checkedAt=104_001)
        self.assertIsNone(self.evidence.deadline_exit(self.container, 104_000_000_000))

    def test_clock_step_cannot_be_repaired_by_a_later_read(self):
        self.wall = 105_500
        self.step = 1001
        self.assertIsNone(self.evidence.deadline_exit(self.container, 104_000_000_000))
        self.step = 0
        self.assertIsNone(self.evidence.deadline_exit(self.container, 104_000_000_000))

    def test_conflicting_fault_vetoes_even_an_exact_match(self):
        self.wall = 104_000
        self.changed(firstFault=dict(code="writer_defect", at=103_000))
        self.assertIsNone(self.evidence.deadline_exit(self.container, 104_000_000_000))

    def test_regressed_declaration_is_never_evidence(self):
        self.wall = 103_000
        self.changed(freshnessDeadlineAt=103_000)
        self.assertIsNone(self.evidence.deadline_exit(self.container, 103_000_000_000))

    def retry(self, inspection, *, ready=True, probe_seconds=0, stopped=False):
        self.is_set = lambda: stopped
        self.driver.serving_failure = None
        proof = restart_stop.ShutdownProof(self.driver, self, 7)
        serving = Mock(paused=True, unverified=False)
        def recheck():
            self.assertTrue(serving.paused)
            self.assertEqual(self.driver.probe_deadline, 105)
            self.wall += probe_seconds * 1000
            return ready, False
        serving.observe.side_effect = recheck
        with patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.wall / 1000), \
                patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False), \
                patch.object(restart_stop, "inspect", side_effect=inspection):
            resumed = proof.retry_readiness(serving, 96)
        serving.pause.assert_called_once()
        self.assertIsNone(self.driver.probe_deadline)
        return resumed, serving, proof

    def renew(self, *_):
        self.changed(freshnessDeadlineAt=125_000)

    def test_renewal_requires_a_fresh_positive_observation_and_final_liveness(self):
        resumed, serving, _ = self.retry(self.renew)
        self.assertTrue(resumed)
        serving.observe.assert_called_once()
        self.driver.live.assert_called_once()
        self.driver.admission.assert_called_once_with(7)
        self.assertFalse(serving.paused)
        serving.tell.assert_not_called()

    def test_renewal_does_not_readmit_on_an_unhealthy_recheck(self):
        resumed, serving, _ = self.retry(self.renew, ready=False)
        self.assertFalse(resumed)
        serving.observe.assert_called_once()
        serving.tell.assert_called_once()
        # Whoever stops the pool in that moment needs no reason why it stays closed.
        self.setUp()
        resumed, serving, _ = self.retry(self.renew, ready=False, stopped=True)
        self.assertFalse(resumed)
        serving.tell.assert_not_called()
        self.driver.admission.assert_not_called()

    def test_a_recheck_that_verified_too_little_vetoes_a_replacement(self):
        slow = subprocess.TimeoutExpired("private", 5)
        error, missing = subprocess.CalledProcessError(1, "private"), OSError("private")
        good = {"live": True, "serving_registered": True, "generation": 7}
        for check, failure, unverified in (
            ("live", NoAnswer(error, "inspect"), True), ("live", slow, True),
            ("generation", NoAnswer(error, "database"), True), ("generation", slow, False),
            ("serving_registered", NoAnswer(missing, "serving", "engine"), True),
            ("serving_registered", NoAnswer(error, "serving", "engine"), False), ("serving_registered", slow, False),
            ("status", NoAnswer(missing, "serving", "pools"), True), ("status", NoAnswer(error, "serving", "pools"), False),
        ):
            with self.subTest(check=check, failure=failure):
                self.setUp()
                self.is_set = lambda: False
                self.driver.serving_failure = None
                self.driver.status.side_effect = {"pools": {"protocol": 1, "ready": True}, "ledger": {"state": "ready"},
                                                  "access": {"ready": True}}.get
                for name, answer in good.items():
                    getattr(self.driver, name).side_effect = [answer]
                getattr(self.driver, check).side_effect = failure
                proof = restart_stop.ShutdownProof(self.driver, self, 7)
                with patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.wall / 1000), \
                        patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False), \
                        patch.object(restart_stop, "inspect", side_effect=self.renew), redirect_stderr(StringIO()):
                    self.assertFalse(proof.retry_readiness(Serving(self.driver, self, 7), 96))
                self.driver.admission.assert_not_called()
                self.assertEqual(proof.unverified, unverified)

    def test_a_worker_still_missing_in_the_recheck_does_not_reopen_the_pool(self):
        self.is_set = lambda: False
        self.driver.serving_failure = None
        self.driver.live.return_value = True
        self.driver.serving_registered.return_value = False
        self.driver.missing = ("secrets",)
        self.driver.status.side_effect = {"pools": {"protocol": 1, "ready": True}, "ledger": {"state": "ready"},
                                          "access": {"ready": True}}.get
        self.driver.generation.return_value = 7
        proof = restart_stop.ShutdownProof(self.driver, self, 7)
        with patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.wall / 1000), \
                patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False), \
                patch.object(restart_stop, "inspect", side_effect=self.renew), redirect_stderr(StringIO()):
            self.assertFalse(proof.retry_readiness(Serving(self.driver, self, 7), 96))
        self.driver.admission.assert_not_called()
        self.assertFalse(proof.unverified)

    def test_a_finding_later_in_the_recheck_keeps_the_veto(self):
        self.is_set = lambda: False
        self.driver.serving_failure = None
        self.driver.live.return_value = self.driver.serving_registered.return_value = True
        self.driver.status.side_effect = NoAnswer(OSError("private"), "serving", "pools")
        self.driver.generation.side_effect = GenerationLost
        proof = restart_stop.ShutdownProof(self.driver, self, 7)
        with patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.wall / 1000), \
                patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False), \
                patch.object(restart_stop, "inspect", side_effect=self.renew), redirect_stderr(StringIO()), \
                self.assertRaises(Failed):
            proof.retry_readiness(Serving(self.driver, self, 7), 96)
        self.assertTrue(proof.unverified)

    def test_renewal_cannot_extend_the_recheck_past_the_original_bound(self):
        resumed, serving, _ = self.retry(self.renew, probe_seconds=5)
        self.assertFalse(resumed)
        serving.observe.assert_called_once()
        self.driver.admission.assert_not_called()

    def test_exit_seen_before_drain_must_match_the_next_inspection(self):
        result = b"exited 82 false", 104_000_000_000
        resumed, serving, proof = self.retry(lambda *_: result)
        self.assertFalse(resumed)
        self.assertEqual(proof.exit, result)
        serving.observe.assert_not_called()
        with patch.object(restart_stop, "inspect", return_value=None), \
                patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False):
            proof.before_drain(215)
        self.assertTrue(proof.unverified)

    def test_no_renewal_deducts_wait_from_writer_and_task_without_waiting_twice(self):
        from managed import launch

        resumed, serving, proof = self.retry(lambda *_: None)
        self.assertFalse(resumed)
        self.assertEqual(self.wall, 105_000)
        serving.observe.assert_not_called()
        self.driver.writer_exit = (0, False)
        self.driver.writer_terminal = None
        self.driver.pause_enabled = True
        self.driver.stop.return_value = True
        self.begin = lambda: self.wall / 1000 + 119
        task = launch.Task(self.driver, self)
        task.started = {"watch", "pools"}
        task.proof = proof
        with patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.wall / 1000), \
                patch.object(restart_stop.time, "sleep", side_effect=AssertionError("second wait")), \
                patch.object(restart_stop.signals, "task_stop_requested", create=True, return_value=False), \
                patch.object(restart_stop, "inspect", return_value=None):
            self.assertTrue(task.shutdown(96))
            self.assertEqual(proof.finish(True).veto(), "forced_stop")
        watch, writer = self.driver.stop.call_args_list
        self.assertEqual(watch.args, ("watch", 10, 116))
        self.assertEqual(writer.args, ("pools", 91, 207))
