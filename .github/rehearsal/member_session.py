"""One member's session with the installed package, in a network of its own. Prints fixed records only."""
import http.client
import json
import os
from pathlib import Path
import pwd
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
                                    env=env, stdin=subprocess.DEVNULL, timeout=330)
        finally:
            front.terminate()
            service.terminate()
    sys.exit(result.returncode)


def step(name, *command, expected=0, says=None, mentions=(), again=False):
    """Run one command as typed, and keep a list of every file it and its children open."""
    trace = Path.home() / f"{name}.trace"
    result = subprocess.run(["strace", "-qq", "-f", "-e", "trace=open,openat,openat2,execve", "-o", str(trace),
                             *command], stdin=subprocess.DEVNULL, capture_output=True, timeout=100)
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
                     b"uncertain", b"disconnected", b"rate", b"refused", b"failed (http", b"permission", b"timed out", b"cannot find module", b"secret service"):
            if word in text:
                print("MEMBER", name, "mentions", word.decode())
        sys.exit(1)
    return result.stdout


def models(key):
    connection = http.client.HTTPSConnection("127.0.0.1", PORT, timeout=20, context=ssl.create_default_context(
        cafile=os.environ["SSL_CERT_FILE"]))
    try:
        connection.request("GET", "/v1/models", headers={"Authorization": "Bearer " + key})
        return connection.getresponse().status
    finally:
        connection.close()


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


def approve(name, *command, mentions, again=False):
    """An administrator's command. Each opens the browser, and Access allows six sign-ins a minute."""
    time.sleep(11)
    return step(name, *command, "--url", ORIGIN, mentions=mentions, again=again)


def connected(name):
    """The guide: read the status again while the new sign-in is not confirmed yet."""
    for reads in range(1, 7):
        if approve(name, "pools", "admin", "status", "a2", mentions=[b"Account connected."], again=True) is not None:
            print("MEMBER", name, "connected at read", reads, flush=True)
            return reads
    sys.exit(1)


def administrator():
    home = Path.home()
    unlock()
    approve("models", "pools", "admin", "models", mentions=[b"Revision "])
    approve("sign-in", "pools", "sign-in", "a2", mentions=[b"Account connected.", b"Sign-in stored."])
    reads = connected("status")
    approve("disconnect", "pools", "admin", "disconnect", "a2",
            mentions=[b"Account disconnected. Routing has stopped"])
    approve("status-out", "pools", "admin", "status", "a2", mentions=[b"disconnected by an administrator"])
    approve("sign-in-again", "pools", "sign-in", "a2", mentions=[b"Account connected.", b"Sign-in stored."])
    reads += connected("status-again")
    seen = (home / "browser.log").read_text().split("\n")[:-1]
    print("MEMBER browser opened", len(seen), "times", flush=True)
    assert sorted(seen) == ["administrator 28741"] * (5 + reads) + ["provider 1455"] * 2, "The browser saw something else"
    print("MEMBER administrator used only the fixed port", flush=True)

    step("login", "pools", "login", "--url", ORIGIN, "--client", "codex", mentions=[b"Signed in."])
    step("configure-claude", "pools", "configure", "claude")
    files = home / ".codex/pools.config.toml", home / ".config/pools/claude.json"
    assert all(path.is_file() for path in files)
    step("doctor", "pools", "doctor", mentions=[b" OK"])
    old = step("key", "pools", "key", "--url", ORIGIN).decode().strip()
    assert models(old) == 200
    step("rotate", "pools", "rotate")
    print("MEMBER key after rotate answers", models(old), flush=True)
    assert models(old) == 401
    step("undo-claude", "pools", "undo", "claude")
    step("undo-codex", "pools", "undo", "codex")
    assert not any(path.exists() for path in files), "A client's settings stayed behind"
    print("MEMBER undo removed both settings files", flush=True)
    step("logout", "pools", "logout", mentions=[b"Session and keys revoked."])


if __name__ == "__main__":
    if sys.argv[1:]:
        {"member": member, "administrator": administrator}[sys.argv[1]]()
    else:
        outer(json.loads(sys.stdin.read()))
