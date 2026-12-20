"""Exercise the supervisor with a synthetic clock and no child processes."""

import signal
import subprocess
import unittest
from unittest.mock import patch

import supervise


class Child:
    def __init__(self, name, clock):
        self.name = name
        self.clock = clock
        self.events = clock.events
        self.status = 0
        self.killed = False
        self.stuck = False
        self.exited = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        # Popen.__exit__ also waits when signaling a live child failed.
        if self.exited is None:
            raise AssertionError("implicit unbounded wait")

    def poll(self):
        return self.exited

    def terminate(self):
        self.events.append((self.name, "terminate"))

    def wait(self, timeout=None):
        self.events.append((self.name, "wait", timeout))
        if timeout is None:
            raise AssertionError("unbounded wait")
        if self.stuck or (self.status is None and not self.killed):
            self.clock.elapsed += timeout
            raise subprocess.TimeoutExpired(self.name, timeout)
        self.exited = -9 if self.killed else self.status
        return self.exited

    def kill(self):
        self.events.append((self.name, "kill"))
        self.killed = True


class Shutdown(unittest.TestCase):
    def setUp(self):
        self.reset_children()

    def reset_children(self):
        self.events = []
        self.engine = Child("compose", self)
        self.gateway = Child("gateway", self)
        self.handlers = {}
        self.elapsed = 0
        self.steps = []

    def request(self, event=signal.SIGTERM):
        self.handlers[event](event, None)

    def wait(self, seconds):
        self.assertEqual(seconds, 10)
        if self.stopping.is_set():
            return True
        self.steps.append("wait")
        self.request()
        return True

    def supervise(self, interrupt=None, during=None, registered=True):
        def step(name):
            self.steps.append(name)
            if name == interrupt:
                self.request()
                if during:
                    during()

        def probe(path):
            self.assertEqual(path, "/readyz")
            step("probe")
            self.elapsed += 10
            return False

        def metrics(service, ready, watch, now):
            self.assertEqual((ready, now), (False, 10_000))
            step("metrics")
            return {}

        def dependencies(engine, stopping, proxy, project):
            self.stopping = stopping
            stopping.wait = self.wait
            return registered

        with patch.dict("os.environ", {"POOL_NAME": "test", "POOL_PROXY_SOCKET": "fixture"}), \
                patch("supervise.sys.argv", ["supervise.py"]), \
                patch("supervise.signal.signal", side_effect=self.handlers.__setitem__), \
                patch("supervise.time.monotonic", side_effect=lambda: self.elapsed), \
                patch("supervise.subprocess.Popen", side_effect=[self.engine, self.gateway]) as spawn, \
                patch("supervise.time.time_ns", side_effect=lambda: self.elapsed * 10**9), \
                patch("supervise.Availability") as availability, \
                patch("supervise.print", create=True, side_effect=lambda *args, **kwargs: step("print")), \
                patch.multiple(supervise, check_report_zone=lambda *args: None,
                               require_restored_vault=lambda *args: None, prepare=lambda *args: "owner",
                               await_dependencies=dependencies,
                               probe=probe, metrics=metrics):
            availability.return_value.observe.side_effect = lambda *args: step("observe")
            result = supervise.main()
            self.assertEqual(spawn.call_count, 2 if registered else 1)
            return result

    def test_orderly_exit_stops_gateway_before_compose(self):
        self.assertEqual(self.supervise(), 0)
        self.assertEqual(self.steps, ["probe", "observe", "metrics", "print", "wait"])
        self.assertEqual(self.events, [
            ("gateway", "terminate"), ("gateway", "wait", 96),
            ("compose", "terminate"), ("compose", "wait", 8),
        ])

    def test_interrupt_skips_remaining_monitoring(self):
        phases = ["probe", "observe", "metrics", "print"]
        for index, phase in enumerate(phases):
            with self.subTest(phase=phase):
                self.reset_children()
                self.assertEqual(self.supervise(phase), 0)
                self.assertEqual(self.steps, phases[:index + 1])
                self.assertEqual(self.gateway.exited, 0)
                self.assertEqual(self.engine.exited, 0)

    def test_stop_during_poll_skips_the_probe(self):
        def poll():
            self.request()

        self.gateway.poll = poll
        self.assertEqual(self.supervise(), 0)
        self.assertEqual(self.steps, [])
        self.assertEqual(self.gateway.exited, 0)
        self.assertEqual(self.engine.exited, 0)

    def test_failure_during_termination_of_either_child(self):
        for child in ("gateway", "engine"):
            for status in (1, -15, 130, 143):
                with self.subTest(child=child, status=status):
                    self.reset_children()
                    getattr(self, child).status = status
                    self.assertEqual(self.supervise(), 1)
                    self.assertIsNotNone(self.gateway.exited)
                    self.assertIsNotNone(self.engine.exited)

    def test_forced_stop_of_either_child_kills_and_reaps_in_order(self):
        for gateway, compose in ((None, 0), (0, None), (None, None)):
            with self.subTest(gateway=gateway, compose=compose):
                self.reset_children()
                self.gateway.status = gateway
                self.engine.status = compose
                self.assertEqual(self.supervise(), 1)
                expected = []
                elapsed = 0
                for child, seconds, deadline in ((self.gateway, 96, 111), (self.engine, 8, 119)):
                    expected.extend([(child.name, "terminate"), (child.name, "wait", seconds)])
                    if child.status is None:
                        elapsed += seconds
                        expected.extend([(child.name, "kill"), (child.name, "wait", deadline - elapsed)])
                self.assertEqual(self.events, expected)

    def test_failure_during_last_probe_is_not_lost(self):
        for child in ("gateway", "engine"):
            with self.subTest(child=child):
                self.reset_children()
                failed = getattr(self, child)
                self.assertEqual(self.supervise("probe", lambda child=failed: setattr(child, "exited", 7)), 1)
                self.assertNotIn((failed.name, "terminate"), self.events)
                self.assertIsNotNone(self.gateway.exited)
                self.assertIsNotNone(self.engine.exited)

    def test_zero_exit_during_requested_shutdown_needs_no_second_signal(self):
        self.assertEqual(self.supervise("probe", lambda: setattr(self.gateway, "exited", 0)), 0)
        self.assertEqual(self.events, [("compose", "terminate"), ("compose", "wait", 8)])

    def test_unexpected_clean_exit_still_fails(self):
        self.gateway.exited = 0
        self.assertEqual(self.supervise(), 1)
        self.assertEqual(self.steps, [])
        self.assertEqual(self.engine.exited, 0)

    def test_timeout_still_fails_if_the_child_exits_zero_before_kill(self):
        def wait_for_exit(timeout):
            if not self.gateway.killed:
                raise subprocess.TimeoutExpired("gateway", timeout)
            self.gateway.exited = 0
            return 0

        with patch.object(self.gateway, "wait", side_effect=wait_for_exit) as wait:
            self.assertEqual(self.supervise(), 1)
        self.assertIn(("gateway", "kill"), self.events)
        self.assertEqual(wait.call_count, 2)
        self.assertEqual(self.engine.exited, 0)

    def test_cleanup_after_output_error_preserves_exception(self):
        def broken():
            raise BrokenPipeError()

        self.gateway.status = None
        with self.assertRaises(BrokenPipeError):
            self.supervise("print", broken)
        self.assertEqual(self.gateway.exited, -9)
        self.assertEqual(self.engine.exited, 0)

    def test_gateway_stop_error_does_not_skip_compose_cleanup(self):
        with patch.object(self.gateway, "terminate", side_effect=OSError), self.assertRaises(OSError):
            self.supervise()
        self.assertEqual(self.gateway.exited, -9)
        self.assertEqual(self.engine.exited, 0)

    def test_startup_failure_still_stops_compose(self):
        self.assertEqual(self.supervise(registered=False), 1)
        self.assertEqual(self.events, [("compose", "terminate"), ("compose", "wait", 8)])

    def test_stuck_reaps_share_the_first_signal_deadline(self):
        def delayed_output():
            self.elapsed += 20
            self.request(signal.SIGINT)

        self.gateway.stuck = self.engine.stuck = True
        self.assertEqual(self.supervise("print", delayed_output), 1)
        self.assertEqual(self.events, [
            ("gateway", "terminate"), ("gateway", "wait", 91),
            ("gateway", "kill"), ("gateway", "wait", 0),
            ("compose", "terminate"), ("compose", "wait", 8),
            ("compose", "kill"), ("compose", "wait", 0),
        ])
        self.assertEqual(self.elapsed, 10 + 119)

    def test_probe_and_gateway_reap_leave_compose_time_to_stop(self):
        self.gateway.stuck = True
        self.assertEqual(self.supervise("probe"), 1)
        self.assertIn(("gateway", "wait", 5), self.events)
        self.assertEqual(self.events[-2:], [("compose", "terminate"), ("compose", "wait", 8)])
        self.assertEqual(self.elapsed, 111)

    def test_no_success_after_deadline_even_with_two_zero_exits(self):
        def late():
            self.elapsed += 120

        self.assertEqual(self.supervise("print", late), 1)
        self.assertEqual(self.elapsed, 130)
        self.assertEqual(self.engine.exited, 0)
        self.assertEqual(self.gateway.exited, 0)

    def test_exception_cleanup_does_not_restart_the_clock(self):
        def broken():
            self.elapsed += 30
            raise BrokenPipeError()

        self.gateway.stuck = self.engine.stuck = True
        with self.assertRaises(BrokenPipeError):
            self.supervise("print", broken)
        self.assertEqual(self.elapsed, 10 + 119)

    def test_failed_kill_cannot_block_compose_cleanup(self):
        self.gateway.stuck = True
        with patch.object(self.gateway, "kill", side_effect=OSError), self.assertRaises(OSError):
            self.supervise()
        self.assertEqual(self.engine.exited, 0)

    def test_cleanup_without_a_signal_starts_one_budget(self):
        def broken(*args):
            raise BrokenPipeError()

        self.gateway.stuck = self.engine.stuck = True
        with patch.object(supervise, "report_health", side_effect=broken), self.assertRaises(BrokenPipeError):
            self.supervise()
        self.assertEqual(self.elapsed, 119)

    def test_idle_wait_expires_or_yields_to_a_shutdown_request(self):
        stopping = supervise.Shutdown()

        def sleep(seconds):
            self.assertGreater(seconds, 0)
            self.assertLessEqual(seconds, 0.1)
            self.elapsed += seconds
            if self.elapsed > 0.25:
                stopping.begin()

        with patch("supervise.time.monotonic", side_effect=lambda: self.elapsed), \
                patch("supervise.time.sleep", side_effect=sleep):
            stopping.wait(0.25)
            self.assertEqual(self.elapsed, 0.25)
            self.assertFalse(stopping.is_set())
            stopping.wait(10)
            self.assertTrue(stopping.is_set())
            self.assertLessEqual(self.elapsed, 0.35)
