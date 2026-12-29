"""One member's session with the installed package, in a network of its own. Prints fixed records only."""
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import pty
import pwd
import re
import select
import socket
import ssl
import subprocess
import sys
import time

PORT = 8443
ORIGIN = f"https://127.0.0.1:{PORT}"
SAY = "Say ab"


def outer(member):
    links = json.loads(subprocess.check_output(["ip", "-j", "link", "show"]))
    assert [link["ifname"] for link in links] == ["lo"]
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    issuer = member.get("issuer")
    if issuer:
        # The sign-in service answers at its own address, which exists only inside this network.
        subprocess.run(["ip", "address", "add", issuer["address"] + "/32", "dev", "lo"], check=True)
    user = pwd.getpwnam(member["user"])
    os.initgroups(user.pw_name, user.pw_gid)
    os.setgid(user.pw_gid)
    os.setuid(user.pw_uid)
    home = Path(member["home"])
    os.chdir(home)
    authority = str(home / "tls/ca.crt")
    runtime = home / "runtime"
    runtime.mkdir(mode=0o700)
    # A member's machine that trusts the site's private authority. Nothing else is set for the clients.
    env = dict(HOME=str(home), PATH=member["path"], USER=user.pw_name, LANG="C.UTF-8", TMPDIR=str(runtime),
               XDG_RUNTIME_DIR=str(runtime), NODE_EXTRA_CA_CERTS=authority, SSL_CERT_FILE=authority,
               CODEX_CA_CERTIFICATE=authority, DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
               DO_NOT_TRACK="1")
    # The site's own HTTPS address, on the member's loopback. It ends TLS and hands every byte on to Gateway.
    listen = (f"OPENSSL-LISTEN:{PORT},bind=127.0.0.1,reuseaddr,fork,verify=0,"
              "cert=tls/server.crt,key=tls/server.key")
    quiet = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sign_in = ["socat", f"TCP-LISTEN:{issuer['port']},bind={issuer['address']},reuseaddr,fork",
               "UNIX-CONNECT:issuer.sock"] if issuer else ["sleep", "infinity"]
    with subprocess.Popen(sign_in, **quiet) as service, \
            subprocess.Popen(["socat", listen, "UNIX-CONNECT:gateway.sock"], **quiet) as front:
        try:
            end = time.monotonic() + 15
            while True:
                assert front.poll() is None and time.monotonic() < end
                try:
                    socket.create_connection(("127.0.0.1", PORT), timeout=1).close()
                    break
                except OSError:
                    time.sleep(0.05)
            # The package keeps its session in the desktop's secret service, on the member's own session bus.
            result = subprocess.run(["dbus-run-session", "--", "/usr/bin/python3", "-IBS", __file__, member["kind"]],
                                    env=env, stdin=subprocess.DEVNULL, timeout=500)
        finally:
            front.terminate()
            service.terminate()
    sys.exit(result.returncode)


class Stopped(Exception):
    """A step did not do what it should. What it said is already printed."""


def run(command, terminal):
    """A person's commands have their messages on a terminal. Some refuse without one."""
    if not terminal:
        return subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=100)
    master, screen = pty.openpty()
    shown = b""
    try:
        with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=screen) as child:
            end = time.monotonic() + 100
            while child.poll() is None:
                if time.monotonic() > end:
                    child.kill()
                    raise subprocess.TimeoutExpired(command[-1], 100)
                shown += read(master, 0.2)
            while part := read(master, 0.2):
                shown += part
            return subprocess.CompletedProcess(command, child.returncode, child.stdout.read(), shown)
    finally:
        # Open to the end: what is still unread can go with the last holder of the other side.
        os.close(screen)
        os.close(master)


def read(master, seconds):
    if not select.select([master], [], [], seconds)[0]:
        return b""
    return os.read(master, 65536)


# What the last command showed on its terminal. Read by the next step, never printed.
SHOWN = [b""]


def step(name, *command, expected=0, says=None, mentions=(), again=False, terminal=False):
    """Run one command as typed, and keep a list of every file it and its children open."""
    trace = Path.home() / f"{name}.trace"
    result = run(["strace", "-qq", "-f", "-e", "trace=open,openat,openat2,execve", "-o", str(trace), *command],
                 terminal)
    SHOWN[0] = result.stderr
    answered = ((says is None or result.stdout.strip() == says)
                and (not mentions or any(text in result.stdout + result.stderr for text in mentions)))
    print("MEMBER", name, "exit", result.returncode, "as expected", result.returncode == expected and answered,
          flush=True)
    if again and result.returncode == expected and not answered:
        return None
    if result.returncode != expected or not answered:
        # Only which of the package's or client's fixed words came up, never the text around them.
        text = (result.stdout + result.stderr).lower()
        for word in (b"keychain", b"certificate", b"unexpected gateway response", b"profile", b"unauthorized",
                     b"not signed in", b"client configuration", b"stable installation path", b"connect",
                     b"unknown model", b"browser", b"port ", b"sign-in expired", b"not confirmed", b"pending",
                     b"uncertain", b"disconnected", b"rate", b"refused", b"failed (http", b"interactive terminal", b"session ended", b"access denied", b"unconfirmed", b"permission", b"timed out", b"cannot find module", b"secret service"):
            if word in text:
                # The harness passes on letters, digits and spaces only.
                print("MEMBER", name, "mentions", word.decode().replace("(", "").replace("-", " ").strip())
        raise Stopped
    return result.stdout


