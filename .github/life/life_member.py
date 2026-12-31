"""An administrator at a machine of their own: the built package, a made-up browser and the guide's commands."""
import contextlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import time

import member_client

HERE = Path(__file__).resolve().parent
SAID = re.compile(r"MEMBER [a-z0-9-]+ [A-Za-z0-9 ]{1,90}")


def session(host, steps):
    """steps: [{name, args, approve, mentions, expected, again}]. Every step opens the administrator's sign-in."""
    member = json.loads((HERE / "member.json").read_bytes())
    home, user = Path(member["home"]), pwd.getpwnam(member["user"])
    for name in ("tls", "runtime"):
        shutil.rmtree(home / name, ignore_errors=True)
    for name in ("gateway.sock", "issuer.sock", "browser.log"):
        (home / name).unlink(missing_ok=True)
    config = json.loads((host / "issuer-config.json").read_bytes())
    (home / "tls").mkdir(mode=0o700)
    for source, name in ((host / "route-probe/ca.crt", "ca.crt"), (config["cert"], "server.crt"),
                         (config["tlsKey"], "server.key")):
        shutil.copyfile(source, home / "tls" / name)
        (home / "tls" / name).chmod(0o600)
    for name in ("member_session.py", "life_session.py"):
        shutil.copyfile(HERE / name, home / name)
        os.chown(home / name, user.pw_uid, user.pw_gid)
    member_client.desktop(home, user)
    (home / "steps.json").write_text(json.dumps(steps))
    member.update(kind="life", issuer={"address": config["bind"], "port": config["port"]})
    for path in (home / "tls", *(home / "tls").iterdir(), home / "steps.json"):
        os.chown(path, user.pw_uid, user.pw_gid)
    ways = {"gateway.sock": "127.0.0.1:18317", "issuer.sock": f"{config['bind']}:{config['port']}"}
    quiet = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    relays = []
    with contextlib.ExitStack() as stack:
        for name, target in ways.items():
            relays.append(stack.enter_context(subprocess.Popen(
                ["socat", f"UNIX-LISTEN:{home / name},fork,mode=0600", "TCP:" + target], **quiet)))
        try:
            end = time.monotonic() + 5
            while not all((home / name).is_socket() for name in ways):
                assert all(relay.poll() is None for relay in relays) and time.monotonic() < end
                time.sleep(0.05)
            for name in ways:
                os.chown(home / name, user.pw_uid, user.pw_gid)
            result = subprocess.run(["unshare", "--net", "--pid", "--mount-proc", "--fork", "--kill-child",
                                     "/usr/bin/python3", "-IBS", home / "member_session.py"], cwd=home,
                                    input=json.dumps(member).encode(), capture_output=True, timeout=60 + 90 * len(steps),
                                    env={"PATH": os.defpath + ":/usr/sbin:/sbin"})
        finally:
            for relay in relays:
                relay.terminate()
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        if SAID.fullmatch(line):
            print(line)
    # Each step's trace of opened files is private: a browser gets its address on the command line.
    for trace in home.glob("*.trace"):
        trace.unlink()
    assert result.returncode == 0


def sign_in(slot, *, again="", approve=None):
    """The guide: sign in, then read the status until it says connected."""
    return [{"name": f"sign-in-{slot}{again}", "args": ["pools", "sign-in", slot], "approve": approve or slot,
             "mentions": ["Account connected.", "Sign-in stored."]},
            {"name": f"status-{slot}{again}", "args": ["pools", "admin", "status", slot],
             "mentions": ["Account connected."], "again": True}]
