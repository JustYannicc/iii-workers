"""The guide's steps for a new provisioning password, block by block as printed, on an installed pool."""
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess

import gateway_cases
import inside
import inside_calls
import inside_provisioning
from cases import open_front

# The guide writes the administrator's home folder out. Here it is `~`, the same folder.
ROOT, FOLDER = Path(pwd.getpwuid(0).pw_dir), Path("/srv/pool")
SCIM = r"""
. ~/pool.env
SCIM_BEARER_FILE="$KEYS/scim-bearer"
( umask 077; printf 'header = "Authorization: Bearer %s"\n' "$(cat "$SCIM_BEARER_FILE")" > "$KEYS/scim.curl" )
scim() { curl -sS -K "$KEYS/scim.curl" -H 'Content-Type: application/scim+json' "$@"; }
SCIM=http://127.0.0.1:18372/scim/v2
"""
IDS = r"""
. ~/pool.env
cd "$RELEASE"
PROJECT=$(python3 -IBSc 'import json; print(json.load(open("/var/lib/managed-pool/control.json"))["project"])')
LIVE_TASK=$TASK$(python3 -IBSc 'import json; n = json.load(open("/var/lib/managed-pool/control.json"))["launchOrdinal"]; print(f".restart-{n}" if n else "")')
ENGINE_ID=$(docker ps --no-trunc -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=engine")
SUPERVISOR_PID=$(pgrep -f 'managed/installed.py (start|upgrade)')
"""
MAKE = r"""
. ~/pool.env
(
set -Ceu
umask 077
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$KEYS/scim-bearer.new"
openssl dgst -sha256 -r "$KEYS/scim-bearer.new" | cut -d ' ' -f 1
)
"""
COPY = r"""
. ~/pool.env
NEXT=/srv/pool/inputs-4
test -s "$INPUTS/expected-inventory.json" && test ! -e "$NEXT" && cp -a "$INPUTS" "$NEXT" &&
  rm -f "$NEXT"/previous.* "$NEXT/draft.json" &&
  cmp "$INPUTS/expected-inventory.json" "$NEXT/expected-inventory.json" &&
  echo "copied to $NEXT, the declaration is there"
"""
STOP = r"""
. ~/pool-ids
kill -TERM "$SUPERVISOR_PID"
"""
CHECK = r"""
. ~/pool-scim
scim -o /dev/null -w '%{http_code}\n' "$SCIM/Users"
"""
TAKE = r"""
. ~/pool.env
mv "$KEYS/scim-bearer.new" "$KEYS/scim-bearer"
""" + CHECK


def shell(text):
    """Its output, but never what it says on failure: that could be a password."""
    result = subprocess.run(["bash", "-c", text], capture_output=True, text=True, timeout=60, check=False,
                            env={**os.environ, "HOME": str(ROOT)})
    assert result.returncode == 0, f"A block of the guide ended with {result.returncode}"
    return result.stdout.strip()


def files(host, release, task, inputs):
    for name, text in (("pool.env", f"RELEASE={release}\nINPUTS={inputs}\nENGINE={host / 'engine'}\nLIMITS={host / 'limits.json'}\n"
                        f"TASK={task}\nKEYS={ROOT / 'pool-keys'}\nPOOL_NAME=proof\n"),
                       ("pool-ids", IDS), ("pool-scim", SCIM)):
        (ROOT / name).write_text(text)
        (ROOT / name).chmod(0o600)


def exercise(host, tasks, release, supervise, wait_ready, connector):
    keys, old = ROOT / "pool-keys", inside_provisioning.Connector(host)
    assert os.geteuid() == 0 and not keys.exists() and not FOLDER.exists(), "Not a fresh runner"
    keys.mkdir(mode=0o700)
    FOLDER.mkdir(mode=0o700)
    (keys / "scim-bearer").write_text(old.bearer)
    (keys / "scim-bearer").chmod(0o600)
    users = ("GET", "/scim/v2/Users")
    try:
        task = tasks / "password-before"
        files(host, release, task, host / "inputs")
        with supervise(host, release, task, "--sampling-inputs", supervised_front=True, provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log, supervised_front=True)
            open_front(project, child, token, provisioning=True)
            assert shell(CHECK) == "200", "The host's own command did not work before"
            connector.populate()
            key = inside_calls.signed_in_key(host)
            digest = shell(MAKE)
            assert re.fullmatch("[0-9a-f]{64}", digest), "The block did not print 64 characters"
            assert shell(COPY) == "copied to /srv/pool/inputs-4, the declaration is there"
            access = FOLDER / "inputs-4/access.json"
            config = json.loads(access.read_bytes())
            assert config["scimDigest"] != digest
            access.write_text(json.dumps({**config, "scimDigest": digest}))
            assert (FOLDER / "inputs-4/expected-inventory.json").is_file(), "The declaration is gone"
            assert old.send(*users)[0] == 200, "The old password stopped working while the pool ran"
            shell(STOP)
            assert child.wait(timeout=270) == 0, "The stop did not end normally"
        shutil.rmtree(task, ignore_errors=True)
        task = tasks / "password-after"
        files(host, release, task, FOLDER / "inputs-4")
        with supervise(host, release, task, "--sampling-inputs", inputs=FOLDER / "inputs-4", supervised_front=True,
                       provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log, supervised_front=True)
            assert inside.wait_front(child, token)["available"]
            new = inside_provisioning.Connector(host)
            new.bearer = (keys / "scim-bearer.new").read_text()
            seen = {"old": old.send(*users)[0], "new": new.send(*users)[0], "host before the last step": shell(CHECK),
                    "host after it": shell(TAKE), "a member's key from before":
                    inside_calls.request("/v1/models", None, gateway_cases.headers(key))[0]}
            print("GUIDE new provisioning password:", json.dumps(seen))
            assert (seen["old"], seen["new"]) == (401, 200), "The wrong password counts"
            assert seen["host before the last step"] == "401", "guide: the host's command worked without the last step"
            assert seen["host after it"] == "200", "guide: the host's own command does not work with the new password"
            assert seen["a member's key from before"] == 200, "guide: it signed somebody out"
            person = new.find("Users", inside_provisioning.PERSON)
            new.active(person, False)
            assert inside_calls.request("/v1/models", None, gateway_cases.headers(key))[0] == 401
            new.active(person, True)
            print("GUIDE with the new password a person is taken out and let in again")
    finally:
        shutil.rmtree(keys, ignore_errors=True)
        shutil.rmtree(FOLDER, ignore_errors=True)
        for name in ("pool.env", "pool-ids", "pool-scim"):
            (ROOT / name).unlink(missing_ok=True)
