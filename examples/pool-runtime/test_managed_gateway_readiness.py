"""Transient unavailability and missing evidence must not cost a writer launch."""
from http.client import RemoteDisconnected
import subprocess
import time
import unittest
from unittest.mock import patch

from managed import gateway_container as container
from managed.front_history import History
from managed.front_peer import Unverified
from managed.gateway_container import Reading
from managed.gateway_front import Readiness
import test_managed_gateway_supervision as fixture


class Deadlines(unittest.TestCase):
    def setUp(self):
        self.health = Readiness(90)
        self.assertEqual(self.health.update(Reading.READY, 1, True), ("serving", None))

    def test_writer_pause_and_lag_after_resume(self):
        for now in range(2, 18):
            self.assertEqual(self.health.update(Reading.UNREADY, now, False), ("unavailable", None))
        for now in range(18, 23):
            self.assertEqual(self.health.update(Reading.UNREADY, now, True), ("unavailable", None))
        self.assertEqual(self.health.update(Reading.READY, 23, True), ("serving", None))

    def test_thirty_seconds_unready_alarms_but_can_recover(self):
        observed = []
        history = History(fixture.Launch(1, 0, 4), 0, observed.append)
        for now in range(2, 45):
            phase, alarm = self.health.update(Reading.UNREADY, now, True)
            self.assertEqual(alarm, "prolonged_unavailability" if now == 32 else None)
            history.record(phase, alarm, observed=now)
            self.assertFalse(observed[-1]["available"])
        history.record(*self.health.update(Reading.READY, 45, True), observed=45)
        self.assertTrue(observed[-1]["available"])
        self.assertEqual(observed[-1]["firstAlarm"], "prolonged_unavailability")

    def test_unknown_cannot_hide_an_ongoing_outage(self):
        for now in range(2, 45):
            reading = Reading.UNREADY if now % 2 == 0 else Reading.UNKNOWN
            phase, alarm = self.health.update(reading, now, True)
            self.assertEqual(phase, reading.value)
            self.assertEqual(alarm, "prolonged_unavailability" if now == 32 else None)
        self.assertEqual(self.health.update(Reading.READY, 45, True), ("serving", None))
        self.assertIsNone(self.health.unready_since)

    def test_only_complete_reading_resets_unknown_deadline(self):
        self.assertEqual(self.health.update(Reading.UNKNOWN, 29, True), ("probe_unknown", None))
        self.assertEqual(self.health.update(Reading.UNREADY, 30, True), ("unavailable", None))
        self.assertEqual(self.health.update(Reading.UNKNOWN, 59.9, True), ("probe_unknown", None))
        with self.assertRaises(TimeoutError):
            self.health.update(Reading.UNKNOWN, 60, True)

    def test_unconfigured_is_the_only_startup_extension(self):
        for reading in (Reading.UNKNOWN, Reading.UNREADY, Reading.UNCONFIGURED):
            health = Readiness(90)
            for now in range(1, 90, 5):
                health.update(reading, now, True)
            if reading is Reading.UNCONFIGURED:
                for now in range(90, 310, 5):
                    self.assertEqual(health.update(reading, now, True), ("awaiting_configuration", None))
                self.assertEqual(health.update(Reading.READY, 310, True), ("serving", None))
            else:
                with self.assertRaises(TimeoutError):
                    health.update(reading, 90, True)


