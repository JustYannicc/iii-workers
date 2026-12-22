"""Offline supervisor rehearsal with a stand-in Gateway on a real local control stream."""
import json
import socket
from threading import Event
import time
import unittest
from unittest.mock import Mock

from managed.front_control import Control, Launch
from managed.front_history import History, LIMIT
from managed.front_lifecycle import Front
from managed.front_peer import Unverified

ATTEMPT = Launch(12, 0, 4)
IDS = {"settings": "a" * 64, "gateway": "b" * 64}


class Operations:
    """Docker operations are synthetic. Only the control stream carries protocol bytes."""

    def __init__(self, test):
        self.events = []
        self.deadlines = {}
        self.snapshots = []
        self.cancelled = Event()
        self.connected = Event()
        self.paused = Event()
        self.serving = Event()
        self.stopping = Event()
        self.stream, self.gateway = socket.socketpair()
        self.stream.setblocking(False)
        self.gateway.settimeout(4)
        test.addCleanup(self.gateway.close)
        test.addCleanup(self.stream.close)
        history = History(ATTEMPT, time.monotonic(), self.publish)
        self.front = Front(ATTEMPT, self, self.stopping, history=history)
        test.addCleanup(self.finish)
        self.on_event = lambda name: None

    def finish(self):
        if self.front.worker.ident is not None:
            self.front.withdraw()
            self.front.worker.join(5)
            if self.front.worker.is_alive():
                raise AssertionError("Stand-in front failed to stop")

    def publish(self, snapshot):
        self.snapshots.append(snapshot)
        if snapshot["available"]:
            self.serving.set()
        if snapshot["history"][-1]["phase"] == "paused":
            self.paused.set()

    def event(self, name):
        self.events.append(name)
        self.on_event(name)
        return True

    def inspect(self, members, deadline):
        for role, member in members.items():
            if member.ident != IDS[role]:
                raise ValueError
        if "gateway" in members and members["gateway"].started:
            self.deadlines["inspect"] = deadline
        return self.event("inspect " + " ".join(members))

    def create(self, role, launch, deadline):
        self.event("create " + role)
        return IDS[role]

    def start(self, role, ident, deadline):
        self.deadlines[role] = deadline
        self.event("start " + role)

    def settings(self, ident, deadline):
        return self.event("check store")

    def connect(self, ident, launch, deadline):
        self.deadlines["connect"] = deadline
        self.event("connect")
        peer = Mock(stream=self.stream)
        peer.close.side_effect = self.stream.close
        self.gateway.sendall(launch.hello())
        self.connected.set()
        return Control(peer, launch, deadline)

    def probe(self, members, launch, open_route, deadline):
        return self.event("route" if open_route else "probe")

    def current(self, launch):
        return launch == ATTEMPT

    def term(self, ident, deadline):
        self.event("TERM")

    def stop_settings(self, ident, deadline):
        self.event("stop settings")

    def exited(self, role, ident, deadline):
        return self.event("exit " + role)

    def remove(self, role, ident, deadline):
        return self.event("remove " + role)

    def detached(self, ident, deadline):
        return self.event("detached")

    def released(self, deadline):
        return self.event("released")

    def command(self, expected):
        data = b""
        while not data.endswith(b"\n"):
            chunk = self.gateway.recv(128)
            if not chunk:
                raise AssertionError("Unexpected control EOF")
            data += chunk
        if data != expected:
            raise AssertionError("Unexpected control command")
        self.gateway.sendall(b"ACK " + data)


