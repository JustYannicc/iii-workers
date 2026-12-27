"""Drive each rehearsal's install calls without a daemon, credentials or network."""
from contextlib import ExitStack, nullcontext
from itertools import count
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from managed.tests.release_linux import check
import first_start
import gateway
import installation
import inside
import inside_console
import inside_provisioning
import outside
import seeded_weeks
import slack_delivery
import watch_stop


def images(revision):
    return {name: f"{check.build.PREFIX}/{name}@sha256:{str(revision) * 64}"
            for name in (*check.observe.IDENTITIES, "gateway")}


def install_command(command, *args, **kwargs):
    # Keep the real installer, declaration checks and result type in the test.
    if command == "sha256sum":
        return args[0].read_text()
    if command == "tar":
        revision = int(args[1].read_text())
        manifest = {"stage": revision, "runtime": revision, "images": images(revision),
                    "automaticWriterRestart": True, "managedSocketStatusProducer": 1}
        if revision == 2:
            manifest.update(engineTracePolicy="off-v1", managedGateway=True)
        (args[-1] / "release.json").write_text(json.dumps(manifest))
        return ""
    if command == "node":
        return "v26.15.0"
    if command == "docker":
        return json.dumps([{"RepoDigests": [args[-1]], "Os": "linux", "Architecture": "arm64"}])
    if args[-1] == "pull":
        return ""
    raise AssertionError(command)


class GraceChecked(Exception):
    """The grace mode reached its trace check, before any fault injection."""


