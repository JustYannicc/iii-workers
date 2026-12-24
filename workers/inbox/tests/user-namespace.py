"""Runs a command as a service manager can: in a user namespace that knows no user but this one, so that
root's files show the number of nobody. Linux only. usage: user-namespace.py NUMBER COMMAND [ARGUMENT...]
NUMBER is what this user is called inside.

The parent writes the maps, which a machine that takes a new namespace's own rights away still allows."""
import ctypes
import os
import sys

NEW_USER_NAMESPACE = 0x10000000
number, command = int(sys.argv[1]), sys.argv[2:]
uid, gid = os.getuid(), os.getgid()
ready, mapped = os.pipe(), os.pipe()
child = os.fork()
if child == 0:
    os.close(mapped[1])  # So that a parent that fails ends the wait below.
    if ctypes.CDLL(None, use_errno=True).unshare(NEW_USER_NAMESPACE) != 0:
        sys.exit("no user namespace: %s" % os.strerror(ctypes.get_errno()))
    os.write(ready[1], b"1")
    if os.read(mapped[0], 1) != b"1":
        sys.exit("no maps")
    os.execvp(command[0], command)
os.close(ready[1])
if os.read(ready[0], 1) == b"1":
    for name, value in (("setgroups", "deny"), ("uid_map", "%d %d 1" % (number, uid)), ("gid_map", "%d %d 1" % (gid, gid))):
        with open("/proc/%d/%s" % (child, name), "w") as f:
            f.write(value)
    os.write(mapped[1], b"1")
sys.exit(os.waitstatus_to_exitcode(os.waitpid(child, 0)[1]))