class Recovery(unittest.TestCase):
    def setUp(self):
        self.case = fixture.Supervision()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.front = self.case.front

    def phase(self, name):
        end = time.monotonic() + 4
        while time.monotonic() < end:
            if self.case.history and self.case.history[-1]["history"][-1]["phase"] == name:
                return self.case.history[-1]
            time.sleep(0.01)
        self.fail("Expected phase " + name)

    def start(self):
        self.front.start()
        self.assertTrue(self.case.serving.wait(3))

    def test_one_negative_reply(self):
        self.start()
        with patch.object(container, "ready", side_effect=[False, True]):
            self.front.wake.set()
            self.assertFalse(self.phase("unavailable")["available"])
            self.assertTrue(self.phase("serving")["available"])
        self.assertEqual(self.case.events.count("create"), 1)

    def test_writer_resumes_before_gateway_refresh(self):
        self.start()
        with patch.object(container, "ready", return_value=False):
            self.front.pause()
            self.assertFalse(self.phase("unavailable")["available"])
            self.front.resume(4)
            self.assertFalse(self.front.available)
        self.assertTrue(self.phase("serving")["available"])
        self.assertEqual(self.case.events.count("create"), 1)

    def test_unreadable_replies_recover_and_a_sustained_gap_retires(self):
        self.start()
        for error in (RemoteDisconnected(), subprocess.TimeoutExpired("docker", 1), ValueError()):
            with patch.object(container, "ready", side_effect=error):
                self.front.wake.set()
                self.assertFalse(self.phase("probe_unknown")["available"])
            self.assertTrue(self.phase("serving")["available"])
        with patch("managed.gateway_front.LOSS_SECONDS", 0.4), patch.object(container, "ready", return_value=True):
            self.case.serving.clear()
            self.front.wake.set()
            self.assertTrue(self.case.serving.wait(2))
            with patch.object(container, "ready", side_effect=TimeoutError):
                self.front.wake.set()
                self.assertEqual(self.phase("retired")["firstAlarm"], "deadline")
        self.assertEqual(self.case.events.count("create"), 1)

    def test_reconnect_needs_full_inspection_then_records_change(self):
        self.start()
        self.case.registration = "new"
        with patch.object(container, "ready", side_effect=TimeoutError):
            self.front.wake.set()
            self.assertFalse(self.phase("probe_unknown")["available"])
            self.assertEqual(self.case.ops.worker_id, "original")
        state = self.phase("serving")
        self.assertTrue(state["available"])
        self.assertEqual(self.case.ops.worker_id, "new")
        self.assertIn("reconnected", [item["phase"] for item in state["history"]])
        self.assertEqual(self.case.events.count("create"), 1)

    def test_reconnect_refuses_changed_process_or_extra_member(self):
        for change in ("Pid", "StartedAt", "RestartCount", "project"):
            case = fixture.Supervision()
            case.setUp()
            try:
                case.front.start()
                self.assertTrue(case.serving.wait(3))
                case.registration = "new"
                rows = case.rows()
                if change == "RestartCount":
                    rows[0][change] = 1
                elif change == "project":
                    case.ops.core["additional"] = "9" * 64
                else:
                    rows[0]["State"][change] = 99 if change == "Pid" else "later"
                with patch.object(case, "rows", return_value=rows):
                    case.front.wake.set()
                    case.front.worker.join(3)
                self.assertFalse(case.front.worker.is_alive())
                self.assertEqual(case.history[-1]["firstAlarm"], "evidence_lost")
                self.assertEqual(case.ops.worker_id, "original")
            finally:
                case.doCleanups()

    def test_contradictory_evidence_is_terminal(self):
        self.start()
        with patch.object(self.case.ops, "inspect", side_effect=Unverified):
            self.front.wake.set()
            self.assertEqual(self.phase("retired")["firstAlarm"], "evidence_lost")

    def test_private_listener_must_be_live_before_waiting_for_configuration(self):
        original = self.case.ops.call
        original_read = self.case.ops.read
        with patch.object(self.case.ops, "call") as call:
            def configured(end, function, *args):
                if function == "configuration::get":
                    return {"id": "gateway", "value": {"listen": "127.0.0.1:8317", "instances": [], "caps": []}}
                return original(end, function, *args)
            call.side_effect = configured
            with patch.object(self.case.ops, "read") as read:
                read.side_effect = lambda end, *args: b"" if "node" in args else original_read(end, *args)
                self.front.start()
                self.assertFalse(self.phase("awaiting_configuration")["available"])
        self.front.wake.set()
        self.assertTrue(self.phase("serving")["available"])