def models(key):
    connection = http.client.HTTPSConnection("127.0.0.1", PORT, timeout=20, context=ssl.create_default_context(
        cafile=os.environ["SSL_CERT_FILE"]))
    try:
        connection.request("GET", "/v1/models", headers={"Authorization": "Bearer " + key})
        return connection.getresponse().status
    finally:
        connection.close()


def turn(key):
    """One model request as a member's program sends it: its status and the refusal's own code."""
    connection = http.client.HTTPSConnection("127.0.0.1", PORT, timeout=60, context=ssl.create_default_context(
        cafile=os.environ["SSL_CERT_FILE"]))
    try:
        connection.request("POST", "/v1/responses", b'{"model":"gpt-5","input":"hello","stream":false}',
                           {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        reply = connection.getresponse()
        body = reply.read(65536)
    finally:
        connection.close()
    found = re.search(rb'"(?:code|error|type)"\s*:\s*"([a-z_]{3,40})"', body) if reply.status != 200 else None
    return reply.status, found[1].decode().replace("_", " ") if found else "none"


def revoked_key(other):
    """A key gets out. Its owner kept the reference, and an administrator ends exactly that key."""
    leaked = step("key-with-reference", "pools", "key", "--url", ORIGIN, "--show-reference", terminal=True).decode().strip()
    references = re.findall(rb"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", SHOWN[0])
    assert len(references) == 1, "No reference for the new key"
    reference = references[0]
    own = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
    assert len({leaked, own, other}) == 3 and [models(key) for key in (leaked, own, other)] == [200] * 3
    approve("keys", "pools", "admin", "keys", mentions=[b"short " + reference])
    print("MEMBER keys listed", SHOWN[0].count(b"\nshort "), "short ones", flush=True)
    approve("revoke", "pools", "admin", "revoke", reference.decode(), mentions=[b"Key revoked."])
    said = [models(key) for key in (leaked, own, other)]
    print("MEMBER after revoke the key answers", said[0], "the same person", said[1], "somebody else", said[2], flush=True)
    assert said == [401, 200, 200]
    said = turn(leaked)
    print("MEMBER a request with the revoked key gets", *said, flush=True)
    assert said[0] == 401
    approve("keys-after", "pools", "admin", "keys", mentions=[b"Kind UUID Expires"])
    assert reference not in SHOWN[0], "The revoked key is still listed"
    approve("revoke-again", "pools", "admin", "revoke", reference.decode(), mentions=[b"already revoked"], expected=1)
    # Only the key is gone. Whoever has the saved session goes on getting new ones.
    new = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
    said = models(new), turn(new)[0]
    print("MEMBER after revoke the saved session got a new key and it answers", *said, flush=True)
    assert said == (200, 200) and new not in (leaked, own)


def session_over(other):
    """Without a reference: the person signs out, and that ends the session with every key it ever gave."""
    keys = [step("key", "pools", "key", "--url", ORIGIN).decode().strip() for _ in range(2)]
    assert [models(key) for key in keys] == [200, 200]
    step("logout", "pools", "logout", mentions=[b"Session and keys revoked."], terminal=True)
    said = [models(key) for key in (*keys, other)]
    print("MEMBER after logout both keys answer", *said[:2], "and somebody else", said[2], flush=True)
    assert said == [401, 401, 200]
    step("key-after-logout", "pools", "key", "--url", ORIGIN, expected=1)


def model_out(other):
    """A model is taken out for everybody and put back."""
    own = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
    assert turn(own)[0] == 200
    approve("models", "pools", "admin", "models", mentions=[b"gpt-5 enabled"])
    revision = int(re.search(rb"Revision ([0-9]+)", SHOWN[0])[1])
    provider = re.search(rb"([a-z]+) gpt-5 enabled", SHOWN[0])[1].decode()
    change = ("pools", "admin", "models", "set", provider, "gpt-5")
    approve("model-off", *change, "disable", "--revision", str(revision),
            mentions=[b"Policy updated. Revision %d." % (revision + 1)])
    try:
        for name, key in (("own", own), ("other", other)):
            said = turn(key)
            print("MEMBER the model is out and", name, "gets", *said, flush=True)
            assert said[0] == 404
        approve("model-old-revision", *change, "enable", "--revision", str(revision),
                mentions=[b"Policy revision conflict"], expected=1)
    finally:
        approve("model-on", *change, "enable", "--revision", str(revision + 1),
                mentions=[b"Policy updated. Revision %d." % (revision + 2)])
    said = [turn(key)[0] for key in (own, other)]
    print("MEMBER the model is back and both get", *said, flush=True)
    assert said == [200, 200]


def unlock():
    unlocked = subprocess.run(["gnome-keyring-daemon", "--unlock", "--components=secrets"], input=b"made-up",
                              capture_output=True, timeout=20)
    assert unlocked.returncode == 0, "No secret service"


def member():
    home = Path.home()
    unlock()
    step("login", "pools", "login", "--url", ORIGIN, "--client", "codex")
    step("configure-claude", "pools", "configure", "claude")
    step("codex", "codex", "--profile", "pools", "exec", "--ephemeral", "--skip-git-repo-check", "-m", "gpt-5", SAY,
         says=b"ab")
    step("claude", "claude", "--settings", str(home / ".config/pools/claude.json"), "--model", "gpt-5",
         "--no-session-persistence", "-p", SAY, says=b"ab")
    key = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
    assert len(key) == 43 and models(key) == 200
    step("logout", "pools", "logout")
    print("MEMBER key after logout answers", models(key), flush=True)
    assert models(key) == 401
    step("key-after-logout", "pools", "key", "--url", ORIGIN, expected=1)


def approve(name, *command, mentions, again=False, expected=0):
    """An administrator's command. Each opens the browser, and Access allows six sign-ins a minute."""
    time.sleep(11)
    return step(name, *command, "--url", ORIGIN, mentions=mentions, again=again, expected=expected, terminal=True)


def connected(name):
    """The guide: read the status again while the new sign-in is not confirmed yet."""
    for reads in range(1, 7):
        if approve(name, "pools", "admin", "status", "a2", mentions=[b"Account connected."], again=True) is not None:
            print("MEMBER", name, "connected at read", reads, flush=True)
            return reads
    print("MEMBER", name, "never connected", flush=True)
    raise Stopped


@contextmanager
def part(failed, name):
    """What fails here is recorded, and the next part still runs. One run then shows every fault."""
    try:
        yield
    except (Stopped, AssertionError, OSError, subprocess.SubprocessError) as error:
        failed.append(name)
        print("MEMBER part", name, "FAILED with", type(error).__name__, flush=True)


def administrator():
    home, failed, reads = Path.home(), [], 0
    unlock()
    with part(failed, "without a terminal"):
        # The list of models is for a person's eyes. It refuses before it opens a browser.
        step("models-piped", "pools", "admin", "models", "--url", ORIGIN, expected=1,
             mentions=[b"Use an interactive terminal"])
    with part(failed, "models"):
        approve("models", "pools", "admin", "models", mentions=[b"Revision "])
    with part(failed, "sign in and out"):
        approve("sign-in", "pools", "sign-in", "a2", mentions=[b"Account connected.", b"Sign-in stored."])
        reads = connected("status")
        approve("disconnect", "pools", "admin", "disconnect", "a2",
                mentions=[b"Account disconnected. Routing has stopped"])
        approve("status-out", "pools", "admin", "status", "a2", mentions=[b"disconnected by an administrator"])
        approve("sign-in-again", "pools", "sign-in", "a2", mentions=[b"Account connected.", b"Sign-in stored."])
        reads += connected("status-again")
    with part(failed, "browser and port"):
        seen = (home / "browser.log").read_text().split("\n")[:-1]
        for line in sorted(set(seen)):
            print("MEMBER browser saw", seen.count(line), "times", line, flush=True)
        if "models" not in failed and "sign in and out" not in failed:
            assert sorted(seen) == ["administrator 28741"] * (5 + reads) + ["provider 1455"] * 2
            print("MEMBER administrator used only the fixed port", flush=True)

    files = home / ".codex/pools.config.toml", home / ".config/pools/claude.json"
    with part(failed, "member login"):
        step("login", "pools", "login", "--url", ORIGIN, "--client", "codex", mentions=[b"Signed in."], terminal=True)
        step("configure-claude", "pools", "configure", "claude", terminal=True)
        assert all(path.is_file() for path in files)
    if "member login" not in failed:
        with part(failed, "doctor"):
            step("doctor", "pools", "doctor", mentions=[b" OK"], terminal=True)
        other = (home / "other-key").read_text().strip()
        with part(failed, "revoke a key"):
            revoked_key(other)
        with part(failed, "take a model out"):
            model_out(other)
        with part(failed, "rotate"):
            old = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
            assert models(old) == 200
            step("rotate", "pools", "rotate", terminal=True)
            print("MEMBER key after rotate answers", models(old), flush=True)
            assert models(old) == 401 and models(other) == 200
        with part(failed, "undo"):
            step("undo-claude", "pools", "undo", "claude", terminal=True)
            step("undo-codex", "pools", "undo", "codex", terminal=True)
            assert not any(path.exists() for path in files), "A client's settings stayed behind"
            print("MEMBER undo removed both settings files", flush=True)
        with part(failed, "logout"):
            session_over(other)
    with part(failed, "the fixed port to the end"):
        assert set((home / "browser.log").read_text().split("\n")[:-1]) == {"administrator 28741", "provider 1455"}
    print("MEMBER administrator parts failed", len(failed), flush=True)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    if sys.argv[1:]:
        try:
            {"member": member, "administrator": administrator}[sys.argv[1]]()
        except Stopped:
            sys.exit(1)
    else:
        outer(json.loads(sys.stdin.read()))
