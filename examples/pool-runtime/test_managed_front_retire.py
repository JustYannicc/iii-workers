"""Offline stand-in front timings against the real core shutdown order."""
from threading import Event
import time
import unittest
from unittest.mock import Mock, patch

from managed import front_retire, launch, restart_stop
from managed.front_dispatch import Dispatch
from managed.front_lifecycle import Member
from managed.front_peer import Unverified
from managed.supervision import Terminal
from test_managed_front_lifecycle import IDS, Operations
from test_managed_launch import Driver


class Retirement(unittest.TestCase):
    def test_uncertain_removal_blocks_core_cleanup_after_all_stops(self):
        driver = Driver()
        driver.admission = lambda generation: driver.event("admitted")
        driver.stopping.wait = lambda seconds: driver.stopping.begin()
        front = Mock()
        front.start.side_effect = lambda: driver.event("front start")
        front.withdraw.side_effect = lambda: driver.event("front withdraw")
        def blocked():
            driver.event("front join")
            raise Unverified
        front.join.side_effect = blocked
        result = launch.supervise(driver, driver.stopping, front_factory=lambda *_: front)
        self.assertEqual(result, 1)
        self.assertTrue(driver.release_blocked)
        self.assertEqual([step for step in driver.trace if step.startswith("front")],
                         ["front start", "front withdraw", "front join"])
        self.assertEqual([step for step in driver.trace if not step.startswith("front")][-7:], [
            "closed", "stop watch", "stop pools", "stop ledger", "stop access", "stop engine", "stop proxy",
        ])

    def test_kill_uses_absolute_term_clock_even_after_dispatch_delay(self):
        ops = Mock()
        for delay in (0, 2, 6):
            clock = Mock()
            clock.monotonic.return_value = 50 + delay
            exited = Mock()
            exited.wait.return_value = False
            forced = Event()
            with patch.object(front_retire, "time", clock):
                front_retire.drain(ops, IDS["gateway"], 50, exited, forced)
            exited.wait.assert_called_once_with(max(0, 5 - delay))
            self.assertTrue(forced.is_set())
            ops.kill.assert_called_once_with(IDS["gateway"], 60)
            ops.reset_mock()

    def test_missing_close_confirmation_cannot_authorize_reuse(self):
        ops = Operations(self)
        channel = Mock(phase="permitted")
        channel.poll.side_effect = Unverified()
        members = {role: Member(ident, True) for role, ident in IDS.items()}
        events = []
        self.assertFalse(front_retire.retire(ops, members, channel, time.monotonic(),
                                             lambda *event: events.append(event)))
        self.assertEqual(ops.events, ["TERM", "exit gateway", "remove gateway", "detached",
                                      "stop settings", "exit settings", "remove settings", "released"])
        channel.disconnect.assert_called_once()
        self.assertEqual(events[-1], ("blocked", "fence_unconfirmed"))

    def test_front_waits_for_writer_proof_before_joining_even_on_watch_failure(self):
        for watch_ok in (True, False):
            for allowance in (6, 10):
                with self.subTest(watch_ok=watch_ok, allowance=allowance):
                    self.overlap(watch_ok, allowance)

    def overlap(self, watch_ok, allowance):
        ops = Operations(self)
        front = ops.front
        gateway_waiting, writer_finished, killed = Event(), Event(), Event()
        self.addCleanup(writer_finished.set)
        ops.kill = lambda ident, deadline: killed.set()
        def wait_for_kill(name):
            if name == "exit gateway":
                gateway_waiting.set()
                if not killed.wait(4) or not writer_finished.wait(4):
                    raise TimeoutError
        ops.on_event = wait_for_kill
        driver = Driver()
        driver.health = None
        driver.stop = Mock()
        task = launch.Task(driver, driver.stopping)
        task.decisions = Dispatch(lambda *_: front, driver, 4, ops.stopping)
        ops.command(b"OPEN 1\n")
        self.assertTrue(ops.serving.wait(4))
        task.started = {"watch", "pools", "ledger", "access", "engine", "proxy"}
        proof = task.proof = Mock(wait_started=None, confirmed_at=None)
        proof.observe.side_effect = lambda end, seconds: writer_finished.set()
        def stop(name, seconds, deadline):
            driver.budgets[name] = (seconds, deadline)
            if name == "watch":
                # Gateway stays for the answers the writer still finishes.
                self.assertIsNone(task.decisions.withdrawn)
                self.assertFalse(gateway_waiting.is_set())
                return watch_ok
            if name == "ledger":
                self.assertTrue(writer_finished.is_set())
                self.assertTrue(gateway_waiting.wait(4))
                self.assertTrue(killed.wait(4))
                ops.command(b"CLOSE 2\n")
            return True
        driver.stop.side_effect = stop
        driver.kill_writer = Mock(side_effect=writer_finished.set)
        # Trigger escalation immediately without consuming any of the core clock.
        with patch.object(launch, "WATCH_SECONDS", allowance), patch.object(front_retire, "DRAIN", 0):
            self.assertEqual(task.shutdown(96), watch_ok)
        self.assertTrue(task.decisions.finished())
        self.assertTrue(killed.is_set())
        self.assertEqual(driver.budgets["watch"], (allowance, driver.stopping.deadline - 96
                                                 - launch.CLIENT_SECONDS - launch.COMPOSE_SECONDS))
        self.assertEqual(proof.observe.call_count, int(watch_ok))
        self.assertEqual(driver.kill_writer.call_count, int(not watch_ok))
        if watch_ok:
            self.assertEqual(proof.observe.call_args.args[1], 96)
            remaining, end = driver.budgets["pools"]
            self.assertTrue(0 < remaining <= 96)
            self.assertEqual(end, driver.stopping.deadline - launch.CLIENT_SECONDS - launch.COMPOSE_SECONDS)
        else:
            self.assertNotIn("pools", driver.budgets)
        self.assertEqual(front.history.first, "gateway_killed")

    def test_slow_or_failed_front_cannot_change_original_exit_evidence(self):
        from test_managed_restart_stop import Teardown

        for code in (81, 82):
            for drained in (False, True):
                with self.subTest(code=code, drained=drained):
                    case = Teardown()
                    case.setUp()
                    try:
                        fault = "admission_deadline" if code == 81 else "freshness_expired"
                        terminal = Terminal(7, fault, False, 10)
                        def report(result, ident):
                            case.driver.writer_exit = (code, False)
                            case.driver.writer_terminal = terminal
                        case.driver.report_writer_exit.side_effect = report
                        case.driver.writer_evidence.deadline_exit.return_value = terminal
                        case.states["pools"] = f"exited {code} false 0 0"
                        case.stopping.begin.return_value = case.now + 119
                        task = launch.Task(case.driver, case.stopping)
                        task.proof = case.proof
                        task.started = {"pools", "watch"}
                        task.decisions = Mock()
                        def watch(name, seconds, deadline):
                            task.decisions.withdraw.assert_not_called()
                            task.decisions.join.assert_not_called()
                            if drained:
                                case.states["watch"] = "exited 0 false 0 0"
                            return drained
                        case.driver.stop.side_effect = watch
                        clean = task.shutdown(96)
                        self.assertEqual(clean, drained)
                        if drained:
                            case.driver.report_writer_exit.assert_called_once_with(
                                f"exited {code} false".encode(), case.driver.started["pools"])
                            self.assertEqual(task.proof.confirmed_at, case.now)
                            death = task.proof.finish(clean)
                            self.assertIsNone(death.veto())
                            self.assertEqual(death.exited, (code, False))
                            self.assertEqual(death.declaration, terminal if code == 82 else None)
                        else:
                            case.driver.kill_writer.assert_called_once()
                            case.driver.report_writer_exit.assert_not_called()
                            self.assertEqual(task.proof.finish(clean).veto(), "shutdown_unverified")
                    finally:
                        case.doCleanups()
