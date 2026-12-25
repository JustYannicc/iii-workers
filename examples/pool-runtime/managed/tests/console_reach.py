"""Check that the confined console has its two ports and ordinary TCP, and nothing else."""
import errno
import socket

import console_start

MPTCP = 262


def reach(port, address="127.0.0.1"):
    with socket.socket() as probe:
        probe.settimeout(2)
        return probe.connect_ex((address, port))


def refused(attempt):
    try:
        attempt()
    except PermissionError:
        return True
    return False


def early_data(port):
    with socket.socket() as probe:
        probe.sendto(b"x", console_start.MSG_FASTOPEN, ("127.0.0.1", port))


def listener(port):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", port))


def check(open_port, *, engine=False):
    """Pass an open port that the console must not reach."""
    assert reach(open_port) == 0
    console_start.confine()
    assert reach(open_port) == reach(443, "192.0.2.1") == errno.EACCES
    assert reach(console_start.ENGINE) == (0 if engine else errno.ECONNREFUSED)
    assert refused(lambda: early_data(open_port))
    assert refused(lambda: listener(0)) and refused(lambda: listener(console_start.WEB + 1))
    for family, kind, protocol in (
            (socket.AF_INET, socket.SOCK_STREAM, MPTCP), (socket.AF_INET, socket.SOCK_DGRAM, 0),
            (socket.AF_INET6, socket.SOCK_STREAM, 0), (socket.AF_UNIX, socket.SOCK_STREAM, 0)):
        assert refused(lambda: socket.socket(family, kind, protocol).close())
    print("confined")
