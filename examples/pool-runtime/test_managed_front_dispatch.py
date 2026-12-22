"""Exercise optional front failures at the launcher boundary, without Docker."""
from contextlib import redirect_stderr
from io import StringIO
import json
import os
import socket
from pathlib import Path
import tempfile
from threading import Event
import time
import unittest
from unittest.mock import Mock, patch

from managed import front_dispatch, host_control, launch, restart_stop
from managed.front_dispatch import Dispatch
from managed.supervision import Attempt
from test_managed_front_lifecycle import Operations
from test_managed_launch import Driver
import test_managed_restart_stop


def admitted():
    driver = Driver()
    driver.admission = lambda generation: driver.event("admitted")
    driver.stopping.wait = lambda seconds: driver.stopping.begin()
    driver.supervision = Attempt(12, 0)
    return driver


class Isolation(unittest.TestCase):
    def shutdown(self, fault):
        case = test_managed_restart_stop.Teardown()
        case.setUp()
        release, entered = Event(), Event()
        try:
            driver, stopping = case.driver, case.stopping
            stopping.begin.return_value = case.now + 119
            task = launch.Task(driver, stopping)
            task.proof = case.proof
            task.started = set(driver.started)
            front = Mock()
            def withdraw():
                entered.set()
                if fault == "raise":
                    raise RuntimeError
                if not release.wait(4):
                    raise TimeoutError
            front.withdraw.side_effect = withdraw
            if fault:
                task.decisions = Dispatch(lambda *_: front, driver, 7, stopping)
            def stop(name, seconds, deadline):
                if name == "watch":
                    case.states["watch"] = "exited 0 false 0 0"
                if name == "pools":
                    driver.writer_exit = (0, False)
                return True
            driver.stop.side_effect = stop
            driver.writer_evidence.observe.return_value = None
            driver.serving_failure = None
            task.proof.grace = False
            with patch.object(case.proof, "observe", wraps=case.proof.observe) as proof:
                clean = task.shutdown(96)
                self.assertTrue(clean)
                self.assertEqual([args.args[0] for args in driver.stop.call_args_list],
                                 ["watch", "pools", "ledger", "access", "engine", "proxy"])
                death = task.proof.finish(clean)
                self.assertTrue(death.drained)
                self.assertTrue(death.sent_term)
                if fault:
                    self.assertTrue(entered.wait(2))
                    if fault == "hang":
                        self.assertTrue(task.decisions.worker.is_alive())
                        front.join.assert_not_called()
                    release.set()
                    self.assertEqual(task.decisions.finished(), fault == "hang")
                return driver.stop.call_args_list, proof.call_args_list, death
        finally:
            release.set()
            case.doCleanups()

    def test_withdraw_cannot_change_core_stops_deadlines_or_writer_proof(self):
        expected = self.shutdown(None)
        for fault in ("raise", "hang"):
            with self.subTest(fault=fault):
                self.assertEqual(self.shutdown(fault), expected)

    def test_hung_join_exhausts_only_the_remaining_front_deadline(self):
        driver = admitted()
        front, entered, release = Mock(), Event(), Event()
        def stuck():
            entered.set()
            release.wait(5)
        front.join.side_effect = stuck
        errors = StringIO()
        self.assertEqual(front_dispatch.FINAL_END, 25)
        try:
            with patch.object(front_dispatch, "FINAL_END", 0.1), redirect_stderr(errors):
                started = time.monotonic()
                code = launch.supervise(driver, driver.stopping, front_factory=lambda *_: front)
                self.assertLess(time.monotonic() - started, 3)
            self.assertTrue(entered.is_set() and front.decisions.worker.is_alive())
            self.assertTrue(driver.release_blocked)
            self.assertEqual(code, 1)
            self.assertEqual(driver.trace[-1], "stop proxy")
            self.assertEqual(errors.getvalue(), "Gateway front cleanup unverified. Preserve task volumes.\n")
        finally:
            release.set()
            front.decisions.worker.join(2)

    def test_late_join_is_not_success_even_if_the_core_takes_longer(self):
        for elapsed in (24, 25):
            with self.subTest(elapsed=elapsed), patch.object(front_dispatch, "time") as clock:
                clock.monotonic.return_value = 100
                front = Mock()
                def complete():
                    clock.monotonic.return_value = 100 + elapsed
                front.join.side_effect = complete
                driver = admitted()
                decisions = Dispatch(lambda *_: front, driver, 7, driver.stopping)
                decisions.withdraw()
                decisions.worker.join(2)
                self.assertFalse(decisions.worker.is_alive())
                clock.monotonic.return_value = 200
                self.assertEqual(decisions.finished(), elapsed < 25)

    def test_pause_faults_follow_suspension_and_cannot_hold_readmission(self):
        for fault in ("raise", "hang"):
            with self.subTest(fault=fault):
                driver, front = admitted(), Mock()
                entered, release = Event(), Event()
                driver.suspend_admission = lambda: driver.event("paused")
                def pause(decided):
                    driver.event("front pause")
                    entered.set()
                    if fault == "raise":
                        raise RuntimeError
                    release.wait(4)
                front.pause.side_effect = pause
                decisions = Dispatch(lambda *_: front, driver, 7, driver.stopping)
                serving = launch.Serving(driver, driver.stopping, 7, decisions=decisions)
                try:
                    started = time.monotonic()
                    serving.pause()
                    self.assertLess(time.monotonic() - started, 2)
                    self.assertTrue(entered.wait(2))
                    self.assertEqual(driver.trace, ["paused", "front pause"])
                    self.assertFalse(decisions.permitted())
                    serving.observe = lambda: (True, False)
                    serving.check()
                    self.assertFalse(serving.paused)
                    self.assertEqual(driver.trace[-1], "admitted")
                    self.assertFalse(driver.stopping.is_set() or decisions.permitted())
                    if fault == "hang":
                        front.resume.assert_not_called()
                finally:
                    decisions.withdraw()
                    release.set()
                    decisions.worker.join(2)
                front.withdraw.assert_called_once()

    def test_resume_failures_do_not_escape_either_readmission_path(self):
        for retry in (False, True):
            for fault in ("raise", "hang"):
                with self.subTest(retry=retry, fault=fault):
                    self.readmission(retry, fault)

    def readmission(self, retry, fault):
        driver, front = admitted(), Mock()
        driver.health = Mock()
        driver.serving_failure = None
        driver.startup_deadline = driver.recovery = None
        driver.run_files, driver.task, driver.observer = Mock(), Mock(), Mock()
        driver.pause_enabled = True
        driver.suspend_admission = lambda: driver.event("paused")
        entered, release = Event(), Event()
        def resume(generation):
            entered.set()
            if fault == "hang" and not release.wait(4):
                driver.event("blocked serving")
            raise RuntimeError
        front.resume.side_effect = resume
        def check(serving):
            serving.pause()
            if retry:
                raise launch.Failed("expired", "readiness_grace_expired")
            serving.observe = lambda: (True, False)
            original(serving)
        def renewed(serving, writer):
            driver.admission(7)
            serving.paused = False
            return True
        def tick(seconds):
            if driver.trace.count("admitted") == 2:
                self.assertTrue(entered.wait(2))
                self.assertFalse(front.decisions.permitted())
                self.assertFalse(driver.stopping.is_set())
                self.assertEqual(driver.health.verified.call_count, 2)
                driver.event("still serving")
                release.set()
                driver.stopping.begin()
        driver.stopping.wait = tick
        original = launch.Serving.check
        task = launch.Task(driver, driver.stopping, front_factory=lambda *_: front)
        try:
            with patch.object(launch.Serving, "check", check), redirect_stderr(StringIO()), \
                    patch.object(restart_stop.ShutdownProof, "retry_readiness", side_effect=renewed):
                task.run(96)
            self.assertEqual(driver.trace[-3:], ["paused", "admitted", "still serving"])
        finally:
            release.set()
            task.decisions.withdraw()
            task.decisions.worker.join(2)
        front.resume.assert_called_once_with(7)
        front.withdraw.assert_called_once()
        self.assertTrue(task.decisions.failed)

    def test_raising_resume_after_local_restore_cannot_open_the_stream(self):
        ops = Operations(self)
        real_resume = ops.front.resume
        def fail(generation):
            real_resume(generation)
            raise RuntimeError
        ops.front.resume = fail
        decisions = Dispatch(lambda *_: ops.front, admitted(), 4, ops.stopping)
        ops.command(b"OPEN 1\n")
        self.assertTrue(ops.serving.wait(4))
        decisions.pause()
        ops.command(b"PAUSE 2\n")
        self.assertTrue(ops.paused.wait(4))
        decisions.resume(4)
        ops.command(b"CLOSE 3\n")
        decisions.worker.join(4)
        self.assertFalse(ops.front.available or decisions.permitted())
        self.assertTrue(decisions.failed)
        self.assertTrue(ops.front.released)

    def test_withdrawal_during_final_socket_read_spends_no_permission(self):
        for resume in (False, True):
            with self.subTest(resume=resume):
                ops = Operations(self)
                stream = Mock(wraps=ops.stream)
                def read(size, flags=0):
                    if flags == socket.MSG_PEEK and (not resume or ops.paused.is_set()):
                        ops.front.decisions.withdraw()
                    return ops.stream.recv(size, flags)
                stream.recv.side_effect = read
                def intercept(name):
                    if name == "probe":
                        ops.front.channel.stream = stream
                ops.on_event = intercept
                decisions = Dispatch(lambda *_: ops.front, admitted(), 4, ops.stopping)
                if resume:
                    ops.command(b"OPEN 1\n")
                    self.assertTrue(ops.serving.wait(4))
                    decisions.pause()
                    ops.command(b"PAUSE 2\n")
                    self.assertTrue(ops.paused.wait(4))
                    decisions.resume(4)
                ops.command(b"CLOSE 3\n" if resume else b"CLOSE 1\n")
                self.assertTrue(decisions.finished())
                self.assertFalse(ops.front.available)

    def test_factory_and_start_failure_are_visible_in_private_history(self):
        for stage in ("factory", "start"):
            with self.subTest(stage=stage), tempfile.TemporaryDirectory() as folder, \
                    patch.object(host_control, "ADMIN", os.geteuid()), \
                    patch.object(host_control, "ROOT", Path(folder).resolve() / "control"):
                host_control.ROOT.mkdir(mode=0o700)
                driver, front, errors = admitted(), Mock(), StringIO()
                factory = Mock(return_value=front)
                target = factory if stage == "factory" else front.start
                target.side_effect = RuntimeError("private detail")
                with redirect_stderr(errors):
                    result = launch.supervise(driver, driver.stopping, front_factory=factory)
                self.assertEqual(result, 1)
                self.assertEqual(driver.trace[-1], "stop proxy")
                self.assertIn("Gateway front unavailable. Check front startup.", errors.getvalue())
                path = host_control.ROOT / "operator/front.json"
                value = json.loads(path.read_bytes())
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual((value["runSequence"], value["launchOrdinal"], value["generation"]), (12, 0, 7))
                self.assertFalse(value["available"])
                self.assertEqual(value["firstAlarm"], "start_failed")
                self.assertEqual(value["history"][-1]["phase"], "blocked")
                self.assertNotIn("private detail", errors.getvalue() + path.read_text())
