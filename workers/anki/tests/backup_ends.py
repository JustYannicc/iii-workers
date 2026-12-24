"""What is left of a backup when the bridge that asked for it is killed, and which old backups go
when one is made (run by tests/suites/backup-ends.ts). Prints one JSON object."""

import datetime
import json
import os
import select
import signal
import sqlite3
import subprocess
import sys
import time
import zipfile

import anki.lang
from anki.collection import Collection

anki.lang.set_lang("en_US")
PYTHON, root = sys.argv[1:3]
RUN = os.path.join(PYTHON, "run.py")
BACKUP = os.path.join(PYTHON, "bridge", "backup.py")
person = os.path.join(root, "person")
os.makedirs(os.path.join(person, "backups"))
path = os.path.join(person, "collection.anki2")
backups = os.path.join(person, "backups")
scratch = os.path.join(person, ".scratch")
Collection(path).close()
# Large enough that a backup of it takes a while: what fills it is no table of Anki's.
filled = sqlite3.connect(path)
filled.execute("create table filler (bytes)")
filled.execute("insert into filler values (randomblob(60000000))")
filled.commit()
filled.close()


def entries(folder):
    return sorted(os.listdir(folder)) if os.path.isdir(folder) else []


def is_whole(name):
    try:
        with zipfile.ZipFile(os.path.join(backups, name)) as backup:
            return backup.testzip() is None
    except zipfile.BadZipFile:
        return False


def is_running(folder):
    listed = subprocess.run(["ps", "-axww", "-o", "command="], capture_output=True, check=True, text=True).stdout
    return any(folder in line and "backup.py" in line for line in listed.splitlines())


def until(what, is_so):
    end = time.monotonic() + 20
    while not is_so():
        assert time.monotonic() < end, what
        time.sleep(0.002)


# The bridge is gone before the process has begun: its end of the pipe is closed.
late = os.path.join(root, "late")
os.mkdir(late)
subprocess.run([sys.executable, "-I", BACKUP, path, backups, late], check=False, stdin=subprocess.DEVNULL)
found = {"late": {"backups": entries(backups), "folder": os.path.exists(late)}}


def killed_when(reached):
    """Kills a bridge once its backup got as far as `reached`; what is there when all has ended."""
    bridge = subprocess.Popen([sys.executable, "-I", RUN], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def ask(op, **args):
        bridge.stdin.write(json.dumps({"id": 1, "op": op, "args": args}) + "\n")
        bridge.stdin.flush()

    bridge.stdout.readline()
    ask("configure", folder=person)
    opened = json.loads(bridge.stdout.readline())["ok"]
    ask("backups.create")

    def folders():
        return [os.path.join(scratch, name) for name in entries(scratch)]

    until("the backup's folder", folders)
    folder = folders()[0]
    until("the backup", lambda: reached(folder) or select.select([bridge.stdout], [], [], 0)[0])
    bridge.send_signal(signal.SIGKILL)
    bridge.wait()
    until("the end of the backup's process", lambda: not is_running(folder))
    return {
        "half": [name for name in entries(backups) if not is_whole(name)],
        "left_behind": entries(scratch),
        "opened": opened,
    }


def is_written(folder):
    """Anki has begun to write the backup, wherever it writes it."""
    made = os.path.join(folder, "backups")
    return any(os.path.getsize(os.path.join(at, name)) for at in (made, backups) for name in entries(at) if name not in known)


found["killed"] = {}
STAGES = {"started": os.path.isdir, "copying": lambda folder: os.path.exists(os.path.join(folder, "copy.anki2")), "writing": is_written}
for stage, reached in STAGES.items():
    known = entries(backups)
    found["killed"][stage] = killed_when(reached)

# Years of backups: the ones Anki removes when it makes the next one itself, and the ones removed here.
small = os.path.join(root, "small.anki2")
Collection(small).close()
kept = {}
for who in ("anki", "worker"):
    old = os.path.join(root, who)
    os.mkdir(old)
    for days in range(1, 800, 3):
        at = datetime.datetime.now() - datetime.timedelta(days=days)
        with open(os.path.join(old, at.strftime("backup-%Y-%m-%d-12.00.00.colpkg")), "w") as file:
            file.write("old")
    before = set(entries(old))
    if who == "anki":
        col = Collection(small)
        col.create_backup(backup_folder=old, force=True, wait_for_completion=True)
        col.close()
    else:
        folder = os.path.join(root, "rotated")
        os.mkdir(folder)
        with subprocess.Popen([sys.executable, "-I", BACKUP, small, old, folder], stdin=subprocess.PIPE) as maker:
            assert maker.wait() == 0
        # By the process itself: the bridge can be killed while that one is ending.
        found["folder_after"] = os.path.exists(folder)
    left = set(entries(old))
    kept[who] = {"made": len(left - before), "old": sorted(left & before), "untouched": all(os.path.getsize(os.path.join(old, name)) for name in left)}
found["rotation"] = {
    "made": [kept["anki"]["made"], kept["worker"]["made"]],
    "removed": len(before) - len(kept["anki"]["old"]),
    "same": kept["anki"] == kept["worker"],
    "untouched": kept["worker"]["untouched"],
}
print(json.dumps(found))
