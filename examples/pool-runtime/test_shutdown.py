"""Exercise the supervisor with a synthetic clock and no child processes."""

import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import supervise


class Child:
    def __init__(self, name, events):
        self.name = name
        self.events = events
        self.status = 0
        self.exited = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def poll(self):
        return self.exited

    def terminate(self):
        self.events.append((self.name, "terminate"))

    def wait(self, timeout=None):
        self.events.append((self.name, "wait", timeout))
        if timeout is not None and self.status is None:
            raise subprocess.TimeoutExpired(self.name, timeout)
        self.exited = self.status if timeout is not None else -9
        return self.exited

    def kill(self):
        self.events.append((self.name, "kill"))


class Shutdown(unittest.TestCase):
    def setUp(self):
        self.reset_children()

    def reset_children(self):
        self.events = []
        self.engine = Child("compose", self.events)
        self.gateway = Child("gateway", self.events)
        self.stopping = False
        self.elapsed = 0
        self.steps = []

    def is_set(self):
        return self.stopping

    def wait(self, seconds):
        self.assertEqual(seconds, 10)
        if self.stopping:
            return True
        self.steps.append("wait")
        self.stopping = True
        return True

    def supervise(self, interrupt=None, during=None, registered=True):
        def step(name):
            self.steps.append(name)
            if name == interrupt:
                self.stopping = True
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

        root = Path("fixture")
        with patch.dict("os.environ", {"POOL_PROXY_SOCKET": "fixture"}), \
                patch("supervise.subprocess.Popen", side_effect=[self.engine, self.gateway]) as spawn, \
                patch("supervise.time.time_ns", side_effect=lambda: self.elapsed * 10**9), \
                patch("supervise.Availability") as availability, \
                patch("supervise.print", create=True, side_effect=lambda *args, **kwargs: step("print")), \
                patch.multiple(supervise, check_report_zone=lambda *args: None,
                               prepare=lambda *args: "owner", await_dependencies=lambda *args: registered,
                               probe=probe, metrics=metrics):
            availability.return_value.observe.side_effect = lambda *args: step("observe")
            result = supervise.supervise("test", root, root, root, ["gateway"], self, root)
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
            self.stopping = True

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
                for child, seconds in ((self.gateway, 96), (self.engine, 8)):
                    expected.extend([(child.name, "terminate"), (child.name, "wait", seconds)])
                    if child.status is None:
                        expected.extend([(child.name, "kill"), (child.name, "wait", None)])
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
        with patch.object(self.gateway, "wait", side_effect=[subprocess.TimeoutExpired("gateway", 96), 0]) as wait:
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
        self.assertEqual(self.engine.exited, 0)

    def test_startup_failure_still_stops_compose(self):
        self.assertEqual(self.supervise(registered=False), 1)
        self.assertEqual(self.events, [("compose", "terminate"), ("compose", "wait", 8)])
