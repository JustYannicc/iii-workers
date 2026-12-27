"""A serving check without an answer and a missing worker get the ordinary grace. The commands are faked, everything that reads them is real."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from managed import console_port, docker_task, host_schema, host_signals, launch, serving
from managed.host_task import SupervisorShutdown
from managed.task_files import WORKERS

FIRST_LOOK = 2
ROLES = ("pools", "ledger", "access")
LOOKS = ("inspect", "workers", "watch", *ROLES, "generation")
# What the host history says about a failed command: its stage and service.
NAMED = {"inspect": ("inspect", None), "generation": ("database", None),
         "workers": ("serving", "engine"), "watch": ("serving", "engine"), **{role: ("serving", role) for role in ROLES}}
SERVES = ("task_ready", "serving", None)
READY = {"pools": {"protocol": 1, "ready": True}, "ledger": {"state": "ready"}, "access": {"ready": True}}


def failed(code=1):
    return subprocess.CalledProcessError(code, "private")


class Pool(docker_task.DockerTask):
    """A started task. `answers` replaces what one command says while the pool serves."""

    def __init__(self, task, console):
        with patch.dict(os.environ, POOLS_IMAGE="example@sha256:" + "a" * 64):
            super().__init__(task / "base.json", task, task, "example", 90_000)
        self.console, self.backend = console, "keeper"
        self.pause_enabled = self.created = self.watch_redaction_confirmed = True
        self.stopping = self.probe_stop = SupervisorShutdown()
        self.now = self.ready = 0
        self.returns = 1
        self.answers = {}
        self.open = []
        run = SimpleNamespace(run_sequence=1, launch_ordinal=0, recovered=0)
        self.observer = host_signals.Observer(run, self.stopping)

    def nothing(self, *_args):
        return True

    preflight = dependencies = proxy_ready = sockets_ready = startup_registered = grant = nothing

    def start(self, name):
        self.started[name] = name[0] * 64

    def stop(self, name, seconds, deadline):
        self.writer_exit = 0, False
        return True

    def admission(self, generation):
        super().admission(generation)
        self.ready += 1
        if self.ready > self.returns:
            self.stopping.begin()

    def wait(self, seconds):
        self.now += seconds

    def command(self, *args, timeout, **_options):
        if "inspect" in args:
            name, answer = "inspect", b"\n".join([b"running 0"] * len(self.started))
            if self.ready:
                self.open.append((self.task / "ready").exists())
        elif args[0] == "node":
            name, answer = "generation", b"7"
        else:
            name, answer = self.engine(args[args.index("call") + 1], args)
        if self.ready and name in self.answers:
            answer = self.answers[name](answer)
        if isinstance(answer, subprocess.TimeoutExpired):
            self.now += timeout
        if isinstance(answer, Exception):
            raise answer
        return answer

    def command_twice(self, *args, timeout, after, again, certain, **options):
        """The second one starts after a while, whether the first has failed by then or is still running."""
        began = self.now
        try:
            return self.command(*args, timeout=timeout, **options)
        except subprocess.CalledProcessError as error:
            if error.returncode not in again:
                raise
        except subprocess.TimeoutExpired:
            pass
        self.now = began + min(after, timeout)
        return self.command(*args, timeout=timeout - (self.now - began), **options)

    def engine(self, function, args):
        role = function.partition("::")[0]
        if role in ROLES:
            ready = READY[role]
            if role == "pools" and "access" not in self.started:
                ready = {"protocol": 1, "ready": False, "reason": "access_unavailable"}
            return role, json.dumps(ready).encode()
        if function == "engine::workers::list":
            rows = [{"name": name, "status": "connected"} for name in self.expected().union(WORKERS)]
            return "workers", json.dumps({"workers": rows}).encode()
        if function == "engine::functions::info":
            asked = json.loads(args[args.index("--json") + 1])["function_ids"]
            served = {**console_port.worker_functions(WORKERS, self.backend), "watch::failure-detail": "watch"}
            del served[console_port.GATEWAY]
            rows = [{"function_id": name, "worker_name": served[name]} if name in served
                    else {"function_id": name, "error": "not_found"} for name in asked]
            return "watch" if len(asked) == 2 else "workers", json.dumps({"functions": rows}).encode()
        return "watch", json.dumps({"functions": [{"function_id": "watch::status", "worker_name": "watch"}]}).encode()


def without(*names):
    """The engine's answer while these workers are gone, in whichever form it was asked for."""
    def change(real):
        return json.dumps({kind: [row for row in rows if row.get("worker_name", row.get("name")) not in names]
                           for kind, rows in json.loads(real).items()}).encode()
    return change


