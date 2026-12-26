"""Stop a pool whose Watch died, on a synthetic Docker and clock."""
from contextlib import redirect_stderr
from io import StringIO
import subprocess
import unittest
from unittest.mock import Mock, patch

from managed import launch
from managed.docker_task import DockerTask
from managed.host_task import SupervisorShutdown
from managed.restart_stop import EXPECTED, ShutdownProof

RUNNING = "running 0 false 0 8"
# Watch posts only while its claim and the writer lease have this long left.
POST_SECONDS = 6.5


class Containers(DockerTask):
    """The real stop and kill, on containers that exist only here."""

    def __init__(self, watch, busy, killable=True, others=None):
        self.now = self.began = 1000
        self.busy, self.killable = busy, killable
        self.started = {role: f"{i:x}" * 64 for i, role in enumerate(sorted(EXPECTED), 1)}
        self.states = {**dict.fromkeys(self.started, RUNNING), "watch": watch, **(others or {})}
        self.died = None if watch == RUNNING else self.now
        self.released = None
        self.killed = []
        self.stopped = []
        self.row = "{ident} {role} {state} 2026-12-26T00:00:00Z"
        self.project = "managed-" + "a" * 24
        self.exited = self.writer_evidence = self.writer_exit = self.writer_terminal = None
        self.failure_cause = self.failure_service = self.serving_failure = None
        self.release_blocked = self.watchdog_reported = False
        self.pause_enabled = True

    def close_admission(self):
        pass

    def end(self, role, state):
        self.states[role] = state + " 0 0"
        if role == "watch":
            self.died = self.now

    def docker(self, command, *args, timeout=5):
        if timeout <= 0:
            raise TimeoutError
        if command == "ps":
            return "\n".join(self.started.values()).encode()
        ident = args[-1]
        role = next(role for role, known in self.started.items() if known == ident)
        running = self.states[role] == RUNNING
        if command == "stop":
            self.stopped.append(role)
        if command == "stop" and running:
            # A running Watch ignores TERM here. The writer ends when it has finished.
            needed = {"pools": self.busy, "watch": float("inf")}.get(role, 0)
            grace = int(args[1])
            self.now += min(needed, grace, timeout)
            if needed > grace or needed >= timeout:
                raise subprocess.TimeoutExpired(command, timeout)
            self.end(role, "exited 0 false")
            if role == "pools":
                self.released = self.now
        elif command == "kill" and running:
            self.killed.append(role)
            if role == "watch" and self.killable == "late":
                self.now += timeout
                raise subprocess.TimeoutExpired(command, timeout)
            if role != "watch" or self.killable:
                self.end(role, "exited 137 false")
        elif command == "wait" and running and self.killable == "late":
            self.now += 1
            self.end("watch", "exited 137 false")
        elif command == "wait" and running:
            self.now += timeout
            raise subprocess.TimeoutExpired(command, timeout)
        elif command == "inspect":
            state = self.states[role]
            if args[1].startswith("{{.State.Status}}"):
                return " ".join(state.split()[:3]).encode()
            return self.row.format(ident=ident, role=role, state=state).encode()
        return b""


