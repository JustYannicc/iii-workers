"""Run the outside reader while the pool waits for something outside, for days on a fake clock."""
import json
import unittest
from unittest.mock import patch

from managed import host_control, host_schema, outside_reader
from managed import reader_rules as rules
from managed.tests.reader_case import PROJECT, START, ReaderCase


class Waits(ReaderCase):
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


if __name__ == "__main__":
    unittest.main()
