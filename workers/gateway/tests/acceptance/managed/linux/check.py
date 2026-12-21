"""Disposable Linux VM only. No host accounts, persistent files or shared engine."""
import grp
import os
from pathlib import Path
import pwd
import resource
import runpy
import select
import signal
import subprocess
import sys
import time

FLAG = "--allow-root-linux-proof"
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[5]
SRC = Path("/mnt/src")
TESTS = SRC / HERE.relative_to(REPO)
NODE = SRC / "node_modules/.bin/node"
PYTHON = "/usr/bin/python3"
FIXTURE = (10001, 10001)
POOLS = (10002, 10004)
GATEWAY = (10003, 10004)
SOCKET = "/mnt/managed/worker.sock"


def run(*args, expected=None):
    result = subprocess.run(args, check=True, timeout=15, env=ENV,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if expected is not None and result.stdout != expected:
        raise RuntimeError("missing probe result")


def mount(*args):
    run("mount", *args)


def directory(name, owner, mode):
    path = Path("/mnt") / name
    path.mkdir()
    os.chown(path, *owner)
    path.chmod(mode)


def setup():
    # No writes until all mount operations are private, even if invoked by hand.
    os.unshare(os.CLONE_NEWNS)
    mount("--make-rprivate", "/")
    mount("-t", "tmpfs", "-o", "mode=0755,nodev,nosuid", "tmpfs", "/mnt")
    SRC.mkdir()
    mount("--bind", REPO, SRC)
    mount("-o", "remount,bind,ro,nosuid,nodev", SRC)
    os.chdir(SRC)
    mount("-t", "tmpfs", "-o", "mode=1777,nodev,nosuid", "tmpfs", "/tmp")
    # initdb looks up its uid. The extra passwd row dies with this namespace.
    passwd = Path("/mnt/passwd")
    passwd.write_bytes(Path("/etc/passwd").read_bytes() +
                       b"\nfixture:x:10001:10001::/mnt/fixture:/usr/sbin/nologin\n")
    passwd.chmod(0o644)
    mount("--bind", passwd, "/etc/passwd")
    directory("fixture", FIXTURE, 0o700)
    directory("proxy", FIXTURE, 0o711)
    directory("pools", POOLS, 0o700)
    directory("relay", GATEWAY, 0o711)
    directory("managed", POOLS, 0o710)
    mount("-t", "tmpfs", "-o", "uid=10002,gid=10004,mode=0710,size=1m,nosuid,nodev,noexec",
          "tmpfs", "/mnt/managed")


def command(identity, *args, readonly=False, extra=False):
    uid, gid = identity
    cmd = ["setpriv", "--no-new-privs", "--reuid", str(uid), "--regid", str(gid),
           *(["--groups", "10004"] if extra else ["--clear-groups"]), *args]
    if readonly:
        # Same pathname and inode, different mount flags. No CAP_SYS_ADMIN in Node.
        return ["unshare", "--mount", "--propagation", "private", "sh", "-ec",
                'mount --bind /mnt/managed /mnt/managed\n'
                'mount -o remount,bind,ro /mnt/managed\nexec "$@"', "sh", *cmd]
    return cmd


def start(identity, home, *args, readonly=False, output=subprocess.DEVNULL):
    return subprocess.Popen(command(identity, NODE, *args, readonly=readonly),
                            env={**ENV, "HOME": home}, stdin=subprocess.DEVNULL,
                            stdout=output, stderr=output)


def fixture_failure():
    sys.exit(runpy.run_path(str(TESTS / "diagnostics.py"))["failure"]())


def wait(stage, seconds, *children):
    end = time.monotonic() + seconds
    while not (Path("/mnt/fixture") / stage).exists():
        if any(child.poll() is not None for child in children) or time.monotonic() >= end:
            if children[0].poll() is not None:
                fixture_failure()
            if len(children) > 1 and children[1].poll() is not None:
                sys.exit("FAIL production Pools exited")
            if len(children) > 2 and children[2].poll() is not None:
                sys.exit("FAIL verified client exited")
            sys.exit("FAIL stage timed out")
        time.sleep(0.1)


def probe(case, identity=GATEWAY):
    run(*command(identity, PYTHON, "-IBS", TESTS / "probes.py", case,
                 readonly=case not in ("private", "owner", "shared"), extra=case == "gid"),
        expected=f"checked {case}\n".encode())


def refusals():
    probe("control")
    probe("uid", (10005, 10004))
    probe("control")
    print("PASS wrong UID connected then refused without HTTP")
    probe("gid", (10003, 10005))
    probe("control")
    print("PASS wrong primary GID connected then refused without HTTP")
    run(*command(POOLS, "chmod", "0666", SOCKET))
    try:
        probe("mode")
    finally:
        run(*command(POOLS, "chmod", "0660", SOCKET))
    probe("control")
    print("PASS mode 0666 connected then refused without HTTP")


def client_checks():
    # Hold the listening process and its kernel credentials constant. Only
    # the metadata on the original socket inode changes between trials.
    server = subprocess.Popen(command(POOLS, PYTHON, "-IBS", TESTS / "probes.py", "listener"),
                              env=ENV, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)

    def expect(line):
        if not select.select([server.stdout], [], [], 5)[0] or server.stdout.readline(64) != line:
            sys.exit("FAIL raw listener result")

    def trial(case):
        run(*command(GATEWAY, NODE, TESTS / "client.ts", case, readonly=True),
            expected=b"checked client\n")
        expect(b"request\n" if case == "control" else b"zero bytes\n")

    expect(b"listening\n")
    trial("control")
    os.chmod(SOCKET, 0o666)
    trial("refuse")
    os.chmod(SOCKET, 0o660)
    trial("control")
    print("PASS client refused mode 0666, raw listener received zero bytes")
    os.chown(SOCKET, 10005, -1, follow_symlinks=False)
    trial("refuse")
    os.chown(SOCKET, POOLS[0], -1, follow_symlinks=False)
    trial("control")
    expect(b"checked listener\n")
    if server.wait(timeout=5) != 0 or os.path.lexists(SOCKET):
        sys.exit("FAIL raw listener cleanup")
    print("PASS client refused wrong owner, raw listener received zero bytes")


def exercise():
    signal.alarm(600)
    setup()
    print("START verified client with raw listener")
    client_checks()
    print("START isolated engine, PostgreSQL 18 and synthetic fixtures")
    with open("/mnt/fixture.log", "xb") as log:
        os.fchown(log.fileno(), *FIXTURE)
        fixture = start(FIXTURE, "/mnt/fixture", TESTS / "fixture.ts", output=log)
    wait("prepared", 400, fixture)
    probe("owner", FIXTURE)
    probe("private", POOLS)
    print("PASS legacy proxy 0600 returned EACCES to Pools. New sidecar layout untested")
    run(*command(FIXTURE, "setfacl", "-m", f"u:{POOLS[0]}:rw", "/mnt/proxy/proxy.sock"))
    probe("shared", POOLS)
    print("PASS Pools connected to fixture proxy after named ACL")
    # The event signer requires an owner-only file, without an ACL mask.
    run(*command(POOLS, "install", "-m", "0600", "/mnt/fixture/run/pool/events-admin.key",
                 "/mnt/pools/events-admin.key"))
    print("START production Pools and verified client")
    client = start(GATEWAY, "/mnt/relay", TESTS / "client.ts", readonly=True)
    with open("/mnt/pools.log", "xb") as log:
        os.fchown(log.fileno(), *FIXTURE)
        pools = start(POOLS, "/mnt/pools", "--env-file=/mnt/fixture/pools.env",
                      "workers/pools/src/index.ts", output=log)
    wait("ready", 100, fixture, pools, client)
    refusals()
    Path("/mnt/checked").touch()
    wait("routed", 60, fixture, pools, client)
    print("PASS device start and poll, policy 403 then administrator 200, both audited")
    pools.terminate()
    if pools.wait(timeout=30) != 0:
        raise RuntimeError("unclean Pools shutdown")
    client.terminate()
    if client.wait(timeout=5) != -signal.SIGTERM:
        raise RuntimeError("client died before shutdown")
    print("START shutdown and evidence scan")
    Path("/mnt/stopped").touch()
    if fixture.wait(timeout=60) != 0 or not Path("/mnt/fixture/complete").exists():
        fixture_failure()
    print("PASS planted marker detected and issued values absent from evidence")


def main():
    if sys.platform != "linux" or sys.argv[1:2] != [FLAG] or os.geteuid() != 0:
        sys.exit("Requires a disposable Linux VM, sudo and --allow-root-linux-proof")
    if sys.argv[2:] == ["inside"] and os.getpid() == 2 and Path("/proc/1/comm").read_text().strip() == "tini":
        exercise()
        return
    if len(sys.argv) != 2:
        sys.exit("Invalid arguments")
    for lookup, ids in [(pwd.getpwuid, (10001, 10002, 10003, 10005)),
                        (grp.getgrgid, (10001, 10004, 10005))]:
        for number in ids:
            try:
                lookup(number)
            except KeyError:
                continue
            sys.exit("Proof identity already assigned")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    # tini reaps detached engine children. PID namespace teardown kills all
    # descendants, even on timeout, signal, or an exception before cleanup.
    os.execve("/usr/bin/unshare", ["unshare", "--mount", "--pid", "--fork", "--kill-child", "--mount-proc",
              "/usr/bin/tini", "--", PYTHON, "-IBSu", __file__, FLAG, "inside"], ENV)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("FAIL Linux route proof at last reported stage")