def taken(function):
    """This function is there, but another worker serves it."""
    def change(real):
        rows = json.loads(real)["functions"]
        return json.dumps({"functions": [{**row, "worker_name": "somebody"} if row["function_id"] == function else row
                                         for row in rows]}).encode()
    return change


def gone(pool, names, end, look="workers"):
    """These workers are missing from the first look until `end` seconds later."""
    return {look: lambda real: without(*names)(real) if pool.now < FIRST_LOOK + end else real}


HELPERS = ("state", "cron", "secrets", "tailscale", "events", "keeper")


def times(count, answer):
    """This answer to the first `count` calls, the real one from then on."""
    left = [answer] * count
    return lambda real: left.pop() if left else real


class FailedLook(unittest.TestCase):
    def exercise(self, expected, answers, console=False):
        with tempfile.TemporaryDirectory() as folder:
            pool = Pool(Path(folder), console)
            pool.answers = answers(pool) if callable(answers) else answers
            errors = StringIO()
            with patch.object(docker_task, "command", pool.command), \
                    patch.object(docker_task, "command_twice", pool.command_twice), patch.object(pool.stopping, "wait", pool.wait), \
                    patch("time.monotonic", lambda: pool.now), \
                    redirect_stdout(StringIO()), redirect_stderr(errors):
                result = launch.supervise(pool, pool.stopping)
            self.assertEqual(result, expected, errors.getvalue())
            self.assertFalse((pool.task / "ready").exists())
            self.assertFalse(pool.observer.failed)
            self.assertNotIn("private", errors.getvalue())
            return pool, errors.getvalue()

    def rows(self, pool):
        """What the host history says since the pool first served."""
        rows = [(row["cause"], row["stage"], row["service"]) for row in pool.observer.events
                if row["state"] in ("stage", "failure") and row["stage"] != "drain"]
        return rows[rows.index(SERVES) + 1:]

    def each(self):
        for console in (False, True):
            for look in LOOKS:
                yield console, look

    def test_one_or_two_failed_commands_pause_the_same_generation(self):
        for console, look in self.each():
            for count in (1, 2):
                with self.subTest(console=console, look=look, count=count):
                    pool, _ = self.exercise(0, {look: times(count, failed())}, console)
                    self.assertEqual(pool.ready, 2)
                    # Open before the first look, closed until one whole look succeeded.
                    self.assertEqual(pool.open[:count + 1], [True] + [False] * count)
                    self.assertEqual(pool.now, FIRST_LOOK + count)
                    self.assertEqual(self.rows(pool), [("command_failed", *NAMED[look]), SERVES])

    def test_what_is_no_answer(self):
        for look in ("workers", "watch", *ROLES):
            for answer in (b"", b"Error: private", b'{"ready":', b"\xff", failed(137), OSError("private"),
                           subprocess.TimeoutExpired("private", 5)):
                with self.subTest(look=look, answer=answer):
                    self.assertEqual(self.exercise(0, {look: times(1, answer)})[0].ready, 2)
        for look in ("inspect", "generation"):
            for answer in (failed(125), failed(-9), OSError("private"), subprocess.TimeoutExpired("private", 5)):
                # One look at the lease that took too long has a second one beside it.
                count = 2 if look == "generation" and isinstance(answer, subprocess.TimeoutExpired) else 1
                with self.subTest(look=look, answer=answer):
                    self.assertEqual(self.exercise(0, {look: times(count, answer)})[0].ready, 2)

    def test_the_grace_stays_twenty_seconds(self):
        for console, look in self.each():
            def until(end, look=look):
                return lambda pool: {look: lambda real: failed() if pool.now < FIRST_LOOK + end else real}

            with self.subTest(console=console, look=look):
                pool, _ = self.exercise(0, until(19), console)
                self.assertEqual((pool.ready, pool.now), (2, FIRST_LOOK + 19))
                pool, errors = self.exercise(1, until(21), console)
                self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK + 20))
                self.assertIn("readiness grace expired", errors)
                self.assertEqual(self.rows(pool), [("command_failed", *NAMED[look]),
                                                   ("readiness_grace_expired", "serving", None)])
                self.assertIsNone(pool.failure_cause)
                self.assertEqual(errors.count(f"{NAMED[look][1] or NAMED[look][0]}, exit 1. Admission is closed."), 20)

    def test_different_commands_that_fail_in_turn_share_one_grace(self):
        def turns(pool):
            return {look: lambda real, at=at: failed() if (pool.now - FIRST_LOOK) % len(LOOKS) == at else real
                    for at, look in enumerate(LOOKS)}

        pool, _ = self.exercise(1, turns)
        self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK + 20))

    def test_a_long_wait_keeps_its_start_in_the_history(self):
        def rarely(pool):
            looks = iter(range(12 * 40))
            pool.outside = lambda: "office_route"
            away = iter([b'{"protocol":1,"ready":false,"reason":"starting"}'] * 11 * 40)
            return {"inspect": lambda real: failed() if next(looks, 0) % 12 == 11 else real,
                    "pools": lambda real: next(away, real)}

        pool, errors = self.exercise(0, rarely)
        rows = self.rows(pool)
        self.assertIn(("checking", "serving", "proxy"), rows)
        self.assertEqual(rows.count(("command_failed", "inspect", None)), 1)
        self.assertEqual(rows[-1], SERVES)
        self.assertGreater(errors.count("inspect, exit 1"), 20)

    def test_a_stop_that_ends_the_running_command_is_not_a_failed_look(self):
        # A service manager can signal the whole group.
        def stopped(pool):
            def end(_real):
                pool.stopping.begin()
                return failed(130)
            return {"generation": end}

        pool, errors = self.exercise(0, stopped)
        self.assertEqual((self.rows(pool), errors), ([], ""))

    def test_a_failed_look_every_minute_for_hours_keeps_the_generation_and_a_valid_record(self):
        def stumble(pool):
            pool.returns = 3 * 60
            minutes = iter(range(1, 10**6))
            due = [60 * next(minutes)]

            def fail(real):
                if pool.now < due[0]:
                    return real
                due[0] = 60 * next(minutes)
                return failed()
            return dict.fromkeys(LOOKS, fail)

        pool, errors = self.exercise(0, stumble)
        self.assertGreaterEqual(pool.now, 3 * 3600)
        self.assertEqual(errors.count("got no answer"), 180)
        rows = pool.observer.snapshot("active")["history"]
        self.assertEqual({row["generation"] for row in rows}, {7})
        host_schema.validate(pool.observer.snapshot("active"))

    def test_admission_is_closed_before_anything_is_said(self):
        for console, look in self.each():
            with self.subTest(console=console, look=look):
                def said(first, **_options):
                    if "no answer" in first:
                        seen.append((pool.task / "ready").exists())

                def answers(started):
                    nonlocal pool
                    pool = started
                    return {look: times(1, failed())}

                pool, seen = None, []
                with patch.object(serving, "print", said, create=True):
                    self.exercise(0, answers, console)
                self.assertEqual(seen, [False])

    def test_a_failed_reading_of_gateway_alone_closes_nothing(self):
        for answer in (failed(), OSError("private"), b"private"):
            with self.subTest(answer=answer), tempfile.TemporaryDirectory() as folder:
                pool = Pool(Path(folder), True)
                pool.start("engine")
                pool.gateway = SimpleNamespace(observe=self.fail)
                with patch.object(console_port, "gateway_rows", side_effect=lambda read: read("pools::status")), \
                        patch.object(pool, "docker", side_effect=[answer]):
                    self.assertIsNone(pool.gateway_registration())

    def test_a_failed_recheck_does_not_reopen_the_pool(self):
        # Its containers are checked once more just before it opens again, here in the third call.
        calls = iter((False, False, True))
        pool, _ = self.exercise(0, {"ledger": times(1, failed()),
                                    "inspect": lambda real: failed() if next(calls, False) else real})
        self.assertEqual(pool.open, [True] + [False] * 4)
        self.assertEqual((pool.ready, pool.now), (2, FIRST_LOOK + 2))

    def test_a_failed_recheck_is_no_proof_that_the_database_is_away(self):
        def outage(pool):
            calls = iter(range(10**6))
            return {"generation": lambda real: failed(75),
                    "inspect": lambda real: failed() if next(calls) % 2 else real}

        pool, errors = self.exercise(1, outage)
        self.assertEqual(pool.now, FIRST_LOOK + 20)
        self.assertIsNone(pool.serving_failure)
        self.assertIn("readiness grace expired", errors)

    def test_a_positive_finding_acts_at_once(self):
        def container(state):
            return lambda real: b"\n".join([state, *real.splitlines()[1:]])

        def gateway(real):
            return json.dumps({"workers": [*json.loads(real)["workers"],
                                           {"name": "gateway", "status": "connected"}]}).encode()

        served = console_port.worker_functions(WORKERS, "keeper")
        found = [(True, {"workers": taken(name)}) for name in served if name != console_port.GATEWAY]
        found += [(console, {"watch": taken("watch::status")}) for console in (False, True)]
        # Nothing else that is wrong hides behind a missing worker.
        found += [(False, {"workers": gateway}), (False, {"workers": lambda real: gateway(without("secrets")(real))}),
                  (True, {"workers": lambda real: taken("access::status")(without("secrets")(real))})]
        found += [(console, {"workers": without("secrets"), "watch": change}) for console in (False, True)
                  for change in (taken("watch::status"), lambda _real: b"{}")]
        found += [(console, {"workers": without("secrets"), look: lambda _real, answer=answer: answer})
                  for console in (False, True) for look, answer in (
                      ("generation", failed(3)), ("generation", b"8"),
                      ("pools", b'{"protocol":1,"ready":false,"reason":"stopped"}'), ("ledger", b'{"state":"disabled"}'))]
        for console in (False, True):
            found += [(console, {look: lambda _real, answer=answer: answer}) for look, answer in (
                ("workers", b"{}"), ("workers", b"[]"), ("workers", b"null"), ("watch", b"{}"), ("watch", b"[]"),
                ("pools", b'{"protocol":1,"ready":false,"reason":"stopped"}'),
                ("pools", b'{"protocol":1,"ready":true,"ready":true}'), ("pools", b"{}"),
                ("ledger", b'{"state":"disabled"}'), ("access", b'"ready"'),
                ("generation", failed(3)), ("generation", b"8"), ("generation", b""),
                ("inspect", b"running 0"),
            )]
            found += [(console, {"inspect": container(state), **more}) for more in ({}, {"workers": without("access")})
                      for state in (b"exited 0", b"running 1", b"paused 0")]
        for console, answers in found:
            for lead in (0, 3):
                with self.subTest(console=console, look=list(answers), lead=lead):
                    def after(pool, answers=answers, lead=lead):
                        # Closed already, for a reason that costs no time of its own.
                        early = {"access": lambda real: b'{"ready":false}' if pool.now < FIRST_LOOK + lead else real}
                        late = {look: lambda real, change=change, look=look: change(real)
                                if pool.now >= FIRST_LOOK + lead else early.get(look, lambda same: same)(real)
                                for look, change in answers.items()}
                        return {**early, **late}

                    pool, errors = self.exercise(1, after, console)
                    self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK + lead))
                    self.assertNotIn("grace expired", errors)

    def missing(self):
        """Every worker, and Watch also in its own check."""
        for console in (False, True):
            for name in (*HELPERS, *WORKERS):
                yield console, name, "workers"
            yield console, "watch", "watch"

    def test_a_worker_that_is_back_within_the_grace_keeps_the_generation(self):
        for console, name, look in self.missing():
            for count in (1, 3, 19):
                with self.subTest(console=console, name=name, look=look, count=count):
                    pool, errors = self.exercise(0, lambda pool: gone(pool, [name], count, look), console)
                    # Open before the first look, closed until one whole look found it back.
                    self.assertEqual(pool.open[:count + 1], [True] + [False] * count)
                    self.assertEqual((pool.ready, pool.now), (2, FIRST_LOOK + count))
                    row = ("registration_missing", *host_schema.missing_worker(name))
                    self.assertEqual(self.rows(pool), [row, SERVES])
                    self.assertEqual(host_schema.MISSING[("failure", *row)], "secret store" if name == "keeper" else name)
                    self.assertEqual(errors, f"Not registered with the engine: {name}. Admission is closed.\n" * count
                                     + "Every serving check answers again.\n")

    def test_a_worker_that_stays_away_ends_the_task_after_the_grace(self):
        for console, name, look in self.missing():
            with self.subTest(console=console, name=name, look=look):
                pool, errors = self.exercise(1, lambda pool: gone(pool, [name], 21, look), console)
                self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK + 20))
                self.assertEqual(self.rows(pool), [("registration_missing", *host_schema.missing_worker(name)),
                                                   ("readiness_grace_expired", "serving", None)])
                self.assertIn("Managed task failed during serving: readiness grace expired", errors)

    def test_workers_that_go_in_turn_share_one_grace(self):
        names = (*HELPERS, *WORKERS)
        for console in (False, True):
            with self.subTest(console=console):
                pool, _ = self.exercise(1, lambda pool: {
                    "workers": lambda real: without(names[int(pool.now) % len(names)])(real)}, console)
                self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK + 20))
                self.assertEqual(len(self.rows(pool)), len(names) + 1)

    def test_several_missing_workers_are_all_named(self):
        pool, errors = self.exercise(0, lambda pool: gone(pool, ["secrets", "cron", "ledger"], 1))
        self.assertIn("Not registered with the engine: cron, ledger, secrets.", errors)
        self.assertEqual([host_schema.MISSING[("failure", *row)] for row in self.rows(pool)[:-1]],
                         ["cron", "ledger", "secrets"])

    def test_a_worker_missing_from_the_list_and_watch_in_its_own_check_are_both_named(self):
        for console in (False, True):
            with self.subTest(console=console):
                pool, errors = self.exercise(0, lambda pool: {
                    **gone(pool, ["secrets"], 1), **gone(pool, ["watch"], 1, "watch")}, console)
                self.assertIn("Not registered with the engine: secrets, watch.", errors)
                self.assertEqual((pool.ready, pool.now), (2, FIRST_LOOK + 1))

    def test_a_missing_worker_is_neither_a_database_outage_nor_something_outside(self):
        def outage(pool):
            return {**gone(pool, ["secrets"], 60), "generation": lambda real: failed(75)}

        def route(pool):
            pool.outside = lambda: "office_route"
            return {**gone(pool, ["tailscale"], 60),
                    "pools": lambda real: b'{"protocol":1,"ready":false,"reason":"starting"}'}

        for answers in (outage, route):
            with self.subTest(answers=answers.__name__):
                pool, errors = self.exercise(1, answers)
                self.assertEqual(pool.now, FIRST_LOOK + 20)
                self.assertIsNone(pool.serving_failure)
                self.assertIn("readiness grace expired", errors)

    def test_without_database_pauses_a_missing_worker_ends_the_task_at_once(self):
        def strict(pool):
            pool.pause_enabled = False
            return gone(pool, ["secrets"], 1)

        pool, _ = self.exercise(1, strict)
        self.assertEqual((pool.ready, pool.now), (1, FIRST_LOOK))

    def test_real_commands_are_told_apart_only_while_serving(self):
        with tempfile.TemporaryDirectory() as folder:
            pool = Pool(Path(folder), False)
            pool.start("engine")
            pool.host["PATH"] = folder + os.pathsep + os.environ["PATH"]
            script = Path(folder) / "docker"
            for body, answer in (("exit 1", None), ("echo Error", None), ("echo '{'", None), ("echo '[]'", {}),
                                 ("echo '{\"a\":1,\"a\":2}'", {}), ("echo '{\"a\":1}'", {"a": 1})):
                script.write_text("#!/bin/sh\n" + body + "\n")
                script.chmod(0o700)
                with self.subTest(body=body):
                    pool.probe_deadline = None
                    self.assertEqual(pool.call("pools::status"), answer or {})
                    pool.probe_deadline = time.monotonic() + 20
                    if answer is None:
                        with self.assertRaises(docker_task.NoAnswer) as caught:
                            pool.call("pools::status")
                        self.assertEqual(caught.exception.service, "pools")
                    else:
                        self.assertEqual(pool.call("pools::status"), answer)


if __name__ == "__main__":
    unittest.main()
