"""A packaged command that fails in the rehearsal says which it was and why, and nothing private."""
from contextlib import redirect_stdout
from io import StringIO
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from managed.tests.release_linux import check
import packaged

sampling = check.sampling
REPO = Path(__file__).resolve().parents[2]
PRIVATE = "This line names an account and must stay out of the log"
TIMED_OUT = "Sampling status timed out while reading Watch history."
WINDOWS = "subscription_windows_missing count=1"


class Packaged(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.release = Path(folder.name)
        (self.release / "managed").mkdir()
        # `node` stands in for the runtime, so the made-up release needs no JavaScript.
        self.node = self.release / "bin/node"
        self.node.parent.mkdir()
        path = patch.dict(os.environ, PATH=f"{self.node.parent}{os.pathsep}{os.environ['PATH']}")
        path.start()
        self.addCleanup(path.stop)
        self.log = ""

    def says(self, script, code, stderr="", stdout=""):
        script.write_text(f"#!{sys.executable}\nimport sys\nsys.stderr.write({stderr!r})\n"
                          f"sys.stdout.write({stdout!r})\nsys.exit({code})\n", encoding="utf-8")
        script.chmod(0o700)

    def logged(self, action, *args, **options):
        output = StringIO()
        try:
            with redirect_stdout(output):
                return action(*args, **options)
        finally:
            self.log = output.getvalue()
            self.assertNotIn(PRIVATE, self.log)
            self.assertNotIn(str(self.release), self.log)

    def fails(self, action, *args, code=1):
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            self.logged(action, *args)
        self.assertEqual(caught.exception.returncode, code)

    def test_a_failed_status_gives_its_code_and_its_own_sentence(self):
        self.says(self.node, 1, TIMED_OUT + "\n")
        self.fails(sampling.status, self.release, self.release / "task")
        self.assertEqual(self.log, "Packaged command commands/sampling-status.mjs ended with exit code 1\n"
                                   f"It says: {TIMED_OUT}\n")

    def test_any_other_line_is_only_counted(self):
        for stderr, told in ((PRIVATE, f"an unknown line, {len(PRIVATE)} characters"),
                             (f"{TIMED_OUT} {PRIVATE}", f"an unknown line, {len(TIMED_OUT + PRIVATE) + 1} characters"),
                             (f"{PRIVATE}\n\n{PRIVATE}\n", f"2 unknown lines, {2 * len(PRIVATE)} characters")):
            with self.subTest(told=told):
                self.says(self.node, 7, stderr)
                self.fails(sampling.status, self.release, self.release / "task", code=7)
                self.assertEqual(self.log.splitlines()[1:], ["It says: " + told])
        self.says(self.node, 9)
        self.fails(sampling.status, self.release, self.release / "task", code=9)
        self.assertEqual(self.log.splitlines()[1:], ["It says nothing"])

    def test_a_command_that_works_says_nothing(self):
        self.says(self.node, 0, stdout="Sampling off: snapshot-only mode.\n")
        self.assertEqual(self.logged(sampling.status, self.release, self.release / "task"),
                         "Sampling off: snapshot-only mode.")
        self.assertEqual(self.log, "")

    def test_a_command_that_hangs_is_named(self):
        self.node.write_text("#!/bin/sh\nexec sleep 30\n", encoding="utf-8")
        self.node.chmod(0o700)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.logged(packaged.run, ["node", "commands/outbox.mjs"], cwd=self.release, timeout=0.2)
        self.assertEqual(self.log, "Packaged command commands/outbox.mjs did not end within 0.2 seconds\n")

    def test_the_draft_check_tells_only_an_unexpected_refusal(self):
        installed = self.release / "managed/installed.py"
        command = sampling.draft_command("managed-" + "a" * 24, 1, 2)
        self.says(installed, 1, WINDOWS + "\n")
        self.fails(sampling.check_draft, self.release, command)
        self.assertEqual(self.log, "Packaged command managed/installed.py draft-inventory ended with exit code 1\n"
                                   f"It says: {WINDOWS}\n")
        refusal = (WINDOWS + "\n").encode()
        self.logged(packaged.run, command, cwd=self.release, refusal=refusal)
        self.assertEqual(self.log, "")
        for code, stderr, told in ((0, "", "It says nothing"),
                                   (1, "Cannot draft inventory.", "It says: an unknown line, 23 characters")):
            with self.subTest(code=code):
                self.says(installed, code, stderr)
                self.logged(packaged.run, command, cwd=self.release, refusal=refusal)
                self.assertEqual(self.log.splitlines()[1:], [told])

    def test_the_checker_gives_its_reason_from_its_json(self):
        checker = self.release / "managed/signals.py"
        command = [sys.executable, "-IBS", "managed/signals.py", "--writer-health", self.release / "health"]
        for answer, told in (('{"status":"alarm","reason":"missing_snapshot"}', "missing_snapshot"),
                             ('{"status":"stale_snapshot","runSequence":3}', "stale_snapshot"),
                             ('{"status":"alarm","reason":["private"]}', "an unknown line, 39 characters")):
            with self.subTest(told=told):
                self.says(checker, 1, stdout=answer + "\n")
                self.fails(lambda: check.run(*command, cwd=self.release))
                self.assertEqual(self.log.splitlines(), [
                    "Packaged command managed/signals.py --writer-health ended with exit code 1", "It says: " + told])

    def test_other_programs_stay_as_quiet_as_before(self):
        self.fails(check.run, "sh", "-c", f"echo '{PRIVATE}' >&2; exit 3", code=3)
        self.assertEqual(self.log, "")

    def test_every_sentence_is_still_the_commands_own(self):
        for source, sentences in packaged.SENTENCES.items():
            text = (REPO / source).read_text(encoding="utf-8")
            # Python joins neighbouring strings.
            text = re.sub(r'"\s*\n\s*"', "", text)
            for sentence in sentences:
                with self.subTest(sentence=sentence):
                    # What a command fills in itself.
                    for prefix, filled in (
                            ("Sampling status timed out while ", "Sampling status timed out while ${step}."),
                            ("init failed.", "${command} failed.")):
                        if sentence.startswith(prefix):
                            self.assertIn(filled, text)
                            sentence = sentence.removeprefix(prefix).strip().removesuffix(".")
                    sentence = sentence.removeprefix("Managed preflight refused: ")
                    sentence = sentence.replace("managed-pool-console-console-1", '" + CONTAINER + "')
                    self.assertIn(sentence, text)
        signals = (REPO / "examples/pool-runtime/managed/signals.py").read_text(encoding="utf-8")
        for word in packaged.CHECKER:
            self.assertIn(f'"{word}"', signals)


if __name__ == "__main__":
    unittest.main()
