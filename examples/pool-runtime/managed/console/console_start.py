"""Seed the console's layout, give up the network but its two ports, then become the console."""
import ctypes
import json
import os
from pathlib import Path
import platform
import shutil
import struct
import sys

FILES = Path("/opt/console")
DATA = Path("/run/console")
WEB = 3113
ENGINE = 18375

PR_SET_SECCOMP, PR_SET_NO_NEW_PRIVS = 22, 38

# landlock(7). The system call numbers are the same on every architecture.
CREATE_RULESET, ADD_RULE, RESTRICT_SELF = 444, 445, 446
QUERY_VERSION = 1
NET_PORT = 2
BIND_TCP, CONNECT_TCP = 1, 2

# seccomp(2). The console needs ordinary TCP over IPv4, and gets nothing else.
FILTER = 2
KILL, REFUSE, ALLOW = 0x80000000, 0x00050000 | 1, 0x7FFF0000
LOAD, EQUAL, AT_LEAST, ANY_BIT, MASK, RETURN = 0x20, 0x15, 0x35, 0x45, 0x54, 0x06
AF_UNIX, AF_INET, SOCK_STREAM, IPPROTO_TCP = 1, 2, 1, 6
MSG_FASTOPEN = 0x20000000
MACHINES = {
    "aarch64": (0xC00000B7, {"socket": 198, "socketpair": 199, "sendto": 206, "sendmsg": 211, "sendmmsg": 269}),
    "x86_64": (0xC000003E, {"socket": 41, "socketpair": 53, "sendto": 44, "sendmsg": 46, "sendmmsg": 307}),
}
IO_URING_SETUP = 425
FOREIGN_CALLS = 0x40000000


class Unsupported(Exception):
    """This host cannot confine the console. The text is for the operator."""


def libc():
    return ctypes.CDLL(None, use_errno=True)


def syscall(number, *args):
    result = libc().syscall(ctypes.c_long(number), *args)
    if result < 0:
        raise Unsupported("Landlock refused a rule: " + os.strerror(ctypes.get_errno()) + ".")
    return result


def landlock_version():
    try:
        return syscall(CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint(QUERY_VERSION))
    except Unsupported:
        return 0


def program(machine):
    """What the console may still ask of the kernel's network, as (code, if true, if false, value)."""
    arch, calls = MACHINES[machine]

    def argument(index):
        return LOAD, 0, 0, 16 + 8 * index

    rules = [(LOAD, 0, 0, 4), (EQUAL, 1, 0, arch), (RETURN, 0, 0, KILL),
             (LOAD, 0, 0, 0), (AT_LEAST, 0, 1, FOREIGN_CALLS), (RETURN, 0, 0, REFUSE),
             (EQUAL, 0, 1, IO_URING_SETUP), (RETURN, 0, 0, REFUSE)]

    def on(name, *body):
        # Every body ends in a decision, so nothing falls through to the next call's rules.
        rules.append((EQUAL, 0, len(body), calls[name]))
        rules.extend(body)

    # Family, type and protocol: TCP over IPv4.
    on("socket",
       argument(0), (EQUAL, 0, 7, AF_INET),
       argument(1), (MASK, 0, 0, 0xF), (EQUAL, 0, 4, SOCK_STREAM),
       argument(2), (EQUAL, 1, 0, 0), (EQUAL, 0, 1, IPPROTO_TCP),
       (RETURN, 0, 0, ALLOW), (RETURN, 0, 0, REFUSE))
    # The runtime wakes itself for signals through a pair that leads nowhere else.
    on("socketpair", argument(0), (EQUAL, 0, 1, AF_UNIX), (RETURN, 0, 0, ALLOW), (RETURN, 0, 0, REFUSE))
    for name, flags in (("sendto", 3), ("sendmsg", 2), ("sendmmsg", 3)):
        on(name, argument(flags), (ANY_BIT, 0, 1, MSG_FASTOPEN), (RETURN, 0, 0, REFUSE), (RETURN, 0, 0, ALLOW))
    return [*rules, (RETURN, 0, 0, ALLOW)]


class Filters(ctypes.Structure):
    _fields_ = [("length", ctypes.c_ushort), ("filters", ctypes.c_char_p)]


def confine():
    """The container shares the host's network, so the kernel holds the console to its two ports."""
    machine = platform.machine()
    if landlock_version() < 4:
        raise Unsupported("It needs Linux 6.7 or newer with Landlock enabled, to limit its ports.")
    if machine not in MACHINES:
        raise Unsupported("It has no system call filter for " + machine + ".")
    handled = struct.pack("=QQ", 0, BIND_TCP | CONNECT_TCP)
    ruleset = syscall(CREATE_RULESET, handled, ctypes.c_size_t(len(handled)), ctypes.c_uint(0))
    for access, port in ((BIND_TCP, WEB), (CONNECT_TCP, ENGINE)):
        syscall(ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(NET_PORT),
                struct.pack("=QQ", access, port), ctypes.c_uint(0))
    zero = ctypes.c_ulong(0)
    if libc().prctl(PR_SET_NO_NEW_PRIVS, ctypes.c_ulong(1), zero, zero, zero):
        raise Unsupported("The kernel does not let it give up privileges.")
    syscall(RESTRICT_SELF, ctypes.c_int(ruleset), ctypes.c_uint(0))
    os.close(ruleset)
    rules = program(machine)
    packed = b"".join(struct.pack("=HBBI", *rule) for rule in rules)
    filters = Filters(len(rules), packed)
    if libc().prctl(PR_SET_SECCOMP, ctypes.c_ulong(FILTER), ctypes.byref(filters), zero, zero):
        raise Unsupported("The kernel refused its system call filter: " + os.strerror(ctypes.get_errno()) + ".")


def settings(origin):
    text = (FILES / "config.yaml").read_text()
    if origin:
        # The host command checked it. JSON is YAML, so nothing in it can add a setting.
        text += "allowed_origins: " + json.dumps([origin]) + "\n"
    return text


def main():
    (DATA / "config.yaml").write_text(settings(os.environ.pop("CONSOLE_ORIGIN", "")))
    # A restarted container starts on the Models page again.
    shutil.copyfile(FILES / "workspace.json", DATA / "workspace.json")
    try:
        confine()
    except (Unsupported, OSError) as reason:
        sys.exit(f"The console did not start, because this host cannot confine it. {reason} The pool is not affected.")
    os.execv(FILES / "ade", ["ade", "--config", str(DATA / "config.yaml")])


if __name__ == "__main__":
    main()
