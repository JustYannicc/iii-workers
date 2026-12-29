"""Run the outside reader on real private files, a fake clock and a loopback receiver."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import StringIO
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
from threading import Thread
import time
from types import SimpleNamespace
import unittest
import uuid
from unittest.mock import patch

from managed import front_history, host_control, host_schema, host_signals, host_store, launch, outside_reader, release
from managed import reader_rules as rules

START = 1_800_000_000_000
PROJECT = "managed-" + "c" * 24
MARKER = "private-marker"
# Linux writes a replaced file to disk even without fsync. Tens of thousands of them wait for a busy disk.
MEMORY = "/dev/shm" if os.access("/dev/shm", os.W_OK | os.X_OK) else None


class Receiver:
    """Record what a webhook would see. Closing it refuses connections on the same port."""

    def __init__(self, port=0, status=200, tls=None):
        self.posts, self.beats = [], 0
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def reply(self):
                self.send_response(receiver.status)
                self.send_header("Location", "http://127.0.0.1:1/elsewhere")
                self.end_headers()

            def do_POST(self):
                receiver.posts.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.reply()

            def do_GET(self):
                receiver.beats += 1
                self.reply()

            def log_message(self, *_):
                pass

        self.status = status
        self.server = HTTPServer(("127.0.0.1", port), Handler)
        self.port = self.server.server_port
        if tls:
            self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        self.thread = Thread(target=self.server.serve_forever)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


class OutsideReader(unittest.TestCase):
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
        stack.enter_context(patch.object(os, "fsync"))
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
        path = self.task / (role + "-health") / (leaf + ".json")
        path.write_text(json.dumps({"checkedAt": self.now, **flags}))
        path.chmod(0o600)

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

    def test_nothing_was_ever_started(self):
        self.pass_time(600)
        self.expect()

    def test_healthy_run_and_planned_stop_stay_quiet(self):
        self.start()
        self.pass_time(120)
        self.ready()
        self.pass_time(900)
        self.observer.record("stage", "draining", "drain")
        self.pass_time(240, writing=("host",))
        self.end(clean=True)
        self.pass_time(1200)
        self.expect()

    def test_a_command_that_failed_is_not_the_first_fault(self):
        for cause, service in (("readiness_grace_expired", None), ("service_exited", "engine")):
            with self.subTest(cause=cause):
                self.start()
                self.ready()
                self.observer.record("failure", "command_failed", "serving", "pools")
                self.end(clean=False, failure=(cause, "serving", service))
                self.pass_time(60)
                self.expect("blocked", service=service)
                host_control.acknowledge(PROJECT)
                self.pass_time(60)

    def test_a_check_that_fails_every_minute_raises_no_alarm_and_hides_none(self):
        def stumble(minutes):
            for _ in range(minutes):
                self.observer.record("failure", "command_failed", "serving", "engine")
                self.ready()
                self.pass_time(60)

        self.start()
        self.ready()
        stumble(120)
        self.expect()
        self.services = {"watch": {"healthy": False}}
        stumble(3)
        self.expect("unhealthy")
        self.services = {}
        stumble(4)
        self.expect("cleared")
        self.end(clean=True)

    def stumble(self, key):
        self.observer.record(*key, short=True)
        self.observer.record("stage", "task_ready", "serving", generation=7, short=True)
        self.publish()

    def test_short_closings_are_no_news_and_hide_none(self):
        self.start()
        self.ready()
        for turn in range(120):
            self.stumble(list(host_schema.CLOSINGS)[turn % len(host_schema.CLOSINGS)])
            self.pass_time(60)
        self.expect()
        # Watch's two minutes don't start anew with each of them.
        self.services = {"watch": {"healthy": False}}
        for _ in range(3):
            self.stumble(next(iter(host_schema.CLOSINGS)))
            self.pass_time(60)
        self.expect("unhealthy")
        self.services = {}
        self.pass_time(240)
        self.expect("cleared")
        self.end(clean=True)

    def test_a_look_that_closed_the_pool_is_not_the_first_fault(self):
        for key in host_schema.CLOSINGS:
            for cause, service in (("database_grace_expired", None), ("service_exited", "access")):
                with self.subTest(key=key, cause=cause):
                    self.start()
                    self.ready()
                    self.observer.record(*key, short=True)
                    self.end(clean=False, failure=(cause, "serving", service))
                    self.pass_time(60)
                    self.expect("blocked", service=service)
                    host_control.acknowledge(PROJECT)
                    self.pass_time(60)

    def lose(self, name):
        self.observer.record("failure", "registration_missing", *host_schema.missing_worker(name))
        self.ready()

    def test_a_worker_that_crashes_again_and_again_is_said_once_and_cleared_once(self):
        self.start()
        self.ready()
        # Rarely, or several at once, is no pattern.
        for _ in range(4):
            self.lose("cron")
            self.pass_time(1800)
        for name in ("state", "secrets", "tailscale", "events"):
            self.lose(name)
        self.pass_time(3600)
        self.expect()
        for _ in range(12):
            self.lose("secrets")
            self.pass_time(300)
        self.expect("losing")
        self.pass_time(4200)
        self.expect("cleared")
        self.end(clean=True)

    def test_a_worker_that_came_back_is_not_the_first_fault(self):
        for back, service in ((True, "access"), (False, "engine")):
            with self.subTest(back=back):
                self.start()
                self.ready()
                self.observer.record("failure", "registration_missing", *host_schema.missing_worker("secrets"))
                if back:
                    self.ready()
                self.end(clean=False, failure=("service_exited", "serving", "access"))
                self.pass_time(60)
                self.expect("blocked", service=service)
                host_control.acknowledge(PROJECT)
                self.pass_time(60)

    def test_dead_service_is_one_message_and_one_when_the_next_run_serves(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.end(clean=False, failure=("service_exited", "serving", "engine"))
        self.pass_time(1200)
        self.expect("blocked", service="engine")
        host_control.acknowledge(PROJECT)
        self.pass_time(300)
        self.start()
        self.pass_time(60)
        self.ready(8)
        self.pass_time(170)
        self.expect()
        self.pass_time(300)
        self.expect("cleared")

    def test_killed_supervisor_is_one_message(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.crash_supervisor()
        self.pass_time(1200)
        self.expect("silent")
        host_control.acknowledge(PROJECT)
        self.pass_time(600)
        self.expect()

    def test_reboot_is_named_whether_or_not_the_supervisor_stopped_in_time(self):
        for clean in (True, False):
            with self.subTest(clean=clean):
                self.boot = "before"
                self.start()
                self.ready()
                self.pass_time(300)
                self.sent.clear()
                self.end(clean=True) if clean else self.crash_supervisor()
                self.boot = "after"
                self.reader = self.fresh()
                self.pass_time(600)
                self.expect("rebooted")
                self.reader = self.fresh()
                self.pass_time(600)
                self.expect()
                if not clean:
                    host_control.acknowledge(PROJECT)
                    self.pass_time(600)
                    self.expect()

    def test_reboot_after_a_planned_stop_is_quiet(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.end(clean=True)
        self.pass_time(10)
        self.boot = "after"
        self.reader = self.fresh()
        self.pass_time(600)
        self.expect()

    def replace(self, seconds):
        self.observer.record("stage", "draining", "drain")
        self.pass_time(seconds, writing=("host",))
        for path in self.task.glob("*/*.json"):
            path.unlink()
        self.run.replace("managed-" + "d" * 24, str(uuid.uuid4()), 7)
        self.observer.record("stage", "checking", "preflight")
        self.pass_time(30, writing=("host",))
        self.run.recovered_once()
        self.ready(8)

    def test_replacement_is_one_message_even_when_the_reader_restarts_in_the_gap(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.replace(90)
        self.reader = self.fresh()
        self.pass_time(900)
        self.expect("recovered")

    def test_long_wait_is_reported_once_before_the_recovery(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.replace(600)
        self.pass_time(900)
        self.expect("waiting", "recovered")

    def wait_for(self, name):
        self.observer.record(*host_schema.WAITS[name])
        self.publish()

    def said(self):
        """The names of the messages, without the time that a wait adds."""
        texts = [text.split(" Waiting since ")[0] for text in self.sent]
        self.sent.clear()
        return [next(name for name, sentence in rules.SENTENCES.items() if sentence == text) for text in texts]

    def test_every_wait_is_said_reminded_and_cleared(self):
        for name in host_schema.WAITS:
            with self.subTest(name=name):
                self.start()
                self.ready()
                self.pass_time(300)
                self.wait_for(name)
                self.pass_time(35)
                self.expect()
                self.pass_time(10)
                self.assertRegex(self.sent[0], r" Waiting since 20[0-9-]{8} [0-9:]{5} UTC\.$")
                self.assertEqual(self.said(), [name])
                self.pass_time(3570)
                self.expect()
                # The reminder does not depend on the reader's memory.
                self.reader = self.fresh()
                self.pass_time(90)
                self.assertEqual(self.said(), [name])
                # A quiet day needs no more than a look a minute.
                self.pass_time(86_280, step=60)
                self.assertEqual(self.reader.rules.awake, 0)
                self.expect()
                self.pass_time(180)
                self.assertEqual(self.said(), [name])
                self.ready()
                self.pass_time(600)
                self.expect("cleared")
                self.end(clean=True)
                self.pass_time(300)
                self.expect()

    def test_a_wait_that_ends_in_a_fault_a_stop_or_a_silent_supervisor(self):
        for end, name in ((lambda: self.end(clean=False), "blocked"), (lambda: self.end(clean=True), None),
                          (self.crash_supervisor, "silent")):
            with self.subTest(name=name):
                self.start()
                self.ready()
                self.pass_time(300)
                self.sent.clear()
                self.wait_for("office_route")
                self.pass_time(60)
                self.assertEqual(self.said(), ["office_route"])
                end()
                self.pass_time(4500)
                self.assertEqual(self.said(), [name] if name else [])
                if name:
                    host_control.acknowledge(PROJECT)
                self.pass_time(60)

    def test_a_wait_is_one_outage_whatever_its_cause(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.wait_for("address_check")
        self.pass_time(60)
        since = self.sent[0].split("Waiting since ")[1]
        self.assertEqual(self.said(), ["address_check"])
        self.pass_time(600)
        self.wait_for("office_route")
        self.pass_time(600)
        self.expect()
        self.pass_time(2520)
        self.assertTrue(self.sent[0].endswith(since))
        self.assertEqual(self.said(), ["office_route"])
        self.wait_for("secret_store")
        self.pass_time(600)
        self.expect()
        # A line that comes and goes within the settling time is the same outage.
        for name in ("address_check", "office_route") * 5:
            self.ready()
            self.pass_time(30)
            self.wait_for(name)
            self.pass_time(70)
        self.expect()

    def test_a_wait_that_turns_into_another_job_for_a_person_is_said_again(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.wait_for("office_route")
        self.pass_time(60)
        self.assertEqual(self.said(), ["office_route"])
        for name in ("usage_database", "usage_record"):
            self.wait_for(name)
            self.pass_time(10)
            self.assertEqual(self.said(), [name])
        # Back and forth is still the same outage, also for a reader that was restarted.
        self.reader = self.fresh()
        for name in ("office_route", "usage_database", "usage_record") * 3:
            self.wait_for(name)
            self.pass_time(60)
        self.expect()
        self.ready()
        self.pass_time(600)
        self.expect("cleared")

    def test_the_store_that_is_away_after_the_repair_is_said_once_too(self):
        self.start()
        self.ready()
        self.pass_time(300)
        for name in ("usage_database", "secret_store"):
            self.wait_for(name)
            self.pass_time(900)
            self.assertEqual(self.said(), [name])
        self.ready()
        self.pass_time(600)
        self.expect("cleared")

    def test_waits_that_take_turns_are_not_silent(self):
        self.start()
        self.ready()
        self.pass_time(300)
        for name in ("usage_database", "office_route") * 4:
            self.wait_for(name)
            self.pass_time(30)
        self.assertEqual(self.said(), ["office_route", "usage_database"])

    def test_a_limit_of_the_store_is_said_once_also_around_usage_records(self):
        self.start()
        self.ready()
        self.pass_time(300)
        report = {"secretStore": {"state": "not_understood_limited", "since": START}}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            for name in ("secret_store", "usage_record", "secret_store"):
                self.wait_for(name)
                self.pass_time(90)
            self.assertEqual(self.said(), ["secret_store_unclear_limited", "usage_record"])

    def test_a_table_that_is_locked_for_a_while_is_no_message(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.wait_for("usage_database")
        self.pass_time(15)
        self.ready()
        self.pass_time(600)
        self.expect()

    def test_a_wait_for_a_store_whose_refusal_nobody_understood_has_its_own_sentence(self):
        self.start()
        self.ready()
        self.pass_time(300)
        report = {"secretStore": {"state": "not_understood", "since": START}}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.wait_for("secret_store")
            self.pass_time(60)
            self.assertEqual(len(self.sent), 1)
            self.assertTrue(self.sent[0].startswith(rules.SENTENCES["secret_store_unclear"]), self.sent)
            self.sent.clear()
            # The same outage under its usual name is not said again, only its reminder.
            report["secretStore"]["state"] = "refused"
            self.pass_time(600)
            self.expect()
            self.pass_time(3000)
            self.assertEqual(self.said(), ["secret_store"])
        self.assertEqual(json.loads((outside_reader.ROOT / "state.json").read_text())["down"][-1][0], "secret_store")

    def test_a_limit_that_begins_while_such_a_store_is_waited_for_is_said_once(self):
        self.start()
        self.ready()
        self.pass_time(300)
        report = {"secretStore": {"state": "not_understood", "since": START}}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.wait_for("secret_store")
            self.pass_time(60)
            self.assertEqual(self.said(), ["secret_store_unclear"])
            report["secretStore"]["state"] = "not_understood_limited"
            self.pass_time(15)
            self.assertEqual(self.said(), ["secret_store_unclear_limited"])
            # It comes and goes, also behind another cause, and is still the same outage.
            for state in ("not_understood", "not_understood_limited") * 3:
                report["secretStore"]["state"] = state
                self.wait_for("office_route")
                self.pass_time(15)
                self.wait_for("secret_store")
                self.pass_time(285)
            self.expect()
            self.pass_time(1800)
            self.assertEqual(self.said(), ["secret_store_unclear_limited"])
            self.pass_time(7200)
            self.expect()
        self.ready()
        self.pass_time(600)
        self.expect("cleared")

    def test_a_changing_cause_does_not_hold_back_the_message(self):
        self.start()
        self.ready()
        self.pass_time(300)
        for name in ("address_check", "office_route", "address_check"):
            self.wait_for(name)
            self.pass_time(25)
        self.assertEqual(self.said(), ["office_route"])

    def test_a_wait_that_goes_on_after_a_silent_supervisor_is_said_again(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.wait_for("office_route")
        self.pass_time(60)
        self.pass_time(90, writing=("health",))
        self.pass_time(60)
        self.assertEqual(self.said(), ["office_route", "silent", "office_route"])
        self.pass_time(3600)
        self.assertEqual(self.said(), ["office_route"])

    def test_the_previous_reader_can_use_the_record_unless_a_wait_is_open(self):
        path = outside_reader.ROOT / "state.json"
        keys = {"version", "recovered", "down", "open", "reported", "boot", "queue"}
        self.start()
        self.ready()
        self.pass_time(300)
        self.assertEqual(json.loads(path.read_text()).keys(), keys)
        self.wait_for("office_route")
        self.pass_time(60)
        self.assertEqual(json.loads(path.read_text()).keys(), keys | {"remind"})
        self.ready()
        self.pass_time(600)
        self.assertEqual(json.loads(path.read_text()).keys(), keys)

    def test_a_record_from_before_the_reminders_is_kept(self):
        self.pass_time(5)
        path = outside_reader.ROOT / "state.json"
        old = {key: value for key, value in rules.Rules().state.items() if key != "remind"}
        path.write_text(json.dumps({**old, "recovered": 4}))
        path.chmod(0o600)
        self.assertEqual(outside_reader.remembered(), {**rules.Rules().state, "recovered": 4})
        path.write_text(json.dumps({**rules.Rules().state, "remind": "soon"}))
        self.assertIsNone(outside_reader.remembered())

    def test_exhausted_replacements_are_distinct_from_a_block(self):
        self.start()
        self.ready()
        for key in host_schema.CLOSINGS:
            self.observer.record(*key, short=True)
        self.observer.restart("restart_exhausted", "attempt_limit", "wait", elapsedMs=1, lastProbeCause=None)
        self.end(clean=False)
        self.pass_time(600)
        self.expect("exhausted")

    def test_each_problem_of_a_serving_pool_is_said_once_and_cleared_once(self):
        for leaf, flags, name in (("watch", {"healthy": False}, "unhealthy"),
                                  ("watch", {"deliveryFailed": True}, "undelivered"),
                                  ("audit", {"healthy": False}, "audit"),
                                  ("usage", {"expiredPending": True}, "usage")):
            with self.subTest(name=name):
                self.start()
                self.ready()
                self.pass_time(300)
                self.services = {leaf: flags}
                self.pass_time(600)
                self.expect(name)
                # Coming and going inside the settling time is one incident.
                for services in ({}, {leaf: flags}, {}):
                    self.services = services
                    self.pass_time(100)
                self.expect()
                self.pass_time(300)
                self.expect("cleared")
                self.end(clean=True)

    def test_a_sign_in_that_cannot_be_renewed_is_said_only_when_time_is_short(self):
        self.start()
        self.ready()
        ends = self.now + 3_600_000
        report = {"renewals": [{"position": 1, "provider": "codex", "reason": "provider_busy", "until": ends}]}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.pass_time(2_550)
            self.expect()
            self.pass_time(600)
            self.expect("renewal")
            # It ran out, and that is still the same report.
            self.pass_time(900)
            self.expect()
            report["renewals"] = []
            self.pass_time(300)
            self.expect("cleared")
            # Nobody can say, for example after an upgrade from an older writer.
            report["renewals"] = None
            self.pass_time(300)
            self.expect()
            # An open one is not over because nobody can say, or because it was lost.
            row = {"position": 1, "provider": "codex", "reason": "provider_busy", "until": self.now}
            report["renewals"] = [row]
            self.pass_time(300)
            self.expect("renewal")
            for renewals in (None, [{**row, "reason": "lost"}], [{**row, "reason": "unconfirmed"}], [row]):
                report["renewals"] = renewals
                self.pass_time(300)
                self.expect()
            report["renewals"] = []
            self.pass_time(300)
            self.expect("cleared")
            # A lost one alone is said by Watch.
            report["renewals"] = [{**row, "reason": "lost"}]
            self.pass_time(300)
            self.expect()
        self.end(clean=True)

    def test_a_wait_without_an_end_after_a_late_renewal_is_said_once_and_reminded_every_day(self):
        self.start()
        self.ready()
        row = {"position": 1, "provider": "codex", "reason": "secret_store", "until": self.now + 1_200_000}
        report = {"renewals": [row]}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.pass_time(600)
            self.expect("renewal")
            # The access of every account has ended, and the store takes no renewal.
            self.pass_time(600)
            self.wait_for("secret_store")
            self.pass_time(60)
            self.assertEqual(self.said(), ["secret_store"])
            self.pass_time(3_480)
            self.expect()
            self.pass_time(120)
            self.assertEqual(self.said(), ["secret_store"])
            for _ in range(7):
                self.pass_time(86_400, step=60)
                self.assertEqual(self.said(), ["secret_store"])
            report["renewals"] = []
            self.ready()
            self.pass_time(600)
            self.expect("cleared")
        self.end(clean=True)

    def report_an_account(self, report):
        """A pool whose reader has said that an account can't renew, and which has then lost it."""
        self.start()
        self.ready()
        report["renewals"] = [{"position": 1, "provider": "codex", "reason": "provider_busy", "until": self.now}]
        self.pass_time(300)
        self.expect("renewal")
        report["renewals"] = [{"position": 1, "provider": "codex", "reason": "lost", "until": self.now}]
        self.pass_time(300)
        self.expect()

    def restart(self, how, report):
        """Start the pool anew. Its first reports say nothing of the accounts."""
        out, report["renewals"] = report["renewals"], None
        if how == "replaced":
            self.replace(60)
        else:
            clean = how == "stopped"
            self.end(clean=clean, failure=None if clean else ("service_exited", "serving", "engine"))
            self.pass_time(600)
            self.expect(*([] if clean else ["blocked"]), service=None if clean else "engine")
            if not clean:
                host_control.acknowledge(PROJECT)
                self.pass_time(60)
            self.reader = self.fresh()
            self.start()
            self.ready(8)
        self.pass_time(240)
        self.expect(*(["recovered"] if how == "replaced" else []))
        report["renewals"] = [{**row, "reason": "unconfirmed"} for row in out]

    def test_an_account_that_was_reported_and_is_out_holds_the_all_clear_across_a_restart(self):
        for how in ("replaced", "crashed", "stopped"):
            with self.subTest(how=how):
                report = {}
                with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
                    self.report_an_account(report)
                    self.restart(how, report)
                    self.pass_time(1200)
                    self.expect()
                    # Another problem that ends is no all-clear either.
                    self.services = {"audit": {"healthy": False}}
                    self.pass_time(300)
                    self.expect("audit")
                    self.services = {}
                    self.pass_time(600)
                    self.expect()
                    # Repaired, or signed out on purpose.
                    report["renewals"] = []
                    self.pass_time(170)
                    self.expect()
                    self.pass_time(30)
                    self.expect("cleared")
                    self.pass_time(1200)
                    self.expect()
                    self.end(clean=True)

    def test_a_pool_from_before_the_list_gets_its_all_clear_after_a_restart(self):
        for how, last in (("crashed", ["cleared"]), ("stopped", [])):
            with self.subTest(how=how):
                report = {}
                with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
                    self.report_an_account(report)
                    self.restart(how, report)
                    report["renewals"] = None
                    # It has not read its accounts yet, so it may still name them.
                    self.pass_time(1200)
                    self.expect()
                    report["inventoryEvidence"] = {"state": "available"}
                    self.pass_time(300)
                    self.expect(*last)
                    self.services = {"audit": {"healthy": False}}
                    self.pass_time(300)
                    self.services = {}
                    self.pass_time(300)
                    self.expect("audit", "cleared")
                    self.end(clean=True)

    def test_a_pool_that_forgets_its_accounts_at_a_planned_stop_gets_no_all_clear_for_them(self):
        report = {}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.report_an_account(report)
            self.restart("stopped", report)
            # As a release from before this one says it, with the account still out.
            report["renewals"] = []
            self.pass_time(1200)
            self.expect()

    def test_a_journal_that_cannot_be_read_does_not_pass_for_an_older_pool(self):
        report = {"inventoryEvidence": {"state": "available"}}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.report_an_account(report)
            self.restart("crashed", report)
            lost, report["renewals"] = report["renewals"], None
            # The writer leaves its file even when it can't say.
            (self.task / "pools-health/operator.json.renewals").write_text("{}")
            self.pass_time(2400)
            self.expect()
            report["renewals"] = lost
            self.pass_time(600)
            self.expect()
            report["renewals"] = []
            self.pass_time(300)
            self.expect("cleared")

    def test_a_run_whose_folders_are_unknown_does_not_end_the_report_of_an_account(self):
        report = {}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.report_an_account(report)
            found = host_store.evidence
            with patch.object(outside_reader.host_store, "evidence", lambda: (*found()[:2], None, None)):
                self.pass_time(600)
            self.expect("unfound")
            self.pass_time(600)
            self.expect()
            report["renewals"] = []
            self.pass_time(300)
            self.expect("cleared")

    def left_out(self, *accounts, read=(), order="a" * 16):
        """What the writer says: positions of Codex accounts left out, and of those read, with something left or not."""
        rows = [{"position": position, "provider": "codex", "reason": "credits_available"} for position in accounts]
        seen = [{"position": position, "provider": "codex", "left": left} for position, left in read]
        return {"accounts": rows, "read": seen, "unserved": ["codex"] if rows and not seen else [],
                "order": order}

    def test_an_account_left_out_for_weeks_is_said_once_and_holds_back_no_all_clear(self):
        out, none = self.left_out(2, read=[(1, True)]), self.left_out(read=[(1, True), (2, True), (3, True)])
        report = {"renewals": [], "leftOut": none}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.start()
            self.ready()
            self.pass_time(300)
            report["leftOut"] = out
            self.pass_time(60)
            self.expect()
            self.pass_time(60)
            self.expect("account")
            self.pass_time(7200)
            self.expect()
            # Another problem comes, is said and ends as without it.
            self.services = {"watch": {"healthy": False}}
            self.pass_time(60)
            self.expect("unhealthy")
            # The account itself could not be read. That is not its return.
            report["leftOut"] = self.left_out(read=[(1, True)])
            self.pass_time(600)
            self.expect()
            report["leftOut"], self.services = out, {}
            self.pass_time(300)
            self.expect("cleared")
            for how in ("stopped", "replaced"):
                report["leftOut"] = None
                self.restart(how, report)
                report["renewals"], report["leftOut"] = [], out
                self.pass_time(1200)
                self.expect()
            # Another one is news. The return of both is told too, once.
            report["leftOut"] = self.left_out(2, 3, read=[(1, True)])
            self.pass_time(300)
            self.expect("account")
            report["leftOut"] = none
            self.pass_time(170)
            self.expect()
            self.pass_time(600)
            self.expect("account_back")
            self.end(clean=True)
            self.pass_time(600)
            self.expect()

    def test_a_usage_page_silent_for_six_hours_is_said_once_and_is_no_fault(self):
        none = self.left_out(read=[(1, True)])
        report = {"renewals": [], "leftOut": none, "usagePages": []}

        def silent(hours, answered=True):
            return [{"position": 1, "provider": "claude", "since": self.now - int(hours * 3_600_000),
                     "answered": answered, "counted": False}]

        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.start()
            self.ready()
            # An account without any answer does not serve. That is Watch's to report.
            for pages in ([], silent(5.5), silent(30, answered=False), None):
                report["usagePages"] = pages
                self.pass_time(300)
                self.expect()
            report["usagePages"] = silent(6.1)
            self.pass_time(120)
            self.expect("page")
            # Neither time nor a look without an answer nor a second account says it again.
            for pages in (silent(20), None, silent(20) + silent(8)):
                report["usagePages"] = pages
                self.pass_time(1200)
                self.expect()
            report["usagePages"] = []
            self.pass_time(600)
            self.expect("page_back")
            # ChatGPT's are in a list of their own.
            row = {"position": 2, "provider": "codex", "word": "proven"}
            report["answers"] = [{**row, "since": self.now - 7 * 3_600_000, "answered": True}]
            self.pass_time(120)
            self.expect("page")
            # Nobody can say it now, though the writer has the list. That is no good news.
            report["answers"] = None
            (self.task / "pools-health/operator.json.answers").write_text("{}")
            self.pass_time(1800)
            self.expect()
            report["answers"] = [row]
            self.pass_time(600)
            self.expect("page_back")
            self.end(clean=True)

    def test_a_silent_usage_page_answers_again_only_once_every_page_has_answered(self):
        """A new proxy starts from nothing, and a new sign-in too. The account then waits for the page's first answer."""
        def waiting(position):
            return {"position": position, "provider": "claude", "since": self.now, "answered": False, "counted": False}

        for how in ("a new sign-in", "stopped", "replaced"):
            with self.subTest(how=how):
                none = self.left_out(read=[(1, True)])
                report = {"renewals": [], "leftOut": none, "usagePages": [
                    {**waiting(1), "since": self.now - 7 * 3_600_000, "answered": True}]}
                with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
                    self.start()
                    self.ready()
                    self.pass_time(120)
                    self.expect("page")
                    if how != "a new sign-in":
                        report["leftOut"] = report["usagePages"] = None
                        self.restart(how, report)
                        report["leftOut"] = none
                    # It serves nobody now. No page has answered, whatever another account's does.
                    for pages in ([waiting(1)], [waiting(1), waiting(2)], [waiting(2)]):
                        report["usagePages"] = pages
                        self.pass_time(1800)
                        self.expect()
                    report["usagePages"] = []
                    self.pass_time(170)
                    self.expect()
                    self.pass_time(30)
                    self.expect("page_back")
                    self.pass_time(1200)
                    self.expect()
                    self.end(clean=True)
                self.reader = self.fresh()

    def test_a_provider_nobody_can_use_is_said_once_and_its_return_only_when_an_account_has_something_left(self):
        report = {"renewals": [], "leftOut": self.left_out(1)}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.start()
            self.ready()
            # The other account's lost sign-in keeps Watch unhealthy. That must not hold this back.
            self.services = {"watch": {"healthy": False}}
            self.pass_time(120)
            self.expect("account")
            self.pass_time(300)
            self.expect("unhealthy", "unserved_codex")
            self.pass_time(7200)
            self.expect()
            # One is read for a moment, or comes back with nothing left: still no answer for anybody.
            report["leftOut"] = self.left_out(1, read=[(2, True)])
            self.pass_time(60)
            report["leftOut"] = self.left_out(1, read=[(2, False)])
            self.pass_time(600)
            self.expect()
            report["leftOut"] = self.left_out(1, read=[(2, True)])
            self.pass_time(600)
            self.expect("unserved_codex_back")
            # Signed out by an administrator. Nothing serves because of that.
            report["leftOut"] = self.left_out(read=[(2, True)])
            self.pass_time(600)
            self.expect()
            self.end(clean=True)

    def test_a_changed_accounts_file_makes_nothing_said_wrong(self):
        report = {"renewals": [], "leftOut": self.left_out(2, read=[(1, True)])}
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.start()
            self.ready()
            self.pass_time(300)
            self.expect("account")
            # The first entry is gone. The same account is now the first one, and the second place is another's.
            report["leftOut"] = self.left_out(1, read=[(2, True)], order="b" * 16)
            self.pass_time(900)
            self.expect("account")
            self.assertEqual(self.fresh().rules.out, ["account 1 " + "b" * 16])
            report["leftOut"] = self.left_out(read=[(1, True), (2, True)], order="b" * 16)
            self.pass_time(300)
            self.expect("account_back")
            self.end(clean=True)

    def test_one_look_without_an_answer_starts_nothing_anew(self):
        report = {"renewals": [], "leftOut": self.left_out(1)}
        said = self.left_out(1)
        with patch.object(outside_reader.signals, "check_writer", lambda *_, **__: (report, 0)):
            self.start()
            self.ready()

            def gaps(answer, times):
                for _ in range(times):
                    report["leftOut"] = answer
                    self.pass_time(55)
                    report["leftOut"] = None
                    self.pass_time(5)

            gaps(said, 2)
            self.expect("account")
            gaps(said, 3)
            self.expect("unserved_codex")
            gaps(self.left_out(read=[(1, True)]), 4)
            self.expect("account_back", "unserved_codex_back")
            # Minutes without an answer prove nothing.
            report["leftOut"] = said
            self.pass_time(80)
            report["leftOut"] = None
            self.pass_time(600)
            report["leftOut"] = said
            self.pass_time(80)
            self.expect()
            self.pass_time(20)
            self.expect("account")
            self.end(clean=True)

    def test_what_is_left_out_has_a_record_of_its_own_that_an_earlier_reader_never_sees(self):
        self.reader.rules.out = ["account 2"]
        self.reader.remember()
        self.assertEqual(self.fresh().rules.out, ["account 2"])
        # Exactly what a reader from before this one accepts.
        self.assertEqual(outside_reader.load("state.json").keys(),
                         {"version", "recovered", "down", "open", "reported", "boot", "queue"})
        for out in ("account 2", [2], [""], ["private 2"], {}):
            outside_reader.save("left-out.json", out)
            self.assertEqual(self.fresh().rules.out, [])
        self.assertIsNotNone(outside_reader.remembered())

    def test_short_failures_and_the_first_minutes_stay_quiet(self):
        self.start()
        self.ready()
        self.services = {"watch": {"healthy": False}}
        self.pass_time(115)
        self.services = {}
        self.pass_time(120)
        self.services = {"audit": {"healthy": False}, "watch": {"deliveryFailed": True}}
        self.pass_time(35)
        self.services = {}
        self.pass_time(600)
        self.expect()

    def test_stale_missing_malformed_and_future_files_are_silence(self):
        def stale(_):
            pass

        def missing(path):
            path.unlink(missing_ok=True)

        def malformed(path):
            path.write_text('{"checkedAt":' + MARKER)

        def future(path):
            path.write_text(json.dumps({"checkedAt": self.now + 10**9, "healthy": True, "deliveryFailed": False}))

        for fault in (stale, missing, malformed, future):
            with self.subTest(fault=fault.__name__):
                self.start()
                self.ready()
                self.pass_time(300)
                for _ in range(0, 110, 5):
                    fault(self.task / "watch-health/watch.json")
                    self.sample("pools", "audit", healthy=True)
                    self.sample("pools", "usage", expiredPending=False)
                    self.pass_time(5, writing=("host",))
                self.expect()
                for _ in range(0, 300, 5):
                    fault(self.task / "watch-health/watch.json")
                    self.sample("pools", "audit", healthy=True)
                    self.sample("pools", "usage", expiredPending=False)
                    self.pass_time(5, writing=("host",))
                self.expect("watch_silent")
                self.pass_time(300)
                self.expect("cleared")
                self.end(clean=True)
        self.assertNotIn(MARKER, self.console.getvalue() + self.errors.getvalue())

    def test_silent_writer_and_a_run_whose_folders_are_unknown(self):
        self.start()
        self.ready()
        self.pass_time(100)
        for _ in range(0, 300, 5):
            self.sample("watch", "watch", healthy=True, deliveryFailed=False)
            self.pass_time(5, writing=("host",))
        self.expect("writer_silent")
        self.end(clean=True)
        self.start(announce=False)
        self.ready()
        self.pass_time(300)
        self.expect("unfound")
        self.end(clean=True)

    def test_unreadable_records_are_reported_and_a_lost_record_is_too(self):
        self.start()
        self.ready()
        self.pass_time(60)
        path = host_control.ROOT / "control.json"
        saved = path.read_bytes()
        for fault in (lambda: path.write_text(MARKER), path.unlink):
            fault()
            self.pass_time(300)
            self.expect("unreadable")
            path.write_bytes(saved)
            path.chmod(0o600)
            self.pass_time(300)
            self.expect("cleared")

    def test_failed_publication_is_reported(self):
        self.start()
        self.ready()
        self.observer.failed = True
        self.pass_time(300)
        self.expect("unrecorded")

    def test_gateway_loss_and_a_configured_gateway(self):
        written = []

        def front(phase, reason=None):
            history = front_history.History(
                SimpleNamespace(run=1, ordinal=0, generation=7), 0, write=written.append)
            history.record(phase, reason, observed=0, wall=self.now)
            host_store._replace("front", written[-1])

        self.start(gateway=True)
        self.ready()
        self.gateway = lambda: front("awaiting_configuration")
        self.pass_time(300)
        self.gateway = lambda: front("serving")
        self.pass_time(300)
        self.expect()
        self.gateway = lambda: front("unavailable", "prolonged_unavailability")
        self.pass_time(300)
        self.expect("gateway")
        self.gateway = lambda: front("serving", "prolonged_unavailability")
        self.pass_time(300)
        self.expect("cleared")
        front("retired", "evidence_lost")
        self.gateway = None
        self.pass_time(300)
        self.expect("gateway")

    def test_unreachable_webhook_keeps_order_across_a_restart_and_ends_the_heartbeat(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.working = False
        self.end(clean=False, failure=("service_exited", "serving", "proxy"))
        self.pass_time(300)
        self.reader = self.fresh()
        host_control.acknowledge(PROJECT)
        self.start()
        self.ready(8)
        self.pass_time(700)
        beats = self.beats
        self.pass_time(300)
        self.assertEqual(self.beats, beats)
        self.assertEqual(self.errors.getvalue().count("The webhook accepted no message."), 2)
        self.working = True
        self.pass_time(300)
        self.assertEqual(self.sent, [rules.SENTENCES["blocked"] + " First fault: proxy.", rules.SENTENCES["cleared"]])
        self.assertGreater(self.beats, beats)

    def test_sleeping_host_does_not_look_dead(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.now += 3_600_000
        self.pass_time(5, writing=())
        self.pass_time(300)
        self.expect()

    def silence(self, seconds=120):
        """Host records stop, everything else goes on."""
        self.pass_time(seconds, writing=("health",))

    def test_second_outage_of_a_run_is_reported_while_another_problem_stays_open(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.silence()
        self.observer.failed = True
        self.pass_time(600)
        self.expect("silent", "unrecorded")
        self.crash_supervisor()
        self.pass_time(600)
        self.expect("silent")

    def test_open_problem_is_not_repeated_after_a_short_silence(self):
        self.start()
        self.ready()
        self.services = {"watch": {"healthy": False}}
        self.pass_time(300)
        self.silence()
        self.pass_time(600)
        self.expect("unhealthy", "silent")
        self.crash_supervisor()
        self.pass_time(600)
        self.expect("silent")

    def test_records_unreadable_again_after_a_planned_stop_are_reported_again(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.end(clean=True)
        path = host_control.ROOT / "control.json"
        saved = path.read_bytes()
        for _ in range(2):
            path.write_text(MARKER)
            self.pass_time(300)
            self.expect("unreadable")
            path.write_bytes(saved)
            self.pass_time(300)
        # The outage still ends with one message once the pool serves again.
        self.start()
        self.ready(8)
        self.pass_time(600)
        self.expect("cleared")

    def test_nothing_is_cleared_before_watch_could_show_a_problem(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.end(clean=False)
        self.pass_time(60)
        host_control.acknowledge(PROJECT)
        self.start()
        self.ready(8)
        self.expect("blocked")
        self.services = {"watch": {"healthy": False}}
        # Its checks fall 57 seconds past each minute of service and take eight to be written.
        for elapsed in range(0, 600, 5):
            if elapsed > 60 and elapsed % 60 == 5:
                self.now -= 8_000
                self.sample("watch", "watch", healthy=False, deliveryFailed=False)
                self.now += 8_000
            self.sample("pools", "audit", healthy=True)
            self.sample("pools", "usage", expiredPending=False)
            self.pass_time(5, writing=("host",))
        self.expect("unhealthy")

    def test_returning_problem_is_reported_although_watch_never_started(self):
        def serve(seconds, healthy):
            for _ in range(0, seconds, 5):
                self.sample("pools", "audit", healthy=healthy)
                self.sample("pools", "usage", expiredPending=False)
                self.pass_time(5, writing=("host",))

        self.start()
        self.ready()
        serve(300, True)
        self.expect("watch_silent")
        for _ in range(2):
            serve(300, False)
            self.expect("audit")
            serve(300, True)
        self.expect()

    def test_outage_soon_after_a_recovery_is_reported(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.silence(80)
        self.replace(60)
        self.pass_time(60)
        self.crash_supervisor()
        self.pass_time(600)
        self.expect("silent", "recovered", "silent")

    def test_long_replacement_is_not_waiting_again_just_after_it_recovered(self):
        self.start()
        self.ready()
        self.pass_time(60)
        ready = self.ready
        # Look between the recovery record and the ready record of the supervisor.
        with patch.object(self, "ready", lambda generation: (self.pass_time(5, writing=("host",)), ready(generation))):
            self.replace(600)
        self.pass_time(600)
        self.expect("waiting", "recovered")

    def test_alternating_outages_are_each_said_once(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.end(clean=False)
        path = host_control.ROOT / "control.json"
        saved = path.read_bytes()
        for _ in range(4):
            self.pass_time(60)
            path.write_text(MARKER)
            self.pass_time(60)
            path.write_bytes(saved)
        self.expect("blocked", "unreadable")

    def test_reboot_is_not_said_again_while_the_next_run_begins(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.crash_supervisor()
        self.boot = "after"
        self.reader = self.fresh()
        self.pass_time(300)
        self.expect("rebooted")
        host_control.acknowledge(PROJECT)
        self.pass_time(60)
        # The control record of a new run appears before its first host record.
        with patch.object(self, "publish"):
            self.start()
            self.pass_time(10, writing=())
        self.expect()
        self.ready(8)
        self.pass_time(600)
        self.expect("cleared")

    def test_further_reboots_of_a_pool_that_is_still_down_are_one_outage(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.crash_supervisor()
        for boot in ("second", "third", "fourth"):
            self.boot = boot
            self.reader = self.fresh()
            self.pass_time(300)
        self.expect("rebooted")

    def test_supervisor_that_dies_after_a_long_wait_is_reported_again(self):
        self.start()
        self.ready()
        self.pass_time(300)
        self.silence()
        self.observer.record("stage", "draining", "drain")
        self.pass_time(600, writing=("host",))
        self.expect("silent", "waiting")
        self.crash_supervisor()
        self.pass_time(600)
        self.expect("silent")

    def test_reboot_after_a_reported_block_is_not_a_second_outage(self):
        self.start()
        self.ready()
        self.pass_time(60)
        self.end(clean=False)
        self.pass_time(60)
        self.expect("blocked")
        self.boot = "after"
        self.reader = self.fresh()
        self.pass_time(60)
        host_control.acknowledge(PROJECT)
        self.pass_time(600)
        self.expect()

    def test_clock_corrected_after_a_reboot_does_not_blame_the_next_planned_stop(self):
        self.start()
        self.ready()
        self.pass_time(60)
        # The host goes down with the pool and comes back with its clock an hour ahead.
        self.end(clean=True)
        self.boot = "after"
        self.now += 3_600_000
        self.reader = self.fresh()
        self.pass_time(10)
        self.now -= 3_600_000 - 20_000
        self.start()
        self.ready(8)
        self.pass_time(300)
        self.end(clean=True)
        self.pass_time(600)
        self.expect()

    def test_pool_starts_even_if_neither_the_record_nor_the_warning_can_be_written(self):
        broken = SimpleNamespace(write=lambda _: (_ for _ in ()).throw(BrokenPipeError()), flush=lambda: None)
        with patch.object(host_store, "announce", side_effect=OSError), patch.object(sys, "stderr", broken):
            launch.announce(SimpleNamespace(run_sequence=1), SimpleNamespace(task=self.task, supervised_front=False))

    def test_unusable_own_record_is_replaced(self):
        path = outside_reader.ROOT / "state.json"
        for text in ("[]", "{", json.dumps({**rules.Rules().state, "down": [[MARKER, 1]]}), json.dumps({**rules.Rules().state, "down": None}),
                     json.dumps({**rules.Rules().state, "queue": [1]})):
            path.write_text(text)
            path.chmod(0o600)
            self.assertIsNone(outside_reader.remembered())
        self.assertNotIn(MARKER, self.errors.getvalue())

    def test_messages_and_files_hold_no_private_value(self):
        self.start()
        self.ready()
        self.end(clean=False, failure=("service_exited", "serving", "engine"))
        self.pass_time(60)
        for text in (*self.sent, (outside_reader.ROOT / "state.json").read_text(), self.console.getvalue()):
            self.assertNotIn(PROJECT, text)
            self.assertNotIn(str(self.root), text)

    def test_release_carries_the_reader(self):
        for name in ("outside_reader.py", "reader_rules.py"):
            self.assertIn(name, release.HOST_FILES)


class Guide(unittest.TestCase):
    def test_a_pool_that_needs_attention_names_both_lists(self):
        # The reader does not know the provider. A Claude account that waits for its usage page is only in the second.
        self.assertEqual(rules.SENTENCES["unhealthy"], (
            "Watch reports that the pool needs attention. See \"accountsOut\" in the operator report first, "
            "\"usagePages\" and \"answers\" too, then capacity and quota readings."))

    def test_every_sentence_and_the_restart_steps_are_documented(self):
        guide = (release.HERE / "outside-reader.md").read_text()
        for name, sentence in rules.SENTENCES.items():
            with self.subTest(name=name):
                rows = [line.split("|")[1].strip() for line in guide.splitlines() if line.startswith("| The ")
                        or line.startswith(("| Watch", "| Delivery", "| Some", "| An ", "| Nobody"))]
                self.assertTrue(any(sentence.startswith(row) for row in rows))
        self.assertIn("\n### Restart by hand after a crash\n", (release.HERE / "supervisor.md").read_text())
        self.assertIn('"Restart by hand after a crash"', rules.GUIDE)
        self.assertIn("\n### Wait for something outside the pool\n", (release.HERE / "supervisor.md").read_text())
        self.assertIn('"Wait for something outside the pool"', rules.WAIT)
        self.assertIn("\n### Wait for the usage records\n", (release.HERE / "supervisor.md").read_text())
        self.assertIn('"Wait for the usage records"', rules.REPAIR)

    def test_restart_steps_stop_when_docker_cannot_list_what_is_left(self):
        text = (release.HERE / "supervisor.md").read_text().split("### Restart by hand after a crash", 1)[1]
        steps = [part.split("```")[0] for part in text.split("```sh\n")[1:]]
        self.assertEqual(len(steps), 3)
        with tempfile.TemporaryDirectory() as folder:
            for name, code in (("docker", 1), ("python3", 0), ("sleep", 0)):
                path = Path(folder) / name
                path.write_text(f"#!/bin/sh\nexit {code}\n")
                path.chmod(0o700)
            environment = {"PATH": folder + os.pathsep + os.defpath, "PROJECT": PROJECT}
            for name in ("flock", "pgrep"):
                path = Path(folder) / name
                path.write_text(f"#!/bin/sh\nexit {2 if name == 'pgrep' else 0}\n")
                path.chmod(0o700)
            for step, script in enumerate(steps, 1):
                with self.subTest(step=step):
                    self.assertNotEqual(subprocess.run(["bash", "-c", script], env=environment, timeout=10,
                                                       capture_output=True).returncode, 0)


class Delivery(unittest.TestCase):
    def setUp(self):
        self.receiver = Receiver()
        self.addCleanup(lambda: self.receiver.close())
        self.address = f"http://127.0.0.1:{self.receiver.port}/hook?key={MARKER}"

    def test_post_heartbeat_refusal_redirect_and_silence(self):
        self.assertTrue(outside_reader.request(self.address, {"text": "one"}))
        self.assertTrue(outside_reader.request(self.address))
        self.assertEqual((self.receiver.posts, self.receiver.beats), ([{"text": "one"}], 1))
        for status in (302, 404, 500):
            self.receiver.status = status
            self.assertFalse(outside_reader.request(self.address, {"text": "two"}))
        with patch.object(outside_reader, "SEND_SECONDS", 0.001):
            self.assertFalse(outside_reader.request(self.address, {"text": "late"}))

    def test_address_reaches_only_the_child_input(self):
        with patch.object(subprocess, "run", side_effect=OSError(MARKER)) as run:
            self.assertFalse(outside_reader.request(self.address, {"text": "x"}))
        self.assertNotIn(MARKER, str(run.call_args.args) + str(run.call_args.kwargs["env"]))

    def test_refused_addresses(self):
        for text in ("", "ftp://example.org", "http://example.org/hook", "https://", "https://example.org/a b",
                     "https://user@example.org", "https://example.org/#x", "https://example.org:0", "https://é.org"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                outside_reader.address(text)

    def test_setup_saves_only_tested_addresses_and_prints_neither(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve() / "reader"
            with patch.object(outside_reader, "ROOT", root), \
                    patch.object(host_control, "ADMIN", os.geteuid()), redirect_stdout(StringIO()) as output:
                self.receiver.status = 500
                with patch.object(sys, "stdin", StringIO(self.address + "\n\n")), \
                        self.assertRaises(SystemExit) as refused:
                    outside_reader.setup()
                self.assertFalse(root.exists())
                self.receiver.status = 200
                with patch.object(sys, "stdin", StringIO(self.address + "\n" + self.address + "\n")):
                    outside_reader.setup()
                path = root / "settings.json"
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(json.loads(path.read_bytes()), {"webhook": self.address, "heartbeat": self.address})
            self.assertNotIn(MARKER, output.getvalue() + str(refused.exception))


class SeveralAddresses(unittest.TestCase):
    """The real child on real sockets. Only the name lookup is made up."""

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.folder = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        # A full queue of new connections swallows the next one, as a firewall's DROP does.
        full = stack.enter_context(socket.create_server(("127.0.0.1", 0), backlog=0))
        self.swallowed = full.getsockname()
        for _ in range(1000):
            filler = stack.enter_context(socket.socket())
            filler.settimeout(0.3)
            try:
                filler.connect(self.swallowed)
            except TimeoutError:
                break
        else:
            self.fail("The queue never filled.")
        stack.enter_context(patch.object(outside_reader, "HERE", self.folder))

    def swallowed_six(self):
        return socket.AF_INET6, ("::ffff:127.0.0.1", self.swallowed[1], 0, 0)

    def ask(self, addresses, url="http://localhost/hook"):
        found = [(int(family), int(socket.SOCK_STREAM), 6, "", where) for family, where in addresses]
        (self.folder / "outside_reader.py").write_text(f"""import socket, sys
sys.path.insert(0, {str(Path(__file__).resolve().parent)!r})
from managed import outside_reader
socket.getaddrinfo = lambda *_, **__: {found!r}
sys.exit(outside_reader.send())
""")
        began = time.monotonic()
        return outside_reader.request(url, {"text": "one"}), time.monotonic() - began

    def test_one_address_that_answers_is_enough(self):
        receiver = Receiver()
        self.addCleanup(receiver.close)
        good, dead = (socket.AF_INET, ("127.0.0.1", receiver.port)), (socket.AF_INET, self.swallowed)
        for name, addresses in (("one IPv6", [self.swallowed_six(), good]), ("IPv4 only", [dead, good]),
                                ("many IPv6", [self.swallowed_six()] * 30 + [good]),
                                ("refused", [(socket.AF_INET, ("127.0.0.1", 1)), good])):
            with self.subTest(name=name):
                delivered, took = self.ask(addresses)
                self.assertTrue(delivered)
                # Waiting for one address to fail, or for every IPv6 address first, takes longer.
                self.assertLess(took, 5)
                self.assertEqual(receiver.posts, [{"text": "one"}])
                receiver.posts.clear()

    def test_no_address_answers(self):
        with patch.object(outside_reader, "SEND_SECONDS", 2):
            delivered, took = self.ask([self.swallowed_six(), (socket.AF_INET, self.swallowed)])
        self.assertFalse(delivered)
        self.assertLess(took, 4)

    def test_certificate_must_carry_the_name_at_every_address(self):
        certificate, key = self.folder / "certificate.pem", self.folder / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-nodes", "-days", "1", "-subj", "/CN=right.example.org", "-addext",
                        "subjectAltName=DNS:right.example.org", "-keyout", key, "-out", certificate],
                       check=True, capture_output=True)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certificate, key)
        receiver = Receiver(tls=context)
        self.addCleanup(receiver.close)
        good = socket.AF_INET, ("127.0.0.1", receiver.port)
        with patch.dict(os.environ, SSL_CERT_FILE=str(certificate)):
            for addresses in ([good], [self.swallowed_six(), good]):
                self.assertFalse(self.ask(addresses, "https://wrong.example.org/hook")[0])
                self.assertEqual(receiver.posts, [])
                self.assertTrue(self.ask(addresses, "https://right.example.org/hook")[0])
                self.assertEqual(receiver.posts, [{"text": "one"}])
                receiver.posts.clear()


if __name__ == "__main__":
    unittest.main()