class ReleaseModes(unittest.TestCase):
    def test_installed_releases_reach_each_mode(self):
        modes = {"--host": [1, 2, 1], "--host-restarts": [1, 2, 1],
                 "--host-gateway": [1, 2, 1], "--host-supervised-front": [1, 2, 1],
                 "--host-supervised-front-weeks": [1, 2], "--host-supervised-front-console": [1, 2],
                 "--host-supervised-front-provisioning": [1, 2, 1],
                 "--host-slack": [1, 2], "--grace": [2], "--host-first-start": [2]}
        for code in (81, 82):
            modes[f"--host-watch-before-{code}"] = [1]
            modes[f"--host-watch-after-{code}"] = [2]
        for crash in ("engine", "proxy", "supervisor"):
            modes["--host-outside-" + crash] = [2]
        self.assertEqual(set(modes), {*check.HOST_MODES.values(), "--grace"})
        for mode, revisions in modes.items():
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder, ExitStack() as stack:
                self.exercise_mode(Path(folder), stack, mode, revisions)

    def exercise_mode(self, work, stack, mode, revisions):
        def stub(module, name, **options):
            return stack.enter_context(patch.object(module, name, autospec=True, **options))

        host, tasks = work / "host", work / "tasks"
        tasks.mkdir()
        (host / "inputs").mkdir(parents=True)
        (host / "inputs/watch.json").write_text('{"policy":{"zone":"UTC"}}')
        (work / "front-image").write_text("front")
        approvals = [{"commit": str(n), "stage": n, "runtime": n, "sha256": str(n)} for n in (1, 2)]
        (work / "approved.json").write_text(json.dumps(approvals))
        for n in (1, 2):
            (work / f"release-{n}.tar.gz").write_text(str(n))

        stub(subprocess, "Popen", side_effect=AssertionError("unexpected subprocess"))
        stub(installation, "run", side_effect=install_command)
        installs = stub(check, "install", side_effect=installation.install)
        stub(check, "run", return_value="Both logins reach public.events_admin_outbox.")
        for name in ("node_trust", "check_private_ca", "writer_identity_refusal", "isolate_grace"):
            stub(check, name)
        stub(check.database, "provision", return_value=nullcontext(("dsn", Mock())))
        stub(check.database, "compete")
        stub(check.routes, "issuer", return_value=nullcontext(Mock()))
        stub(check.fixtures, "prepare")
        stub(check.fixtures, "reject_newline")
        stub(check.binds, "check_missing_source")
        stub(check.front_check, "boot")
        stub(check.front_check, "exercise")
        stub(check.volume_refusal, "exercise")
        for name in ("verify", "writer_snapshot", "verify_writer", "verify_gap", "processes"):
            stub(check.observe, name)
        stub(check.observe, "containers", return_value=[])
        stub(check.observe, "observe", return_value=nullcontext(Mock()))
        for name in ("bootstrap", "verify_history", "observations"):
            stub(check.sampling, name)
        for name in ("counts", "reports_lost", "confirm", "verify_override"):
            stub(check.renewals, name)
        begins = stub(check.renewals, "begin_pair", return_value=(1, 2))
        reader = stub(check.host_observer, "HostObserver").return_value
        reader.terminal.return_value = {"launchOrdinal": 0, "launches": 0, "recovered": 2, "history": []}
        stub(check.replacements, "retained", return_value=nullcontext())
        stub(check.replacements, "verify_stop")
        tokens = count(1)

        def replace_twice(child, reader, cluster, task, project, container, token, root, baseline):
            self.assertEqual((root, baseline), (host, (1, 2, [])))
            self.assertEqual(next(tokens), token + 1)
            return task, "new", next(tokens)

        restart = stub(check.replacements, "exercise", side_effect=replace_twice)
        stub(check.trace_checks, "archive", return_value=(1, 2, []))
        trace = stub(check.trace_checks, "verify")
        stub(check.grace, "writer_process", return_value=nullcontext(Mock()))
        stub(check.grace, "pause")
        watch = stub(watch_stop, "scenario")
        reported = stub(outside, "scenario")
        stub(outside, "installed", return_value=nullcontext(Mock()))
        slack = stub(slack_delivery, "scenario")
        stub(slack_delivery, "engine_shape", return_value={"processes": []})
        runtime = stack.enter_context(patch.object(gateway, "runtime"))
        runtime.manager.return_value = nullcontext(("engine", Mock(), stack))
        stack.enter_context(patch.object(gateway, "gateway_cases"))
        stub(gateway, "sample")

        def scenarios(root, paths, candidate, previous, cluster, supervise, wait_ready, rollback, check_routes):
            self.assertEqual((root, paths, previous), (host, tasks, approvals[0]))
            self.assertEqual((candidate.directory, candidate.images), (host / "unpacked-2", images(2)))
            self.assertEqual(rollback().directory, host / "unpacked-3")

        supervised = stub(inside, "scenarios", side_effect=scenarios)
        seeded = stub(seeded_weeks, "exercise")
        console = stub(inside_console, "exercise")
        first = stub(first_start, "scenario")

        def provisioned(root, paths, candidate, previous, cluster, supervise, wait_ready, rollback, check_routes):
            self.assertEqual((root, paths, previous), (host, tasks, approvals[0]))
            self.assertEqual((candidate.directory, candidate.images), (host / "unpacked-2", images(2)))
            self.assertEqual(rollback().directory, host / "unpacked-3")

        provisioning = stub(inside_provisioning, "exercise", side_effect=provisioned)

        def ready(child, task, log):
            token = next(tokens)
            task.mkdir()
            path = task / "ready"
            path.write_text(str(token))
            child.terminate.side_effect = path.unlink
            return "project", token

        child = Mock()
        child.poll.return_value = None
        child.wait.return_value = 0
        launches = stub(check, "supervise", return_value=nullcontext((child, "log")))
        stub(check, "wait_ready", side_effect=ready)
        if mode == "--grace":
            trace.side_effect = GraceChecked
        with self.assertRaises(GraceChecked) if mode == "--grace" else nullcontext():
            check.exercise_host(mode, work, host, tasks)
        self.assertEqual([call.args[2:] for call in installs.call_args_list],
                         [(approvals[n - 1], n, step) for step, n in enumerate(revisions, 1)])
        self.assertEqual(restart.call_count, int(mode == "--host-restarts"))
        # Only the rollback with restarts begins with an account on hold.
        self.assertEqual([call.args[3].args[1] for call in begins.call_args_list if call.args[3].args[1] != "complete"],
                         ["held"] * (mode == "--host-restarts"))
        if mode.startswith("--host-watch-"):
            watch.assert_called_once()
            revision, = revisions
            self.assertEqual(watch.call_args.args[1:4], (host / "unpacked-1", images(revision), revision))
            self.assertEqual(watch.call_args.args[-1], int(mode[-2:]))
        elif mode.startswith("--host-outside-"):
            reported.assert_called_once()
            self.assertEqual(reported.call_args.args[1], host / "unpacked-1")
            self.assertEqual(reported.call_args.args[-1], mode.removeprefix("--host-outside-"))
        elif mode == "--host-supervised-front-weeks":
            seeded.assert_called_once()
            supervised.assert_not_called()
            self.assertEqual(launches.call_args.args[1], host / "unpacked-1")
            self.assertEqual(seeded.call_args.args[2].directory, host / "unpacked-2")
            self.assertEqual(seeded.call_args.args[3], approvals[0])
            self.assertEqual(seeded.call_args.args[-1] % seeded_weeks.DAY, 0)
        elif mode == "--host-supervised-front-console":
            console.assert_called_once()
            supervised.assert_not_called()
            self.assertEqual(console.call_args.args[2].directory, host / "unpacked-2")
            self.assertEqual(console.call_args.args[3], approvals[0])
        elif mode == "--host-slack":
            slack.assert_called_once()
            self.assertEqual(launches.call_args.args[1], host / "unpacked-1")
            self.assertEqual(slack.call_args.args[2].directory, host / "unpacked-2")
            self.assertEqual(slack.call_args.args[3], approvals[0])
            self.assertEqual(slack.call_args.args[-1], {"processes": []})
        elif mode == "--host-supervised-front-provisioning":
            provisioning.assert_called_once()
            supervised.assert_not_called()
        elif mode == "--host-supervised-front":
            seeded.assert_not_called()
            supervised.assert_called_once()
            self.assertEqual(launches.call_args.args[1], host / "unpacked-1")
        elif mode == "--host-first-start":
            launches.assert_not_called()
            self.assertEqual(first.call_args.args[:4], (host, tasks, host / "unpacked-1", images(2)))
        elif mode == "--host-gateway":
            self.assertEqual([call.args[1] for call in launches.call_args_list],
                             [host / f"unpacked-{step}" for step in (1, 2, 3)])
            self.assertEqual(launches.call_args_list[1].kwargs["previous"], approvals[0])
        else:
            self.assertEqual([call.kwargs["declared"] for call in trace.call_args_list],
                             [True] if mode == "--grace" else [False, False, True, False])
