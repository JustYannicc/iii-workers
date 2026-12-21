"""Portable tests for the refusal oracle. These make no Linux peer claim."""
import errno
from io import BytesIO
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
probes = runpy.run_path(str(HERE / "probes.py"))
probe = probes["probe"]


class RefusalTests(unittest.TestCase):
    def test_only_after_connect(self):
        for error in (PermissionError(), FileNotFoundError(), ConnectionResetError()):
            stream = Mock()
            stream.connect.side_effect = error
            with self.assertRaises(type(error)):
                probe(stream, "test", True)
            stream.sendall.assert_not_called()

    def test_eof_or_reset_after_connect(self):
        for response in (b"", ConnectionResetError()):
            stream = Mock()
            stream.recv.side_effect = [response]
            probe(stream, "test", True)
            stream.connect.assert_called_once_with("test")
            stream.sendall.assert_called_once_with(probes["REQUEST"])

    def test_production_timeout_is_not_a_refusal(self):
        for response in (b"", ConnectionResetError()):
            stream = Mock()
            stream.recv.side_effect = [response]
            with patch.dict(probe.__globals__, monotonic=Mock(side_effect=[0, 2])):
                with self.assertRaises(RuntimeError):
                    probe(stream, "test", True)

    def test_timeout_or_any_bytes_fail(self):
        for response in (b"H", b"\0", socket.timeout(), OSError(errno.EIO, "io")):
            stream = Mock()
            stream.recv.side_effect = [response]
            stream.sendall.side_effect = BrokenPipeError()
            with self.assertRaises((RuntimeError, OSError)):
                probe(stream, "test", True)

    def test_control_needs_status_200(self):
        for status in (b"200 OK", b"403 Forbidden", b"503 Unavailable", b"2000"):
            stream = Mock()
            stream.makefile.return_value = BytesIO(b"HTTP/1.1 " + status + b"\r\n")
            if status == b"200 OK":
                probe(stream, "test", False)
            else:
                with self.assertRaises(RuntimeError):
                    probe(stream, "test", False)

    def test_private_listener_needs_exact_permission_error(self):
        sidecar = probes["sidecar"]
        with patch.dict(sidecar.__globals__, check_entry=Mock()):
            stream = Mock()
            stream.connect.side_effect = PermissionError(errno.EACCES, "denied")
            sidecar(stream, "private")
            for error in (None, FileNotFoundError(), PermissionError(errno.EPERM, "other")):
                stream.connect.side_effect = error
                with self.assertRaises(RuntimeError):
                    sidecar(stream, "private")

    def test_raw_listener_records_eof_or_answers_a_request(self):
        request = probes["REQUEST"]
        for payload in (b"", request, b"G"):
            client, server = socket.socketpair()
            with client, server:
                client.settimeout(2)
                client.sendall(payload)
                client.shutdown(socket.SHUT_WR)
                if payload == b"G":
                    with self.assertRaises(RuntimeError):
                        probes["answer"](server)
                else:
                    self.assertEqual(probes["answer"](server), len(payload))
                    if payload:
                        self.assertTrue(client.recv(128).startswith(b"HTTP/1.1 200 "))

    def test_fixture_diagnostics_never_echo_output(self):
        label = runpy.run_path(str(HERE / "diagnostics.py"))["label"]
        marker = b"private-marker"
        self.assertEqual(label(marker), "fixture process")
        self.assertEqual(label(b"Invalid scratch engine " + marker), "scratch engine ownership check")
        self.assertEqual(label(b"initdb " + marker), "PostgreSQL initialization")

    def test_flag_required_even_in_ci(self):
        result = subprocess.run([sys.executable, "-IBS", HERE / "check.py"],
                                capture_output=True, env={"CI": "true"}, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"--allow-root-linux-proof", result.stderr)


if __name__ == "__main__":
    unittest.main()
