"""The package members install, built from the release commit, against the installed pool."""
import contextlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
CHECKOUT = HERE.parents[4]
OPENED = re.compile(r'(?:open|openat|openat2|execve)\((?:[^"]*, )?"([^"]+)"')


def opened(home):
    """Every path the member's commands opened or started, by step."""
    return {trace.stem: {found[1] for line in trace.read_text(errors="replace").splitlines()
                         if (found := OPENED.search(line))} for trace in sorted(home.glob("*.trace"))}


MEMBER = {"login", "configure-claude", "codex", "claude", "key", "logout", "key-after-logout"}


def check_files(member, home, steps):
    files = opened(home)
    assert set(files) == steps
    for name, paths in files.items():
        absolute = {os.path.normpath(path) for path in paths if path.startswith("/")}
        inside = sorted(path for path in absolute if path == str(CHECKOUT) or path.startswith(str(CHECKOUT) + "/"))
        print("Files opened by", name, len(paths), "from the checkout", len(inside))
        assert not inside, "The installed command loaded something from the checkout"
    # Both clients start the helper by themselves. The trace shows which script it was.
    script = os.path.realpath(member["script"])
    assert script.startswith(str(home) + "/")
    for name in steps:
        assert script in {os.path.realpath(path) for path in files[name]}, "Another pools command was used"
    print("Every step used the installed command")


def desktop(home, user):
    """Make the stand-in the desktop's browser, as an installed one would be."""
    browser = home / "made_up_browser.py"
    shutil.copyfile(HERE / browser.name, browser)
    browser.chmod(0o755)
    entry = home / ".local/share/applications/made-up-browser.desktop"
    choice = home / ".config/mimeapps.list"
    for path in (entry, choice):
        subprocess.run(["install", "-d", "-o", user.pw_name, "-m", "700", path.parent], check=True)
    entry.write_text("[Desktop Entry]\nType=Application\nName=Made-up browser\nTerminal=false\n"
                     f"Exec={browser} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n")
    choice.write_text("[Default Applications]\nx-scheme-handler/http=made-up-browser.desktop\n"
                      "x-scheme-handler/https=made-up-browser.desktop\n")
    for path in (browser, entry, choice):
        os.chown(path, user.pw_uid, user.pw_gid)


def exercise(host, *, kind="member", steps=MEMBER, requests=2, other=None):
    member = json.loads((HERE / "member.json").read_bytes())
    home = Path(member["home"])
    user = pwd.getpwnam(member["user"])
    tls = home / "tls"
    tls.mkdir(mode=0o700)
    config = json.loads((host / "issuer-config.json").read_bytes())
    for source, name in ((host / "route-probe/ca.crt", "ca.crt"), (config["cert"], "server.crt"),
                         (config["tlsKey"], "server.key")):
        shutil.copyfile(source, tls / name)
        (tls / name).chmod(0o600)
    shutil.copyfile(HERE / "member_session.py", home / "member_session.py")
    member["kind"] = kind
    if kind == "administrator":
        desktop(home, user)
        member["issuer"] = {"address": config["bind"], "port": config["port"]}
    if other is not None:
        (home / "other-key").write_text(other)
        (home / "other-key").chmod(0o600)
        os.chown(home / "other-key", user.pw_uid, user.pw_gid)
    tools = home / "clients"
    tools.mkdir()
    for name in ("codex", "claude") if kind == "member" else ():
        shutil.copyfile(HERE / name, tools / name)
        (tools / name).chmod(0o555)
    member["path"] = f"{tools}:{member['path']}"
    for path in (tls, *tls.iterdir(), home / "member_session.py", tools, *tools.iterdir()):
        os.chown(path, user.pw_uid, user.pw_gid)
    state = host / "engine/state"
    (state / "serve-turns").touch(exist_ok=True)
    turns = state / "turns"
    before = turns.stat().st_size if turns.exists() else 0
    ways = {"gateway.sock": "127.0.0.1:18317"}
    if kind == "administrator":
        ways["issuer.sock"] = f"{config['bind']}:{config['port']}"
    relays = []
    with contextlib.ExitStack() as stack:
        for name, target in ways.items():
            relays.append(stack.enter_context(subprocess.Popen(
                ["socat", f"UNIX-LISTEN:{home / name},fork,mode=0600", "TCP:" + target], stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)))
        try:
            end = time.monotonic() + 5
            while not all((home / name).is_socket() for name in ways):
                assert all(relay.poll() is None for relay in relays) and time.monotonic() < end
                time.sleep(0.05)
            for name in ways:
                os.chown(home / name, user.pw_uid, user.pw_gid)
            result = subprocess.run(["unshare", "--net", "--pid", "--mount-proc", "--fork", "--kill-child",
                                     "/usr/bin/python3", "-IBS", home / "member_session.py"], cwd=home,
                                    input=json.dumps(member).encode(), capture_output=True, timeout=560,
                                    env={"PATH": os.defpath + ":/usr/sbin:/sbin"})
        finally:
            for relay in relays:
                relay.terminate()
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        if re.fullmatch(r"MEMBER [a-z-]+ [A-Za-z0-9 ]{1,100}", line):
            print(line)
    if result.returncode:
        for word in (b"unshare", b"dbus-run-session", b"gnome-keyring-daemon", b"strace", b"AssertionError",
                     b"FileNotFoundError", b"PermissionError", b"TimeoutExpired", b"No secret service"):
            if word in result.stderr:
                print("Member session stopped with", word.decode())
    assert result.returncode == 0
    count = (turns.stat().st_size if turns.exists() else 0) - before
    print("Requests that reached the made-up provider", count)
    assert count == requests
    check_files(member, home, steps)
    print("Built package: every step of the", kind, "passed")
