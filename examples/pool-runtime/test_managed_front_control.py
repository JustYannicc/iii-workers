"""Real AF_UNIX streams, a deterministic decision clock and a stand-in verified peer."""
from itertools import product
import socket
import unittest
from unittest.mock import Mock, patch

from managed import front_control as control
from managed.front_peer import Unverified

LAUNCH = control.Launch(12, 0, 4)


class Commands(unittest.TestCase):
    def setUp(self):
        self.now = 100
        clock = patch.object(control.time, "monotonic", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    def channel(self, *, ready=True):
        host, client = socket.socketpair()
        for stream in (host, client):
            stream.setblocking(False)
            self.addCleanup(stream.close)
        peer = Mock(stream=host)
        peer.close.side_effect = host.close
        channel = control.Control(peer, LAUNCH, control.handshake_end(self.now, 190))
        if ready:
            client.sendall(b"HELLO 1 12 0 4\n")
            self.assertEqual(channel.poll(), "ready")
        return channel, client

    def issue(self, pair, verb):
        channel, client = pair
        self.assertTrue(channel.send(verb, self.now, permitted=lambda: True))
        self.assertEqual(client.recv(128), f"{verb} {channel.sequence}\n".encode())

    def test_split_hello_and_deferral_before_open(self):
        pair = channel, client = self.channel(ready=False)
        self.assertFalse(channel.send("PAUSE", self.now))
        client.sendall(b"HELLO 1 12 ")
        self.assertEqual(channel.poll(), "starting")
        client.sendall(b"0 4\n")
        self.assertEqual(channel.poll(), "ready")
        self.assertFalse(channel.send("OPEN", self.now, permitted=lambda: False))
        self.assertFalse(channel.send("PAUSE", self.now))
        self.issue(pair, "OPEN")
        client.sendall(b"ACK OPEN 1\n")
        self.assertEqual(channel.poll(), "permitted")
        self.assertEqual(channel.received_at, self.now)
        with self.assertRaises(Unverified):
            channel.send("OPEN", self.now, permitted=lambda: True)
        self.assertEqual(channel.phase, "failed")

    def test_hello_has_one_attempt_and_one_deadline(self):
        self.assertEqual(control.handshake_end(188, 190), 190)
        for invalid in ((0, 0, 1), (1, True, 1), (1, 0, False), (1, -1, 1), (1, 0, 2**53)):
            with self.assertRaises(Unverified):
                control.Launch(*invalid)
        for bad in (b"HELLO 1 12 00 4\n", b"HELLO 1 12 0 4\r\n", b"HELLO 1 12 0 5\n",
                    b"HELLO 1 12 0 4\nX", b"HELLO 1  12 0 4\n", b"x" * 129, b"\xff"):
            channel, client = self.channel(ready=False)
            client.sendall(bad)
            with self.subTest(bad=bad), self.assertRaises(Unverified):
                channel.poll()
            self.assertEqual(channel.phase, "failed")
        channel, client = self.channel(ready=False)
        client.sendall(LAUNCH.hello())
        self.now += 10
        with self.assertRaises(Unverified):
            channel.poll()

    def test_close_accepts_only_ordered_outstanding_replies(self):
        for first, second in product((True, False), repeat=2):
            pair = channel, client = self.channel()
            self.issue(pair, "OPEN")
            self.issue(pair, "PAUSE")
            replies = (b"ACK OPEN 1\n" if first else b"") + (b"ACK PAUSE 2\n" if second else b"")
            if replies:
                client.sendall(replies)
            self.issue(pair, "CLOSE")
            self.assertEqual(channel.poll(), "closing")
            self.assertIsNone(channel.received_at)
            client.sendall(b"ACK CLOSE 3\n")
            self.assertEqual(channel.poll(), "closed")
            with self.assertRaises(Unverified):
                channel.send("RESUME", self.now, permitted=lambda: True)

    def test_crossed_acks_cannot_grant_permission_or_fake_closure(self):
        for bad in (b"ACK PAUSE 2\nACK OPEN 1\n", b"ACK OPEN 1\nACK OPEN 1\n",
                    b"ACK CLOSE 2\n", b"ACK RESUME 1\n", b"ACK CLOSE 3\nACK PAUSE 2\n",
                    b"ACK OPEN 01\n", b"ACK CLOSE 3\r\n"):
            pair = channel, client = self.channel()
            for verb in ("OPEN", "PAUSE", "CLOSE"):
                self.issue(pair, verb)
            client.sendall(bad)
            with self.subTest(bad=bad), self.assertRaises(Unverified):
                channel.poll()
            self.assertEqual(channel.phase, "failed")

    def test_cannot_acknowledge_an_unsent_veto(self):
        pair = channel, client = self.channel()
        self.issue(pair, "OPEN")
        client.sendall(b"ACK OPEN 1\nACK CLOSE 2\n")
        with self.assertRaises(Unverified):
            channel.send("CLOSE", self.now)
        self.assertEqual(channel.phase, "failed")

    def test_partial_ack_cannot_become_a_later_veto_ack(self):
        for polled, veto in product((True, False), ("PAUSE", "CLOSE")):
            pair = channel, client = self.channel()
            self.issue(pair, "OPEN")
            client.sendall(b"ACK ")
            if polled:
                self.assertEqual(channel.poll(), "opening")
            self.issue(pair, veto)
            client.sendall(f"{veto} 2\n".encode())
            with self.subTest(polled=polled, veto=veto), self.assertRaises(Unverified):
                channel.poll()
            self.assertEqual(channel.phase, "failed")

    def test_pause_invalidates_open_and_resume_until_fresh_permission(self):
        pair = channel, client = self.channel()
        self.issue(pair, "OPEN")
        client.sendall(b"ACK OP")
        self.assertEqual(channel.poll(), "opening")
        self.issue(pair, "PAUSE")
        client.sendall(b"EN 1\nACK PAUSE 2\n")
        self.assertEqual(channel.poll(), "paused")
        self.assertFalse(channel.send("RESUME", self.now, permitted=lambda: False))
        self.issue(pair, "RESUME")
        self.assertEqual(channel.deadline, self.now + 3)
        self.issue(pair, "PAUSE")
        client.sendall(b"ACK PAUSE 4\n")
        self.assertEqual(channel.poll(), "paused")
        client.sendall(b"ACK RESUME 3\n")
        with self.assertRaises(Unverified):
            channel.poll()

    def test_resume_needs_the_complete_ack_within_three_seconds(self):
        for received in (True, False):
            pair = channel, client = self.channel()
            self.issue(pair, "OPEN")
            self.issue(pair, "PAUSE")
            client.sendall(b"ACK PAUSE 2\n")
            self.assertEqual(channel.poll(), "paused")
            self.issue(pair, "RESUME")
            self.now += 2.75
            client.sendall(b"ACK RESUME 3")
            self.assertEqual(channel.poll(), "resuming")
            if received:
                client.sendall(b"\n")
                self.assertEqual(channel.poll(), "permitted")
                self.assertEqual(channel.received_at, self.now)
            else:
                self.now += 0.25
                with self.assertRaises(Unverified):
                    channel.poll()
                self.assertEqual(channel.phase, "failed")
                self.assertEqual(client.recv(1), b"")

    def test_late_or_missing_veto_and_lost_permission_all_retire(self):
        for verbs in (("OPEN",), ("OPEN", "PAUSE"), ("OPEN", "PAUSE", "CLOSE")):
            pair = channel, client = self.channel()
            for verb in verbs:
                self.issue(pair, verb)
            if len(verbs) > 1:
                client.sendall(b"ACK OPEN 1\n")
            client.sendall(f"ACK {verbs[-1]} {len(verbs)}".encode())
            self.now += 0.75
            channel.poll()
            client.sendall(b"\n")
            self.now += 0.25
            with self.assertRaises(Unverified):
                channel.poll()
            self.assertEqual(channel.phase, "failed")
        pair = channel, client = self.channel()
        self.issue(pair, "OPEN")
        client.close()
        with self.assertRaises(Unverified):
            channel.poll()
        self.assertEqual(channel.phase, "failed")

    def test_blocked_or_delayed_write_never_retries(self):
        channel, client = self.channel()
        with self.assertRaises(Unverified):
            channel.send("OPEN", self.now - 1, permitted=lambda: True)
        self.assertEqual(client.recv(1), b"")
        channel, client = self.channel()
        while True:
            try:
                channel.stream.send(b"x" * 4096)
            except BlockingIOError:
                break
        with self.assertRaises(BlockingIOError):
            channel.send("OPEN", self.now, permitted=lambda: True)
        self.assertEqual(channel.phase, "failed")
        self.assertEqual(channel.stream.fileno(), -1)
