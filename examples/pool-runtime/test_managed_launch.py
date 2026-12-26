"""Exercise the supervisor with a synthetic driver and the real stop clock."""
from contextlib import redirect_stderr
from io import StringIO
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

from managed import launch
from supervise import Shutdown, stop


class Driver:
    def __init__(self, fail=None):
        self.fail = fail
        self.trace = []
        self.stopping = Shutdown()
        self.budgets = {}
        self.owner = 7
        self.admitted = False
        self.pause_enabled = False

    def event(self, name):
        self.trace.append(name)
        if self.fail == name:
            raise RuntimeError("sensitive input")

    def preflight(self):
        self.event("preflight")

    def start(self, name):
        self.event(name)

    def live(self):
        return self.fail != "death" or "proxy" not in self.trace

    def dependencies(self):
        self.event("registered dependencies")
        return True

    def proxy_ready(self):
        self.event("proxy live")
        return True

    def status(self, name):
        if name == "access":
            return {"ready": True}
        if "access" not in self.trace and self.fail != "foreign":
            return {"protocol": 1, "ready": False, "reason": "access_unavailable"}
        return {"protocol": 1, "ready": True}

    def sockets_ready(self):
        self.event("ACL")
        return True

    def generation(self):
        if self.fail == "no lease":
            return None
        if self.fail == "loss" and "ledger" in self.trace:
            return 8
        return self.owner

    def grant(self, action):
        self.event(action)

    def registered(self):
        self.event("registered")
        return True

    def startup_registered(self):
        if self.fail == "missing detail":
            self.event("partial listing")
            return False
        return self.registered()

    def admission(self, generation):
        self.admitted = True
        self.event(f"ready {generation}")
        if self.fail == "replacement":
            self.owner += 1
        else:
            self.stopping.begin()

    def close_admission(self):
        self.admitted = False
        self.event("closed")

    def kill_writer(self):
        self.event("kill pools")

    def stop(self, name, seconds, deadline):
        self.budgets[name] = (seconds, deadline)
        self.event("stop " + name)
        return self.fail != "force " + name