class Lifecycle(unittest.TestCase):
    def test_only_fresh_permission_after_a_supervisor_pause(self):
        ops = Operations(self)
        front = ops.front
        front.start()
        ops.command(b"OPEN 1\n")
        self.assertTrue(ops.serving.wait(4) and front.available)
        ops.serving.clear()
        front.pause()
        self.assertFalse(front.available)
        ops.command(b"PAUSE 2\n")
        self.assertTrue(ops.paused.wait(4))
        front.resume(ATTEMPT.generation)
        ops.command(b"RESUME 3\n")
        self.assertTrue(ops.serving.wait(4) and front.available)
        front.withdraw()
        self.assertFalse(front.available)
        ops.command(b"CLOSE 4\n")
        front.join()
        self.assertEqual(ops.deadlines["gateway"], ops.deadlines["inspect"])
        self.assertEqual(ops.deadlines["gateway"], ops.deadlines["connect"])
        self.assertLessEqual(ops.deadlines["gateway"], time.monotonic() + 10)
        self.assertEqual(ops.events, [
            "inspect ", "create settings", "inspect settings", "start settings", "inspect settings",
            "check store", "create gateway", "inspect settings gateway", "start gateway",
            "inspect settings gateway", "connect", "probe", "route", "probe", "route",
            "TERM", "exit gateway", "remove gateway", "detached", "stop settings", "exit settings",
            "remove settings", "released",
        ])
        phases = [event["phase"] for event in ops.snapshots[-1]["history"]]
        self.assertEqual(phases[-1], "retired")
        self.assertLess(phases.index("open_ack"), phases.index("serving"))
        self.assertLess(phases.index("paused"), phases.index("resume_ack"))
        self.assertLess(phases.index("resume_ack"), phases.index("serving", phases.index("paused")))
        self.assertTrue(all(not event["available"] for event in ops.snapshots
                            if event["history"][-1]["phase"].endswith("_ack")))
        self.assertIsNone(ops.snapshots[-1]["firstAlarm"])
        self.assertNotIn(IDS["gateway"], json.dumps(ops.snapshots))

    def test_stop_before_and_during_every_create_or_start(self):
        for stop in ("before", "create settings", "start settings", "check store", "create gateway",
                     "start gateway"):
            with self.subTest(stop=stop):
                ops = Operations(self)
                if stop == "before":
                    ops.stopping.set()
                ops.on_event = lambda name: ops.front.withdraw() if name == stop else None
                ops.front.start()
                ops.front.worker.join(4)
                ops.front.join()
                if stop == "before":
                    self.assertEqual(ops.deadlines["gateway"], ops.deadlines["inspect"])
        self.assertEqual(ops.deadlines["gateway"], ops.deadlines["connect"])
        self.assertLessEqual(ops.deadlines["gateway"], time.monotonic() + 10)
        self.assertEqual(ops.events, ["released"])
                else:
                    later = ops.events[ops.events.index(stop) + 1:]
                    self.assertFalse(any(event.startswith(("start", "create", "connect")) for event in later))
                for role in IDS:
                    self.assertEqual("create " + role in ops.events, "remove " + role in ops.events)
                self.assertFalse(ops.front.available)

    def test_withdrawal_at_ack_records_receipt_without_route_probe(self):
        ops = Operations(self)
        def intercept(name):
            if name == "probe":
                channel = ops.front.channel
                poll = channel.poll
                def withdraw_on_ack():
                    phase = poll()
                    if phase == "permitted":
                        ops.front.withdraw()
                    return phase
                channel.poll = withdraw_on_ack
        ops.on_event = intercept
        ops.front.start()
        ops.command(b"OPEN 1\n")
        ops.command(b"CLOSE 2\n")
        ops.front.join()
        self.assertNotIn("route", ops.events)
        self.assertFalse(ops.front.available)
        self.assertIn("open_ack", [event["phase"] for event in ops.front.history.events])

    def test_stop_during_permission_verification_never_sends_open(self):
        ops = Operations(self)
        def interrupt(name):
            if name == "probe":
                ops.front.channel.peer.verify.side_effect = lambda deadline, **kwargs: ops.front.withdraw()
        ops.on_event = interrupt
        ops.front.start()
        ops.command(b"CLOSE 1\n")
        ops.front.join()
        self.assertFalse(ops.front.available)

    def test_close_and_term_precede_quiescence_but_removal_waits(self):
        for delay in ("inspection", "probe"):
            with self.subTest(delay=delay):
                ops = Operations(self)
                busy, release, term = Event(), Event(), Event()
                self.addCleanup(release.set)
                def block(deadline):
                    busy.set()
                    if not release.wait(4):
                        raise TimeoutError
                    return 42
                def verify(deadline, *, inspect):
                    return inspect(block, deadline) is not None
                def observe(name):
                    if name == "probe" and delay == "inspection":
                        ops.front.channel.peer.verify.side_effect = verify
                    if name == "probe" and delay == "probe":
                        block(None)
                    if name == "TERM":
                        term.set()
                ops.on_event = observe
                ops.front.start()
                self.assertTrue(busy.wait(4))
                ops.front.withdraw()
                ops.command(b"CLOSE 1\n")
                self.assertTrue(term.wait(1))
                self.assertNotIn("remove gateway", ops.events)
                release.set()
                ops.front.join()
                self.assertIn("remove gateway", ops.events)

    def test_failed_store_retires_only_settings_and_never_retries(self):
        ops = Operations(self)
        ops.settings = Mock(return_value=False)
        ops.front.start()
        ops.front.worker.join(4)
        ops.front.join()
        self.assertEqual(ops.snapshots[-1]["firstAlarm"], "start_failed")
        self.assertNotIn("create gateway", ops.events)
        self.assertEqual(ops.events.count("create settings"), 1)
        self.assertIn("remove settings", ops.events)

    def test_unknown_mutation_and_failed_detachment_preserve_evidence(self):
        for failure in ("create gateway", "remove gateway", "detached", "released"):
            with self.subTest(failure=failure):
                ops = Operations(self)
                def interrupt(name):
                    if name == failure:
                        raise TimeoutError("private diagnostic")
                    if name == "start gateway":
                        ops.front.withdraw()
                ops.on_event = interrupt
                ops.front.start()
                ops.front.worker.join(4)
                with self.assertRaises(Unverified):
                    ops.front.join()
                self.assertEqual(ops.snapshots[-1]["history"][-1]["phase"], "blocked")
                self.assertNotIn("private diagnostic", json.dumps(ops.snapshots))
                if failure != "released":
                    self.assertNotIn("remove settings", ops.events)

    def test_private_history_is_bounded_and_keeps_the_first_alarm(self):
        written = []
        history = History(ATTEMPT, time.monotonic(), written.append)
        history.record("withdrawing", "control_lost")
        for _ in range(LIMIT):
            history.record("blocked", "attachments_unverified")
        latest = written[-1]
        self.assertEqual(latest["firstAlarm"], "control_lost")
        self.assertEqual(len(latest["history"]), LIMIT)
        self.assertEqual(latest["sequence"], LIMIT + 1)
        self.assertFalse(latest["available"])
        with self.assertRaises(Unverified):
            history.record("private diagnostic")
