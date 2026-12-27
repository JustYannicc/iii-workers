"""Slack as an opt-in child of the engine, from the pinned worker to the operator's token file."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import engine_release, engine_start, installed, restart_files, slack_alarms  # noqa: E402
from managed.failure_modes import check_bindings  # noqa: E402
from managed.task_files import UID, Refusal  # noqa: E402
from test_managed_console_port import COMMON, UPGRADE  # noqa: E402
from test_managed_gateway_plan import images, limits  # noqa: E402

MARKER = "made-up value, never printed"


class Project(unittest.TestCase):
    def setUp(self):
        self.compose = engine_release._compose("keeper", None)
        self.slack = slack_alarms.project(self.compose)
        self.child = self.slack.removeprefix(self.compose)

    def test_slack_is_added_to_an_unchanged_project(self):
        self.assertNotIn("slack", self.compose.lower())
        self.assertTrue(self.slack.startswith(self.compose))
        self.assertEqual([line for line in self.child.splitlines() if not line.startswith("    ")], ["  slack:"])
        check_bindings(self.slack, "keeper")

    def test_its_failure_stops_nothing_and_nobody_waits_for_it(self):
        self.assertIn("    required: false\n", self.child)
        self.assertNotIn("start_after", self.slack)

    def test_the_token_reaches_only_its_own_process(self):
        self.assertEqual(self.slack.count("SLACK_BOT_TOKEN"), 1)
        self.assertIn('      run: SLACK_BOT_TOKEN="$(cat /private/slack/token)" exec ./slack\n', self.child)
        self.assertNotIn("    environment:\n", self.child)

    def test_the_project_pins_the_address_and_blanks_every_way_in(self):
        for name in ("bot_token", "user_token", "app_token", "signing_secret", "public_base_url", "default_workspace"):
            self.assertIn(f'      {name}: ""\n', self.child)
        self.assertIn('      api_base_url: "${POOL_SLACK_API:https://slack.com/api}"\n', self.child)
        self.assertNotIn("POOL_SLACK_API", slack_alarms.ENGINE_ENV)

    def test_the_settings_entry_is_the_one_the_start_drops(self):
        self.assertIn(f"    config_name: {slack_alarms.SETTINGS}\n", self.child)
        self.assertEqual(engine_start.SLACK_SETTINGS.name, slack_alarms.SETTINGS + ".yaml")

    def test_an_attempt_ends_before_watch_sends_again(self):
        self.assertIn("      timeout_ms: 4000\n", self.child)
        self.assertIn('timeout: "5 seconds"', (HERE.parents[1] / "workers/watch/src/delivery.ts").read_text())


class Start(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.stored = Path(folder.name) / "default-slack.yaml"

    def launched(self, environment):
        with tempfile.TemporaryDirectory() as folder, patch.object(engine_start, "prepare_home"), \
                patch.object(engine_start, "SLACK_SETTINGS", self.stored), \
                patch.object(engine_start, "Path", lambda _: Path(folder).resolve() / "state"), \
                patch.object(engine_start.os, "geteuid", return_value=10001), \
                patch.object(engine_start.os, "umask"), patch.object(engine_start.os, "execve") as execute, \
                patch.dict(os.environ, environment, clear=True), patch.object(sys, "argv", ["engine_start.py"]):
            engine_start.main()
        return execute.call_args.args[1][-1]

    def test_only_the_option_selects_the_project_with_slack(self):
        self.assertEqual(self.launched({}), "/opt/pool/project/worker-compose.yaml")
        self.assertEqual(self.launched(slack_alarms.ENGINE_ENV), "/opt/pool/project/worker-compose.slack.yaml")
        with self.assertRaises(SystemExit):
            self.launched({"POOL_SLACK": "yes"})

    def test_slack_starts_without_stored_settings_and_nothing_else_touches_them(self):
        self.stored.write_text("stored")
        self.launched({})
        self.assertTrue(self.stored.exists())
        self.launched(slack_alarms.ENGINE_ENV)
        self.assertFalse(self.stored.exists())
        # Settings that cannot be removed are Slack's problem, not the pool's.
        self.stored.mkdir()
        self.assertEqual(self.launched(slack_alarms.ENGINE_ENV), "/opt/pool/project/worker-compose.slack.yaml")

    def test_the_image_build_checks_both_frozen_projects(self):
        with patch.object(engine_start, "prepare_home"), patch.object(sys, "argv", ["engine_start.py", "build"]), \
                patch.object(engine_start.os, "geteuid", return_value=10001), \
                patch.object(engine_start.subprocess, "run") as run:
            engine_start.main()
        self.assertEqual([call.args[0][-2:] for call in run.call_args_list],
                         [["--file", "worker-compose.yaml"], ["--file", slack_alarms.PROJECT + ".yaml"]])
        self.assertTrue(all("--frozen" in call.args[0] and call.kwargs["check"] for call in run.call_args_list))


class Option(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.folder = self.root / "slack"
        uid = patch.dict(UID, engine=os.geteuid())
        uid.start()
        self.addCleanup(uid.stop)

    def base(self, **options):
        with patch.object(installed, "engine_mounts", return_value=[]):
            return installed.base(images(), "backend", self.root, "https://example.com", limits(), **options)

    def token(self, value=MARKER, mode=0o400):
        path = self.folder / "token"
        path.unlink(missing_ok=True)
        path.write_text(value)
        path.chmod(mode)

    def test_without_the_option_nothing_is_mounted_set_or_created(self):
        self.assertNotIn("slack", json.dumps(self.base()).lower())
        self.assertNotIn("slack", json.dumps(self.base(supervised_front=True, console=True)).lower())
        self.assertFalse(self.folder.exists())

    def test_the_option_adds_one_read_only_folder_to_the_engine_alone(self):
        plain, services = self.base()["services"], self.base(slack=True)["services"]
        mount, = services["engine"].pop("volumes")
        self.assertEqual((mount["source"], mount["target"], mount["read_only"]),
                         (str(self.folder), "/private/slack", True))
        self.assertEqual(services["engine"].pop("environment"), {"POOL_SLACK": "1"})
        plain["engine"].pop("volumes")
        self.assertEqual(services, plain)

    def test_the_folder_is_made_once_and_only_after_planning(self):
        self.base(slack=True)
        self.assertFalse(self.folder.exists())
        for _ in range(2):
            slack_alarms.prepare(self.root)
            self.assertEqual(self.folder.stat().st_mode & 0o777, 0o700)

    def test_slack_and_the_console_port_can_be_on_together(self):
        engine = self.base(supervised_front=True, console=True, slack=True)["services"]["engine"]
        self.assertEqual(engine["environment"], {"POOL_SLACK": "1", "POOL_CONSOLE_HOST": "0.0.0.0"})

    def test_a_linked_or_open_folder_is_refused(self):
        self.folder.mkdir()
        self.folder.chmod(0o755)
        with self.assertRaises(Refusal):
            slack_alarms.prepare(self.root)
        self.folder.rmdir()
        (self.root / "elsewhere").mkdir(mode=0o700)
        self.folder.symlink_to(self.root / "elsewhere")
        with self.assertRaises(Refusal):
            slack_alarms.prepare(self.root)
        with self.assertRaisesRegex(installed.InvalidStart, "^engine_layout_invalid$"):
            self.run_installed("start", *COMMON, "--slack")

    def test_a_token_the_engine_cannot_use_is_noticed(self):
        self.assertFalse(slack_alarms.token_readable(self.root))
        slack_alarms.prepare(self.root)
        self.assertFalse(slack_alarms.token_readable(self.root))
        self.token()
        self.assertTrue(slack_alarms.token_readable(self.root))
        for value, mode in (("", 0o400), (MARKER, 0o644), ("x" * 513, 0o400)):
            self.token(value, mode)
            self.assertFalse(slack_alarms.token_readable(self.root))
        self.token()
        with patch.dict(UID, engine=os.geteuid() + 1):
            self.assertFalse(slack_alarms.token_readable(self.root))

    def test_a_replaced_or_removed_token_never_blocks_an_automatic_replacement(self):
        plan = {"name": "managed-a", "services": self.base(slack=True)["services"]}

        def digest():
            return restart_files.plan_digest(plan, "managed-a", self.root / "task")

        slack_alarms.prepare(self.root)
        before = digest()
        self.token()
        self.assertEqual(digest(), before)
        self.token("another made-up value")
        self.assertEqual(digest(), before)
        (self.folder / "token").unlink()
        self.assertEqual(digest(), before)

    def run_installed(self, *argv):
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1", "managedGateway": True}
        arguments = [str(self.root) if value == "/engine" else value for value in argv]
        output = StringIO()
        with patch.object(installed, "read_json",
                          side_effect=lambda path: manifest if path.name == "release.json" else limits()), \
                patch.object(installed.subprocess, "check_output", return_value=b"v26.15.0"), \
                patch.object(installed, "engine_mounts", return_value=[]), \
                patch.object(installed.office_lock, "refusal", return_value=None), \
                patch.object(installed.launch, "main", return_value=0) as launch, \
                patch.dict(os.environ, {"POOLS_IMAGE": "unused"}), \
                patch.object(sys, "argv", ["installed.py", *arguments]), \
                redirect_stderr(output), redirect_stdout(output):
            self.assertEqual(installed.main(), 0)
        launch.assert_called_once()
        return output.getvalue()

    def test_a_missing_token_is_said_once_and_the_pool_starts(self):
        for action, extra in (("start", []), ("upgrade", UPGRADE)):
            with self.subTest(action=action):
                self.assertEqual(self.run_installed(action, *COMMON, *extra), "")
                self.assertEqual(self.run_installed(action, *COMMON, *extra, "--slack"),
                                 "Slack has no usable token. The pool starts without it and "
                                 "Watch reports deliveryFailed.\n")
        self.token()
        self.assertEqual(self.run_installed("start", *COMMON, "--slack"), "")


@unittest.skipUnless(os.name == "posix", "needs a POSIX shell")
class Shell(unittest.TestCase):
    def test_the_start_line_keeps_the_token_out_of_the_arguments(self):
        line = next(row for row in slack_alarms.project("").splitlines() if row.startswith("      run: "))
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "token").write_text(MARKER + "\n")
            worker = Path(folder) / "slack"
            worker.write_text('#!/bin/sh\necho "$# [$SLACK_BOT_TOKEN]"\n')
            worker.chmod(0o500)
            script = line.removeprefix("      run: ").replace(slack_alarms.TARGET, folder)
            result = subprocess.run(["sh", "-c", script], cwd=folder, capture_output=True, check=True, text=True)
        self.assertEqual(result.stdout, f"0 [{MARKER}]\n")


if __name__ == "__main__":
    unittest.main()
