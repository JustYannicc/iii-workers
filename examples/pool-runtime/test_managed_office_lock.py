"""A pool starts only where the kernel can lock the office route, and that can be asked while an old pool serves."""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import office_lock  # noqa: E402

ENOUGH = office_lock.TCP_SINCE


class OfficeLock(unittest.TestCase):
    def asked(self, version=ENOUGH, engines="one\n", answer=("https://tailscale.com/cap/ssh",), page=443):
        """What the check says, with Docker and the pool's own node as stand-ins."""
        self.commands = []

        def run(command, **_):
            self.commands.append(command)
            if isinstance(answer, Exception) and command[1] == "exec":
                raise answer
            return subprocess.CompletedProcess(command, 0, engines if command[1] == "ps" else json.dumps([answer, page]))

        with patch.object(office_lock, "version", return_value=version), patch.object(subprocess, "run", run), \
                redirect_stdout(StringIO()) as said:
            return office_lock.main(), said.getvalue()

    def test_a_kernel_without_it_is_refused(self):
        for version in (-1, 0, 3):
            with self.subTest(version=version), patch.object(office_lock, "version", return_value=version):
                self.assertIn("Linux 6.7 or newer with Landlock", office_lock.refusal())
        with patch.object(office_lock, "version", return_value=ENOUGH):
            self.assertIsNone(office_lock.refusal())

    def test_this_kernel_answers(self):
        self.assertIsInstance(office_lock.version(), int)

    def test_a_running_pool_is_asked_what_its_network_requires(self):
        code, said = self.asked()
        self.assertEqual(code, 0)
        self.assertIn("This host can run the release", said)
        self.assertEqual([command[1] for command in self.commands], ["ps", "exec"])
        code, said = self.asked(answer=("https://tailscale.com/cap/ssh", office_lock.FLOW_LOGS))
        self.assertRegex(code, "^Not ready: .*network flow logs")
        self.assertEqual(said, "")

    def test_an_address_page_the_locked_route_cannot_reach_is_named(self):
        code, said = self.asked(page=8443)
        self.assertRegex(code, "^Not ready: check_url .* port 8443")
        self.assertEqual(said, "")
        self.assertRegex(self.asked(page=0)[0], "^Not ready: check_url .* no address that can be read")

    def test_the_question_reads_the_pools_own_files(self):
        """The script itself, with a folder in place of the container's."""
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "office").mkdir()
            (place / "office/tailscaled.sock").touch()
            (place / "tailscale").write_text("#!/bin/sh\necho '{\"Self\": {\"CapMap\": {\"one\": null}}}'\n")
            (place / "tailscale").chmod(0o755)
            script = office_lock.ASK.replace(repr(office_lock.SOCKETS), repr(folder + "/*/tailscaled.sock")) \
                .replace(repr(office_lock.SETTINGS), repr(folder + "/settings.yaml"))
            page = "https://address.example.com"
            for line, port in ((f"check_url: {page}", 443), (f"check_url: {page}/a:1", 443), (f"check_url: '{page}:8443/x'", 8443),
                               (f'check_url: "{page}:8443"', 8443), (f'check_url: "{page}"', 443), (f"check_url: {page}:8443 # ours", 8443),
                               (f"check_url: {page} # not :8443", 443), ("check_url: >-", 0), ("check_seconds: 5", 443)):
                (place / "settings.yaml").write_text(f"value:\n  egress:\n    {line}\n    routes: {{}}\n")
                with self.subTest(line=line):
                    done = subprocess.run([sys.executable, "-I", "-c", script], capture_output=True, text=True, check=True,
                                          env={"PATH": folder + os.pathsep + os.environ["PATH"]})
                    self.assertEqual(json.loads(done.stdout), [["one"], port])

    def test_a_kernel_that_cannot_ends_the_check(self):
        code, _ = self.asked(version=3)
        self.assertRegex(code, "^Not ready: this host's kernel")
        self.assertEqual(self.commands, [])

    def test_without_an_answer_it_says_what_was_not_checked(self):
        for engines, answer in (("", ()), ("one\ntwo\n", ()), ("one\n", ()), ("one\n", OSError()),
                                ("one\n", subprocess.TimeoutExpired("docker", 30))):
            with self.subTest(engines=engines, answer=answer):
                code, said = self.asked(engines=engines, answer=answer)
                self.assertEqual(code, 0)
                self.assertIn("was not checked", said)
                self.assertIn("look in the Tailscale admin console", said)

    def test_the_release_locks_every_route_to_443(self):
        compose = (HERE / "worker-compose.yaml").read_text()
        tailscale = re.search(r"\n  tailscale:\n(?:    .*\n)+", compose)[0]
        self.assertIn('      III_TAILSCALE_LOCK_ROUTES: "443"\n', tailscale)
        self.assertIn("      III_TAILSCALE_NODE_GUARD: required\n", tailscale)


if __name__ == "__main__":
    unittest.main()