class WatchEnd(unittest.TestCase):
    def stop(self, watch, busy=45, *, killable=True, others=None, row=None, gateway=None, drain_ms=90_000, waited=None):
        driver = Containers(watch, busy, killable, others)
        driver.row = row or driver.row
        self.driver = driver
        self.stopping = SupervisorShutdown()
        self.task = launch.Task(driver, self.stopping)
        self.task.started = set(driver.started)
        self.task.proof = ShutdownProof(driver, self.stopping, 7)

        if waited is not None:
            # A look for a renewal has already spent this much of the stop.
            self.stopping.deadline = None
            self.task.proof.wait_started = driver.now - waited

        def advance(seconds):
            driver.now += seconds

        with patch.object(launch.time, "monotonic", side_effect=lambda: driver.now), \
                patch.object(launch.time, "sleep", side_effect=advance), redirect_stderr(StringIO()):
            if gateway:
                driver.gateway = gateway(driver)
                self.task.decisions = Mock(withdrawn=driver.now)
                self.task.decisions.withdraw.side_effect = lambda: driver.stopped.append("gateway")
            clean = self.task.shutdown(launch.writer_seconds(drain_ms))
            # A pool whose Watch died stays down for a person, however well the rest ended.
            self.assertFalse(clean)
            self.assertEqual(self.task.proof.finish(clean).veto(), "shutdown_unverified")
        self.assertLessEqual(driver.now + (waited or 0), self.stopping.deadline)
        return driver

    def finished(self, driver):
        self.assertEqual(driver.writer_exit, (0, False))
        self.assertNotIn("pools", driver.killed)
        self.assertGreaterEqual(driver.released - driver.died, POST_SECONDS)

    def test_a_dead_watch_leaves_the_writer_its_time(self):
        for state in ("exited 1 false 0 0", "exited 137 false 0 0", "exited 137 true 0 0"):
            for busy in (0, 45, 95):
                with self.subTest(state=state, busy=busy):
                    self.finished(self.stop(state, busy))

    def test_a_hanging_watch_is_killed_and_leaves_the_writer_its_time(self):
        driver = self.stop(RUNNING)
        self.assertEqual(driver.killed, ["watch"])
        self.assertEqual(driver.died - driver.began, launch.WATCH_SECONDS)
        self.finished(driver)

    def test_a_hanging_watch_and_a_writer_that_never_ends_stay_in_the_stop_budget(self):
        driver = self.stop(RUNNING, float("inf"))
        self.assertEqual(driver.killed, ["watch", "pools"])
        self.assertIsNone(driver.released)
        self.assertGreater(driver.now - driver.died, 85)

    def test_a_watch_that_ends_only_after_the_kill_returned_counts_as_dead(self):
        driver = self.stop(RUNNING, killable="late")
        self.assertEqual(driver.killed, ["watch"])
        self.assertEqual(driver.died - driver.began, launch.WATCH_SECONDS + 3)
        self.finished(driver)

    def test_a_look_for_a_renewal_before_the_stop_is_charged_to_the_writer(self):
        for watch, left in (("exited 1 false 0 0", 86), (RUNNING, 80)):
            with self.subTest(watch=watch):
                driver = self.stop(watch, float("inf"), waited=10)
                self.assertIn("pools", driver.killed)
                self.assertEqual(driver.now - driver.died - launch.POST_SECONDS, left)

    def test_the_shortest_drain_still_waits_for_the_post(self):
        self.finished(self.stop("exited 1 false 0 0", 0, drain_ms=1))

    def test_an_unverified_end_kills_the_writer_at_once(self):
        cases = {
            "still running": {"watch": RUNNING, "killable": False},
            "another container": {"row": "f" * 64 + " {role} {state} 2026-12-26T00:00:00Z"},
            "another service": {"row": "{ident} access {state} 2026-12-26T00:00:00Z"},
            "restarted": {"watch": "exited 1 false 1 0"},
            "still a process": {"watch": "exited 1 false 0 8"},
            "dead": {"watch": "dead 1 false 0 0"},
            "no answer": {"row": " "},
        }
        for name, case in cases.items():
            with self.subTest(name):
                driver = self.stop(**{"watch": "exited 1 false 0 0", **case})
                self.assertIn("pools", driver.killed)
                self.assertIsNone(driver.released)
                self.assertEqual(driver.writer_exit, (137, False))
                # Watch's own ten seconds, then two for Docker to confirm its end.
                self.assertEqual(driver.now - driver.began, 12 if name == "still running" else 0)

    def test_a_dead_writer_is_not_waited_for(self):
        for code in (0, 81, 82, 137):
            with self.subTest(code=code):
                driver = self.stop("exited 1 false 0 0", others={"pools": f"exited {code} false 0 0"})
                self.assertEqual(driver.now, driver.began)
                self.assertEqual(driver.stopped, ["watch", "ledger", "access", "engine", "proxy"])
                self.assertEqual(driver.writer_exit, (code, False))
                self.assertFalse(self.task.proof.sent_term)

    def test_a_writer_without_the_engine_is_killed_at_once(self):
        driver = self.stop("exited 1 false 0 0", others={"engine": "exited 1 false 0 0"})
        self.assertEqual(driver.now, driver.began)
        self.assertEqual(driver.killed, ["pools"])
        self.assertEqual(driver.stopped, ["watch", "ledger", "access", "engine", "proxy"])

    def gateway(self, starting=True, takes=0):
        def created(driver):
            def wait(seconds):
                driver.stopped.append("wait")
                driver.now += min(takes, seconds)
            return Mock(starting=starting, removed=Mock(wait=Mock(side_effect=wait), is_set=lambda: True))
        return created

    def order(self, driver):
        # Several ways lead to the withdrawal. Only the first one counts.
        return list(dict.fromkeys(driver.stopped))

    def test_gateway_ends_after_the_writer_and_before_the_engine(self):
        for watch in ("exited 1 false 0 0", RUNNING):
            for busy in (0, 45):
                with self.subTest(watch=watch, busy=busy):
                    driver = self.stop(watch, busy, gateway=self.gateway())
                    self.finished(driver)
                    self.assertEqual(self.order(driver), ["watch", "pools", "gateway", "ledger", "access", "wait",
                                                          "engine", "proxy"])

    def test_the_wait_for_gateway_is_short_and_only_for_one_that_started(self):
        for starting, takes, waited in ((True, 1, 1), (True, 60, 5), (False, 60, 0)):
            with self.subTest(starting=starting, takes=takes):
                driver = self.stop("exited 1 false 0 0", 0, gateway=self.gateway(starting, takes))
                self.assertEqual(driver.now - driver.released, waited)

    def test_the_wait_for_gateway_takes_only_time_that_is_left(self):
        driver = self.stop(RUNNING, float("inf"), gateway=self.gateway(takes=60))
        self.assertLessEqual(driver.now, self.stopping.deadline)

    def test_gateway_is_withdrawn_whatever_ends_the_stop(self):
        cases = {
            "an unconfirmed Watch": {"watch": RUNNING, "killable": False},
            "a dead writer": {"watch": "exited 1 false 0 0", "others": {"pools": "exited 82 false 0 0"}},
            "a dead engine": {"watch": "exited 1 false 0 0", "others": {"engine": "exited 1 false 0 0"}},
        }
        for name, case in cases.items():
            with self.subTest(name):
                driver = self.stop(gateway=self.gateway(), **case)
                self.assertLess(driver.stopped.index("gateway"), driver.stopped.index("ledger"))
        for method in ("kill_writer", "stop"):
            with self.subTest(method):
                driver = Containers("exited 1 false 0 0", 0)
                task = launch.Task(driver, SupervisorShutdown())
                task.started = set(driver.started)
                task.decisions = Mock()
                with patch.object(launch, "ended", return_value=False), \
                        patch.object(driver, method, side_effect=KeyboardInterrupt), \
                        redirect_stderr(StringIO()), self.assertRaises(KeyboardInterrupt):
                    task.shutdown(96)
                task.decisions.withdraw.assert_called()


if __name__ == "__main__":
    unittest.main()
