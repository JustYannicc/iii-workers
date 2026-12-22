"""Exercise recovery with a clock, a synthetic lease probe and a real host lock."""
from contextlib import ExitStack
from dataclasses import replace
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

from managed import docker_task, host_control as host, restart
from managed.supervision import Terminal

FIRST = "managed-" + "a" * 24
NEXT = "managed-" + "b" * 24
OWNER = str(uuid.uuid4())
FAULT = Terminal(7, "admission_deadline", False, 3)


class Clock:
    requested = False
    now = 0

    def wait(self, seconds):
        self.now += seconds


class Observer:
    failed = False

    def __init__(self):
        self.events = []

    def restart(self, state, cause, stage, **fields):
        self.events.append((state, cause, stage, fields))

    def publish(self):
        pass


class HostPython(unittest.TestCase):
    def test_old_python_refused_before_launch_imports_and_host_lock(self):
        managed = Path(__file__).resolve().parent / "managed"
        for command in ("launch.py", "installed.py", "host_control.py"):
            result = subprocess.run([
                sys.executable, "-IBS", "-c",
                "import runpy, sys; sys.version_info = (3, 9); runpy.run_path(sys.argv[1], run_name='__main__')",
                managed / command, "--help",
            ], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")
            self.assertEqual(result.stderr, "The managed pool host requires Python 3.10 or newer.\n")


class Restart(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.control = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve() / "control"
        stack.callback(os.umask, os.umask(0o077))
        stack.enter_context(patch.object(host, "ROOT", self.control))
        stack.enter_context(patch.object(host, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(docker_task, "command", return_value=b""))
        self.clock = Clock()
        stack.enter_context(patch.object(restart.time, "monotonic", side_effect=lambda: self.clock.now))
        self.control_run = stack.enter_context(host.running(FIRST))
        self.observer = Observer()
        self.death = restart.Death(7, FAULT, (81, False), 0, True, False, False)
        self.probes = []

    def state(self):
        return json.loads((self.control / "control.json").read_bytes())

    def contender(self):
        before = self.state()
        with self.assertRaisesRegex(host.Refused, "host lock"), host.running(NEXT):
            self.fail("concurrent launch")
        self.assertEqual(before, self.state())

    def recover(self, answer="expired", **changes):
        self.contender()
        def probe(generation, seconds):
            self.contender()
            self.assertEqual(generation, 7)
            self.assertTrue(0 < seconds <= 7)
            self.probes.append(self.clock.now)
            return answer() if callable(answer) else answer
        retry = restart.Recovery(self.control_run, self.observer, self.clock, replace(self.death, **changes))
        result = retry.wait(probe)
        self.contender()
        return retry if result else None

    def test_minute_nine_uses_one_launch_only_after_proof(self):
        retry = self.recover(lambda: "database_unavailable" if self.clock.now < 540 else "expired")
        self.assertEqual(self.probes[:6], [30, 32, 36, 44, 60, 90])
        self.assertEqual(self.probes[-1], 540)
        self.assertEqual(self.control_run.launches, 0)
        self.assertTrue(retry.start(NEXT, OWNER))
        self.assertEqual(self.state()["project"], NEXT)
        self.assertEqual(self.state()["launches"], 1)
        self.assertEqual(self.control_run.attempt.previous_owner, OWNER)
        self.assertNotIn(OWNER, str(self.state()))
        retry.ready(8)
        self.assertEqual(self.state()["recovered"], 1)
        self.assertEqual(self.observer.events[-1][:2], ("restart_recovered", "admission_deadline"))

    def test_minute_sixteen_is_too_late_and_does_not_spend_a_launch(self):
        for cause in ("database_unavailable", "lease_wait", "lock_busy"):
            self.clock.now = 0
            self.assertIsNone(self.recover(lambda: cause if self.clock.now < 960 else "expired"))
            self.assertEqual(self.clock.now, 900)
            self.assertLess(self.probes[-1], 900)
            self.assertEqual(self.state()["launches"], 0)
            self.assertEqual(self.observer.events[-1][:2],
                             ("restart_exhausted", "database_timeout" if cause == "database_unavailable"
                              else "lease_timeout"))

    def test_no_retry_on_ambiguous_permanent_or_competing_lease(self):
        for answer in ("competitor", "lease_inconsistent", "timeout", None, "error"):
            self.probes.clear()
            self.assertIsNone(self.recover(answer))
            self.assertEqual(len(self.probes), 1)
            self.assertEqual(self.observer.events[-1][0], "restart_blocked")

    def test_late_proof_or_operator_stop_never_launches(self):
        def late():
            self.clock.now += 901
            return "expired"
        self.assertIsNone(self.recover(late))
        self.clock.now = 0
        def stop():
            self.clock.requested = True
            return "expired"
        self.assertIsNone(self.recover(stop))
        self.assertEqual(self.state()["launches"], 0)

    def test_fault_and_exit_must_agree_with_verified_autonomous_shutdown(self):
        for change in (dict(terminal=None), dict(terminal=replace(FAULT, generation=8)),
                       dict(terminal=replace(FAULT, stop_requested=True)),
                       dict(terminal=replace(FAULT, first_fault="writer_defect")),
                       dict(terminal=replace(FAULT, first_fault="renewal_unconfirmed")),
                       dict(terminal=replace(FAULT, first_fault=None)),
                       dict(exited=None), dict(exited=(81, True)), dict(confirmed_at=None),
                       dict(drained=False), dict(sent_term=True),
                       *(dict(exited=(code, False)) for code in (0, 1, 73, 82, 83, 84, 130, 137, 143))):
            with self.subTest(change=change):
                self.assertIsNone(self.recover(**change))
                self.assertEqual(self.observer.events[-1][0], "restart_blocked")
        self.assertFalse(self.probes)

    def test_confirmed_supervisor_term_has_its_own_reason(self):
        self.assertIsNone(self.recover(grace_expired=True, sent_term=True, exited=(0, False),
                                       terminal=replace(FAULT, first_fault=None, stop_requested=True)))
        self.assertEqual(self.observer.events[-1][:3], ("restart_blocked", "supervisor_stopped_writer", "drain"))
        self.assertIsNone(self.recover(grace_expired=True, sent_term=True, exited=None))
        self.assertEqual(self.observer.events[-1][1], "shutdown_unverified")

    def test_lease_loss_requires_proof_before_naming_own_expiry(self):
        terminal = replace(FAULT, first_fault="lease_lost")
        self.assertIsNone(self.recover("competitor", terminal=terminal))
        self.assertFalse(any(row[3]["trigger"] for row in self.observer.events))
        retry = self.recover(terminal=terminal)
        self.assertTrue(retry.start(NEXT, OWNER))
        self.assertEqual(self.observer.events[-1][1], "own_expired")

    def test_only_an_expired_predecessor_confirms_the_declared_deadline(self):
        declaration = Terminal(7, None, False, 9)
        evidence = dict(exited=(82, False), terminal=None, declaration=declaration, grace_expired=True)
        self.assertIsNone(self.recover("competitor", **evidence))
        self.assertFalse(any(row[3]["trigger"] for row in self.observer.events))
        retry = self.recover(**evidence)
        self.assertTrue(retry.start(NEXT, OWNER))
        self.assertEqual(self.observer.events[-1][:2], ("restart_starting", "freshness_deadline_declared"))

    def test_conflicting_or_unexplained_deadlines_cannot_even_probe(self):
        fault = Terminal(7, "freshness_expired", False, 9)
        for declaration, terminal in (
            (None, fault), (fault, FAULT), (replace(fault, generation=8), None),
            (replace(fault, stop_requested=True), None), (fault, replace(fault, stop_requested=True)),
            (replace(fault, first_fault="writer_defect"), None),
        ):
            with self.subTest(declaration=declaration, terminal=terminal):
                self.assertIsNone(self.recover(exited=(82, False), terminal=terminal, declaration=declaration))
        self.assertFalse(self.probes)

    def test_publishing_failure_or_stop_prevents_launch(self):
        retry = self.recover()
        with patch.object(self.observer, "publish", side_effect=lambda: setattr(self.observer, "failed", True)):
            self.assertFalse(retry.start(NEXT, OWNER))
        self.assertEqual(self.state()["launches"], 1)
        self.assertIsNone(self.recover())
        self.assertEqual(self.state()["recovered"], 0)

    def test_budget_requires_six_healthy_hours_on_one_attempt(self):
        for number in range(3):
            retry = self.recover()
            self.assertTrue(retry.start("managed-" + str(number) * 24, OWNER))
            retry.ready(8)
        self.assertIsNone(self.recover())
        self.assertEqual(self.observer.events[-1][:2], ("restart_exhausted", "attempt_limit"))
        health = restart.Health(self.control_run)
        health.verified()
        self.clock.now += 21600
        health.verified()  # no observations during this interval
        self.assertEqual(self.control_run.launches, 3)
        for _ in range(719):
            self.clock.now += 30
            health.verified()
        health.interrupted()
        self.clock.now += 30
        health.verified()
        self.assertEqual(self.control_run.launches, 3)
        for _ in range(720):
            self.clock.now += 30
            health.verified()
        self.assertEqual(self.state()["launches"], 0)
        self.assertEqual((self.control_run.launch_ordinal, self.control_run.recovered), (3, 3))
