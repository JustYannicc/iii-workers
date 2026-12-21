"""Require positive proof of death of the original writer and all its peers."""
import unittest
from unittest.mock import Mock, patch

from managed import restart_stop
from managed.supervision import Terminal


class Teardown(unittest.TestCase):
    def setUp(self):
        self.now = 123
        clock = patch.object(restart_stop.time, "monotonic", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.stopping = Mock(requested=False)
        self.driver = Mock(serving_failure="database_grace_expired", pause_enabled=True,
                           project="managed-" + "a" * 24, writer_exit=None, writer_terminal=None)
        self.driver.started = {role: str(i) * 64 for i, role in enumerate(sorted(restart_stop.EXPECTED))}
        self.driver.docker.side_effect = self.docker
        self.driver.report_writer_exit.side_effect = self.exited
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
        self.assertEqual(command, "inspect")
        return "\n".join(f"{ident} {self.states[name]}" for name, ident in self.driver.started.items()).encode()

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
        self.assertIsNone(self.proof.finish(True).veto())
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

    def test_operator_signal_cancels_autonomous_exit_wait(self):
        self.states["watch"] = "exited 0 false 0 0"
        with patch.object(restart_stop.time, "sleep", side_effect=lambda _: setattr(self.stopping, "requested", True)):
            self.proof.observe(219, 96)
        self.assertIsNone(self.proof.confirmed_at)
        self.driver.report_writer_exit.assert_not_called()
