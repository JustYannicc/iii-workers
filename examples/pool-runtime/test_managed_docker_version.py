"""A pool publishes no port on a Docker that can let other machines reach 127.0.0.1."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import docker_version, installed  # noqa: E402
from managed.task_files import UID  # noqa: E402
from test_managed_console_port import COMMON, UPGRADE  # noqa: E402
from test_managed_gateway_plan import images, limits  # noqa: E402

FRONT = ["--profile", "supervised-front"]
# Every choice of options that publishes a port.
PUBLISHING = (FRONT, [*FRONT, "--console"], ["--provisioning"], [*FRONT, "--provisioning"],
              [*FRONT, "--console", "--provisioning"])
ACTIONS = (("start", []), ("upgrade", UPGRADE))
ASK = ["docker", "version", "--format", "{{.Server.Version}}"]
NEEDS = "28.0, 28.1, or 28.3.3 and newer"
UNREAD = ("the version of Docker Engine cannot be read, and a pool that publishes a port on 127.0.0.1 "
          "needs " + NEEDS)


class DockerVersion(unittest.TestCase):
    def run_installed(self, *argv, docker=b"28.0.4\n"):
        """The real plan. Only Docker, Node, the engine's files and the launcher are stand-ins."""
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1", "managedGateway": True}
        self.commands = []

        def output(command, **options):
            self.commands.append(command)
            if command[0] == "node":
                return b"v26.15.0\n"
            # As the launcher asks later. DOCKER_HOST could name another Docker.
            self.assertEqual(options["env"], {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]})
            if isinstance(docker, Exception):
                raise docker
            return docker

        with patch.object(installed, "read_json",
                          side_effect=lambda path: manifest if path.name == "release.json" else limits()), \
                patch.object(subprocess, "check_output", side_effect=output), \
                patch.object(subprocess, "run") as self.run, \
                patch.object(installed, "engine_mounts", return_value=[]), \
                patch.object(installed, "InstalledPolicy") as self.policy, \
                patch.object(installed.office_lock, "refusal", return_value=None), \
                patch.object(installed.launch, "main", return_value=0) as self.launch, \
                patch.dict(os.environ, {"POOLS_IMAGE": "unused", "DOCKER_HOST": "tcp://example.com"}), \
                patch.object(sys, "argv", ["installed.py", *argv]):
            return installed.main()

    def refused(self, *argv, docker):
        with self.assertRaises(installed.InvalidStart) as error:
            self.run_installed(*argv, docker=docker)
        # Asking for two versions is all that happened.
        self.assertEqual([command[0] for command in self.commands], ["node", "docker"])
        self.assertEqual(self.commands[1], ASK)
        for touched in (self.run, self.policy, self.launch):
            touched.assert_not_called()
        return str(error.exception)

    def test_every_published_port_is_refused_and_the_version_named(self):
        for action, extra in ACTIONS:
            for flags in PUBLISHING:
                for version in ("27.5.1", "28.2.0", "28.3.2"):
                    with self.subTest(action=action, flags=flags, version=version):
                        self.assertEqual(
                            self.refused(action, *COMMON, *extra, *flags, docker=version.encode() + b"\n"),
                            f"Docker Engine {version} can let other machines on the network reach a port "
                            f"published on 127.0.0.1, and a pool that publishes one needs {NEEDS}")

    def test_a_refused_start_leaves_the_engine_directory_as_it_was(self):
        for action, extra in ACTIONS:
            with self.subTest(action=action), tempfile.TemporaryDirectory() as engine, \
                    patch.dict(UID, engine=os.geteuid()):
                argv = [engine if value == "/engine" else value for value in COMMON]
                self.refused(action, *argv, *extra, *FRONT, "--slack", docker=b"27.5.1\n")
                self.assertEqual(os.listdir(engine), [])
                self.assertEqual(self.run_installed(action, *argv, *extra, *FRONT, "--slack"), 0)
                self.assertEqual(os.listdir(engine), ["slack"])

    def test_a_version_that_cannot_be_read_is_refused(self):
        for answer in (b"", b"\n", b"dev\n", b"28\n", b"28.3\n", b"v29.1.2\n", b"\xff29.1.2\n", b"99999.0.0\n",
                       b"29.1.23456\n", FileNotFoundError("docker"), subprocess.TimeoutExpired("docker", 10),
                       subprocess.CalledProcessError(1, "docker")):
            for action, extra in ACTIONS:
                with self.subTest(answer=answer, action=action):
                    self.assertEqual(self.refused(action, *COMMON, *extra, *FRONT, docker=answer), UNREAD)

    def test_without_a_home_folder_the_version_cannot_be_read(self):
        with patch.dict(os.environ), patch.object(subprocess, "check_output") as ask:
            del os.environ["HOME"]
            self.assertEqual(docker_version.refusal(), UNREAD)
        ask.assert_not_called()

    def test_the_limits(self):
        for version, allowed in (("9.0.0", False), ("25.0.19", False), ("27.5.1", False),
                                 ("28.0.0", True), ("28.0.4", True), ("28.1.1", True),
                                 ("28.2.0", False), ("28.2.2", False), ("28.3.0", False), ("28.3.2", False),
                                 ("28.3.3", True), ("28.5.2", True), ("29.1.2-rc.1", True), ("29.10.2", True),
                                 ("100.0.0", True)):
            with self.subTest(version=version), \
                    patch.object(subprocess, "check_output", return_value=version.encode() + b"\n"):
                self.assertIs(docker_version.refusal() is None, allowed)

    def test_a_protected_docker_starts_with_every_option(self):
        for action, extra in ACTIONS:
            for flags in PUBLISHING:
                with self.subTest(action=action, flags=flags):
                    self.assertEqual(self.run_installed(action, *COMMON, *extra, *flags), 0)
                    self.assertIn(ASK, self.commands)
                    self.launch.assert_called_once()

    def test_a_pool_without_a_published_port_keeps_its_docker(self):
        for action, extra in ACTIONS:
            with self.subTest(action=action):
                self.assertEqual(self.run_installed(action, *COMMON, *extra, docker=b"27.5.1\n"), 0)
                self.assertNotIn(ASK, self.commands)

    def test_a_port_that_any_service_gains_is_checked_too(self):
        plan = {"services": {"engine": {}, "access": {"ports": [{"host_ip": "127.0.0.1"}]}}}
        with patch.object(installed, "base", return_value=plan):
            self.assertIn("Docker Engine 27.5.1", self.refused("start", *COMMON, docker=b"27.5.1\n"))

    def test_images_can_be_pulled_for_a_way_back(self):
        self.assertEqual(self.run_installed("pull", docker=b"27.5.1\n"), 0)
        self.assertEqual(self.run.call_count, len(images()))
        self.assertEqual(self.commands, [])


if __name__ == "__main__":
    unittest.main()
