"""A pool starts only where the kernel can lock the office route, and that can be asked while an old pool serves."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import office_lock  # noqa: E402

ENOUGH = office_lock.TCP_SINCE


class OfficeLock(unittest.TestCase):
    def asked(self, version=ENOUGH, engines="one\n", answer=("https://tailscale.com/cap/ssh",)):
        """What the check says, with Docker and the pool's own node as stand-ins."""
        self.commands = []

        def run(command, **_):
            self.commands.append(command)
            if isinstance(answer, Exception) and command[1] == "exec":
                raise answer
            return subprocess.CompletedProcess(command, 0, engines if command[1] == "ps" else json.dumps(answer))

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
