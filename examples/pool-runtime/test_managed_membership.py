"""Check project membership independently of the writer's exit evidence."""
import time
import unittest
from unittest.mock import Mock

from managed import restart_stop


CORE = {"engine", "proxy", "access", "ledger", "watch"}
IDS = {name: f"{index:064x}" for index, name in enumerate(sorted(CORE | {"pools", "settings", "gateway"}))}
STATES = {"created": "created 0 false 0 0", "running": "running 0 false 0 42", "exited": "exited 0 false 0 0"}


class Project:
    def __init__(self, extra, writer=STATES["running"]):
        self.deadline = time.monotonic() + 10
        self.peers = dict.fromkeys(CORE, "running") | extra
        self.started = {name: IDS[name] for name in ("pools", *self.peers)}
        self.project = "managed-" + "a" * 24
        self.members = list(self.started.values())
        self.rows = []
        for role, ident in self.started.items():
            state = writer if role == "pools" else STATES[self.peers[role]]
            self.rows.append(f"{ident} {role} {state} 1970-01-01T00:02:08.000000001Z")
        self.docker = Mock(side_effect=self.reply)

    def reply(self, command, *args, timeout):
        if command == "ps":
            return "\n".join(reversed(self.members)).encode()
        if command == "inspect":
            return "\n".join(self.rows).encode()
        raise AssertionError(command)


class Membership(unittest.TestCase):
    def test_each_phase_requires_exact_members_and_states_even_after_writer_exit(self):
        for extra in ({}, {"settings": "created"}, {"settings": "running"},
                      {"settings": "running", "gateway": "created"},
                      {"settings": "running", "gateway": "running"},
                      {"settings": "running", "gateway": "exited"}, {"settings": "exited"}):
            for code in (81, 82):
                with self.subTest(extra=extra, code=code):
                    task = Project(extra, f"exited {code} false 0 0")
                    self.assertEqual(restart_stop.inspect_phase(task, task.deadline, task.peers),
                                     (f"exited {code} false".encode(), 128_000_000_001))
                    if extra:
                        with self.assertRaises(ValueError):
                            restart_stop.inspect(task, task.deadline)
                    last = next(reversed(task.peers))
                    state = STATES[task.peers[last]]
                    for wrong in (set(STATES.values()) - {state}) | {"running 0 false 1 42"}:
                        with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                            other = Project(extra)
                            other.rows[-1] = other.rows[-1].replace(state, wrong)
                            restart_stop.inspect_phase(other, other.deadline, other.peers)

    def test_only_watch_can_be_stopped_in_production_after_drain(self):
        task = Project({})
        self.assertIsNone(restart_stop.inspect(task, task.deadline))
        listing, inspection = task.docker.call_args_list
        self.assertEqual(listing.args, ("ps", "-aq", "--no-trunc", "--filter",
                                        "label=com.docker.compose.project=" + task.project))
        self.assertIn('index .Config.Labels "com.docker.compose.service"', inspection.args[2])
        self.assertEqual(inspection.args[3:], tuple(task.started.values()))
        with self.assertRaises(ValueError):
            restart_stop.inspect(task, task.deadline, watch_stopped=True)
        task = Project({"watch": "exited"})
        self.assertIsNone(restart_stop.inspect(task, task.deadline, watch_stopped=True))
        with self.assertRaises(ValueError):
            restart_stop.inspect(task, task.deadline)

    def test_extra_missing_duplicate_or_substituted_members_block_inspection(self):
        task = Project({})
        original = task.members
        for members in (original + [IDS["gateway"]], original[:-1], original[:-1] + [original[0]],
                        original[:-1] + [IDS["gateway"]]):
            with self.subTest(members=members), self.assertRaises(ValueError):
                task.members = members
                restart_stop.inspect(task, task.deadline)
        task.started["watch"] = IDS["pools"]
        task.members = list(task.started.values())
        with self.assertRaises(ValueError):
            restart_stop.inspect(task, task.deadline)

    def test_inspect_must_confirm_every_original_id_and_role(self):
        task = Project({})
        rows = task.rows
        for response in (rows[:-1], rows + [rows[0]], rows[::-1],
                         [rows[0].replace(" pools ", " watch "), *rows[1:]],
                         [rows[0].replace(IDS["pools"], IDS["gateway"]), *rows[1:]]):
            with self.subTest(response=response), self.assertRaises(ValueError):
                task.rows = response
                restart_stop.inspect(task, task.deadline)
