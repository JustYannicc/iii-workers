"""The outside reader on real private files and a fake clock, for the tests that let hours pass."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from managed import host_control, host_schema, host_signals, launch, outside_reader
from managed import reader_rules as rules

START = 1_800_000_000_000
PROJECT = "managed-" + "c" * 24
# Linux writes a replaced file to disk even without fsync. Tens of thousands of them wait for a busy disk.
MEMORY = "/dev/shm" if os.access("/dev/shm", os.W_OK | os.X_OK) else None


class ReaderCase(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=MEMORY))).resolve()
        me = os.geteuid()
        stack.enter_context(patch.object(host_control, "ROOT", self.root / "control"))
        stack.enter_context(patch.object(host_control, "ADMIN", me))
        stack.enter_context(patch.object(host_control, "require_empty_host"))
        stack.enter_context(patch.object(outside_reader, "ROOT", self.root / "reader"))
        stack.enter_context(patch.dict(outside_reader.UID, pools=me, watch=me))
        # A fake clock runs hours in seconds. Durable writes would dominate it.
        stack.enter_context(patch.object(os, "fsync", lambda _: None))
        self.now = START
        for module in (host_signals, outside_reader):
            stack.enter_context(patch.object(module, "time", SimpleNamespace(
                time_ns=lambda: self.now * 1_000_000, monotonic=lambda: self.now / 1000,
                strftime=outside_reader.time.strftime, gmtime=outside_reader.time.gmtime)))
        self.console = stack.enter_context(redirect_stdout(StringIO()))
        self.errors = stack.enter_context(redirect_stderr(StringIO()))
        stack.callback(os.umask, os.umask(0o077))
        self.boot = "boot-1"
        self.task = self.root / "task"
        self.sent = []
        self.working = True
        self.beats = 0
        stack.enter_context(patch.object(outside_reader, "request", self.request))
        outside_reader.private_root(create=True)
        self.runs = ExitStack()
        stack.callback(lambda: self.runs.close())
        self.services = {}
        self.gateway = None
        self.observer = None
        self.reader = self.fresh()

    def request(self, target, body=None):
        if body is None:
            self.beats += 1
            return True
        if self.working:
            self.sent.append(body["text"].split(" UTC ", 1)[1])
        return self.working

    def fresh(self):
        return outside_reader.Reader({"webhook": "w", "heartbeat": "h"}, outside_reader.remembered())

    def start(self, *, gateway=False, announce=True):
        """A locked run with the real observer, without its thread."""
        self.runs = ExitStack()
        run = self.runs.enter_context(host_control.running(PROJECT))
        self.run = run
        self.observer = host_signals.Observer(run, SimpleNamespace(requested=False))
        self.observer.record("stage", "checking", "preflight")
        if announce:
            launch.announce(run, SimpleNamespace(task=self.task, supervised_front=gateway))
        for role in ("pools", "watch"):
            (self.task / (role + "-health")).mkdir(mode=0o700, parents=True, exist_ok=True)
        self.publish()

    def ready(self, generation=7):
        self.observer.record("stage", "task_ready", "serving", generation=generation)
        self.publish()

    def publish(self, lifecycle="active"):
        self.observer.publish(lifecycle)

    def sample(self, role, leaf, **flags):
        # Three of these go with every look. The umask above keeps them private.
        with open(f"{self.task}/{role}-health/{leaf}.json", "w") as file:
            file.write(json.dumps({"checkedAt": self.now, **flags}))

    def healthy(self):
        self.sample("watch", "watch", **{"healthy": True, "deliveryFailed": False, **self.services.get("watch", {})})
        self.sample("pools", "audit", **{"healthy": True, **self.services.get("audit", {})})
        self.sample("pools", "usage", **{"expiredPending": False, **self.services.get("usage", {})})

    def pass_time(self, seconds, *, writing=("host", "health", "front"), step=None):
        # Long stretches need fewer looks. Above 60 seconds the reader takes the host for asleep.
        step = step or (5 if seconds < 200 or seconds % 15 else 15)
        for _ in range(0, seconds, step):
            self.now += step * 1000
            if "host" in writing and self.observer:
                self.publish()
            if "health" in writing and self.observer:
                self.healthy()
            if "front" in writing and self.gateway:
                self.gateway()
            self.reader.look(self.boot)
            self.reader.deliver()

    def end(self, *, clean, failure=None):
        if failure:
            self.observer.record("failure", *failure)
        self.observer.record("stage", "draining", "drain")
        self.observer.record("terminal", "task_stopped" if clean else "task_blocked", "cleanup")
        self.publish("stopped" if clean else "blocked")
        self.observer = None
        if clean:
            self.run.stopped()
        self.runs.close()

    def crash_supervisor(self):
        # Nothing records the end of a killed supervisor.
        with patch.object(host_control, "write"):
            self.runs.close()
        self.observer = None

    def expect(self, *names, service=None):
        texts = [rules.SENTENCES[name] for name in names]
        if service:
            texts[-1] += f" First fault: {service}."
        self.assertEqual(self.sent, texts)
        self.sent.clear()

    def wait_for(self, name):
        self.observer.record(*host_schema.WAITS[name])
        self.publish()

    def said(self):
        """The names of the messages, without the time that a wait adds."""
        texts = [text.split(" Waiting since ")[0] for text in self.sent]
        self.sent.clear()
        return [next(name for name, sentence in rules.SENTENCES.items() if sentence == text) for text in texts]