class Supervisor(unittest.TestCase):
    def exercise(self, failure=None, drain_ms=90_000):
        service = Driver(failure)
        errors = StringIO()
        with redirect_stderr(errors), patch.object(service.stopping, "wait"):
            code = launch.supervise(service, service.stopping, drain_ms)
        self.assertEqual(code, int(bool(failure)), errors.getvalue())
        self.assertNotIn("sensitive", errors.getvalue())
        self.assertFalse(service.admitted)
        return service

    def test_ready_then_respond_to_shutdown(self):
        service = self.exercise()
        self.assertEqual(service.trace, [
            "preflight", "engine", "registered dependencies", "proxy", "proxy live",
            "pools", "ACL", "access", "grant-enrollment", "link-enrollment",
            "grant-sampling", "ledger", "watch", "registered", "ready 7",
            "closed", "stop watch", "stop pools", "stop ledger", "stop access",
            "stop engine", "stop proxy",
        ])
        self.assertEqual(service.budgets["watch"][0], 10)
        self.assertEqual(service.budgets["pools"][0], 96)
        self.assertEqual(service.budgets["engine"][0], 8)
        self.assertLess(service.budgets["watch"][1], service.budgets["pools"][1])
        self.assertEqual(self.exercise(drain_ms=5001).budgets["pools"][0], 12)

    def test_incomplete_startup_listing_retries_until_deadline_without_admission(self):
        elapsed = 0
        def advance(seconds):
            nonlocal elapsed
            elapsed += 90

        service = Driver("missing detail")
        with patch.object(service.stopping, "wait", side_effect=advance), \
                patch.object(launch.time, "monotonic", side_effect=lambda: elapsed), redirect_stderr(StringIO()):
            self.assertEqual(launch.supervise(service, service.stopping), 1)
        self.assertEqual(service.trace.count("partial listing"), 2)
        self.assertNotIn("ready 7", service.trace)
        self.assertIn("stop pools", service.trace)

    def test_every_partial_start_unwinds(self):
        for failure in ("preflight", "engine", "registered dependencies", "proxy", "proxy live",
                        "death", "pools", "foreign", "ACL", "no lease", "access", "grant-enrollment",
                        "link-enrollment", "grant-sampling", "ledger", "loss", "watch", "registered"):
            with self.subTest(failure=failure):
                trace = self.exercise(failure).trace
                self.assertNotIn("ready 7", trace)
                for name in ("engine", "proxy", "pools", "access", "ledger", "watch"):
                    self.assertEqual(name in trace, "stop " + name in trace)
                if failure in ("foreign", "no lease", "ACL"):
                    self.assertNotIn("access", trace)
                if failure == "loss":
                    self.assertNotIn("watch", trace)

    def test_replacement_or_failed_stop_is_never_success(self):
        for failure in ("replacement", "force watch", "force pools", "force proxy",
                        "closed", "stop access", "stop watch"):
            with self.subTest(failure=failure):
                trace = self.exercise(failure).trace
                self.assertLess(trace.index("closed"), trace.index("stop watch"))
                if failure in ("force watch", "stop watch"):
                    self.assertIn("kill pools", trace)
                    self.assertNotIn("stop pools", trace)
                else:
                    self.assertLess(trace.index("stop watch"), trace.index("stop pools"))
                self.assertEqual(trace[-1], "stop proxy")

    def test_keep_dependencies_if_writer_death_cannot_be_confirmed(self):
        for failure in ("stop watch", "stop pools"):
            service = Driver(failure)
            with patch.object(service, "kill_writer", side_effect=TimeoutError), redirect_stderr(StringIO()):
                self.assertEqual(launch.supervise(service, service.stopping), 1)
            self.assertNotIn("stop engine", service.trace)
            self.assertNotIn("stop proxy", service.trace)

    def test_wait_for_a_real_receiver_before_releasing(self):
        for forced in (False, True):
            with self.subTest(forced=forced):
                service = Driver("force watch" if forced else None)
                program = """
import signal, sys, time
hang = sys.argv[1] == 'hang'
if hang:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
else:
    # Keep SIGTERM pending even if it arrives while stdout is flushing.
    signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
print('started', flush=True)
if hang:
    signal.pause()
else:
    signal.sigwait({signal.SIGTERM})
    time.sleep(0.05)
    print('settled', flush=True)
"""
                child = subprocess.Popen([sys.executable, "-IBS", "-c", program,
                                          "hang" if forced else "drain"],
                                         stdout=subprocess.PIPE, text=True)
                try:
                    self.assertEqual(child.stdout.readline().strip(), "started")
                    def halt(name, seconds, deadline):
                        if name == "watch":
                            return stop(child, 0.1 if forced else seconds, deadline)
                        if name == "pools":
                            service.trace.append("released" if child.poll() is not None else "too early")
                        return True
                    service.stop = halt
                    with redirect_stderr(StringIO()):
                        self.assertEqual(launch.supervise(service, service.stopping), int(forced))
                    self.assertIn("kill pools" if forced else "released", service.trace)
                    self.assertNotIn("too early", service.trace)
                    self.assertEqual(child.stdout.read().strip(), "" if forced else "settled")
                finally:
                    if child.poll() is None:
                        child.kill()
                    child.wait(timeout=3)
                    child.stdout.close()

    def test_deadline_and_configured_budget(self):
        for milliseconds in (0, -1, 90_001, 119_999):
            with self.assertRaises(launch.Failed):
                launch.writer_seconds(milliseconds)
        driver = Driver()
        task = launch.Task(driver, driver.stopping)
        with self.assertRaises(launch.Failed):
            task.wait_for("unavailable", lambda: False, seconds=0)
        driver.stopping.deadline = time.monotonic() - 1
        self.assertFalse(task.shutdown(96))

    def notice(self, stdout, *script):
        program = "from managed import launch; launch.stopping_notice(90_000)\n" + "\n".join(script)
        return subprocess.Popen([sys.executable, "-B", "-c", program], stdout=stdout, stderr=subprocess.PIPE,
                                cwd=Path(__file__).parent)

    def test_the_stop_notice_names_the_cut_and_a_closed_terminal_does_not_fail_the_stop(self):
        wait = "import threading; [t.join() for t in threading.enumerate() if t.name == 'stop-notice']"
        with self.notice(subprocess.PIPE, wait) as child:
            output, errors = child.communicate(timeout=20)
        self.assertEqual((child.returncode, errors), (0, b""))
        self.assertIn(b"up to 85 seconds", output)
        with self.notice(subprocess.DEVNULL, "import sys; sys.stdout = None", "launch.stopping_notice(1)",
                         wait) as child:
            self.assertEqual(child.communicate(timeout=20)[1], b"")
        read, write = os.pipe()
        os.close(read)
        with self.notice(write, wait) as child:
            os.close(write)
            self.assertEqual(child.communicate(timeout=20)[1], b"")
        self.assertEqual(child.returncode, 0)

    def test_a_stuck_terminal_does_not_hold_the_stop(self):
        read, write = os.pipe()
        try:
            os.set_blocking(write, False)
            with self.assertRaises(BlockingIOError):
                while True:
                    os.write(write, b"x" * 4096)
            os.set_blocking(write, True)
            with self.notice(write) as child:
                try:
                    self.assertEqual(child.communicate(timeout=20)[1], b"")
                finally:
                    child.kill()
            self.assertEqual(child.returncode, 0)
        finally:
            os.close(read)
            os.close(write)
