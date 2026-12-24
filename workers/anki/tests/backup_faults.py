"""What becomes of the old backups when the bridge goes, a second one comes, a file cannot be removed or
the backups are on another disk (run by tests/suites/backup-faults.ts). Prints one JSON object.

Each backup is made by a process of its own, split off from this one so that Anki's library is loaded
once; nothing here opens a collection before that."""

import errno
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import zipfile
from datetime import datetime

PYTHON, root = sys.argv[1:3]
KILLS = 150
sys.path.insert(0, os.path.join(PYTHON, "bridge"))

import anki.collection  # noqa: E402, F401
import backup  # noqa: E402

person = os.path.join(root, "person")
backups = os.path.join(person, "backups")
collection = os.path.join(person, "collection.anki2")
scratch = os.path.join(person, ".scratch", "backup-held")
BRIDGE = [sys.executable, "-I", os.path.join(PYTHON, "run.py")]
OPEN = json.dumps({"id": 1, "op": "configure", "args": {"folder": person}}) + "\n"
os.makedirs(backups)
MAKE = "import sys, anki.collection; anki.collection.Collection(sys.argv[1]).close()"
subprocess.run([sys.executable, "-I", "-c", MAKE, collection], check=True)

# Anki keeps every backup of today, so none of these may go. Of an hour that is not now, so that no
# backup made here has the name of one of them.
now = datetime.now()
OLD = {f"backup-{now:%Y-%m-%d}-{(now.hour + 12) % 24:02}.00.{at:02}.colpkg" for at in range(60)}


def plant():
    """Puts the backups back as they were: what was made goes, what was lost comes again."""
    there = set(os.listdir(backups))
    for name in there - OLD:
        path = os.path.join(backups, name)
        shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    for name in OLD - there:
        with open(os.path.join(backups, name), "w") as file:
            file.write("old")


def split_off(prepare=None):
    """A process that makes a backup, the end of the pipe it watches, and its folder."""
    shutil.rmtree(scratch, ignore_errors=True)
    os.makedirs(scratch)
    theirs, ours = os.pipe()
    pid = os.fork()
    if pid == 0:
        code = 1
        try:
            os.dup2(theirs, 0)
            os.close(theirs)
            # What Anki and the backup say of the faults made here is no news.
            os.dup2(os.open(os.devnull, os.O_WRONLY), 2)
            if prepare:
                prepare(ours)
            else:
                os.close(ours)
            backup.main(collection, backups, scratch)
            code = 0
        finally:
            os._exit(code)
    os.close(theirs)
    return pid, ours


def code_of(pid):
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])


def is_written(listdir=os.listdir):
    made = os.path.join(scratch, "backups")
    try:
        return any(name not in OLD and os.path.getsize(os.path.join(made, name)) for name in listdir(made))
    except FileNotFoundError:
        return False


def is_whole(name):
    path = os.path.join(backups, name)
    return zipfile.is_zipfile(path) and zipfile.ZipFile(path).testzip() is None


def left(pid):
    code = code_of(pid)
    names = set(os.listdir(backups))
    new = names - OLD
    return {
        "code": code,
        "half": sorted(name for name in new if name.endswith(".colpkg") and not is_whole(name)),
        "lost": len(OLD - names),
        "made": len([name for name in new if name.endswith(".colpkg") and is_whole(name)]),
        "unfinished": len([name for name in new if not name.endswith(".colpkg")]),
    }


found = {}

# The bridge goes when Anki has begun to write, a little later each time.
kills = {"half": 0, "left_behind": 0, "runs": 0, "runs_that_lost": 0, "unfinished": 0}
for at in range(KILLS):
    plant()
    pid, pipe = split_off()
    end = time.monotonic() + 20
    while not is_written() and os.path.exists(scratch):
        assert time.monotonic() < end, "Anki began no backup"
    late = time.monotonic() + at % 30 / 10000
    while time.monotonic() < late:
        pass
    os.close(pipe)
    was = left(pid)
    kills["runs"] += 1
    kills["runs_that_lost"] += was["lost"] > 0
    kills["half"] += len(was["half"])
    kills["unfinished"] += was["unfinished"]
    kills["left_behind"] += os.path.exists(scratch)
found["kills"] = kills


# The same at the worst moment, each time: the bridge goes while this folder is listed, and half of it is
# gone already.
def listed_half(ours):
    listdir, rmtree = os.listdir, shutil.rmtree
    made = os.path.join(scratch, "backups")
    is_half_gone = threading.Event()

    def empty(folder, **options):
        if threading.current_thread() is not threading.main_thread():
            for name in sorted(OLD)[::2]:
                os.remove(os.path.join(made, name))
            is_half_gone.set()
            # Time for the other thread to go on with what it listed.
            time.sleep(1)
        rmtree(folder, **options)

    def listing(folder):
        if folder == made and is_written():
            os.close(ours)
            is_half_gone.wait()
            os.listdir = listdir
        return listdir(folder)

    shutil.rmtree, os.listdir = empty, listing


plant()
pid, pipe = split_off(listed_half)
os.close(pipe)
found["listed_half"] = left(pid)


# A second bridge opens the folder at the same moment, while the first one holds the collection.
def second_bridge(_):
    listdir = os.listdir
    made = os.path.join(scratch, "backups")

    def listing(folder):
        if folder == made and is_written():
            os.listdir = listdir
            second = subprocess.run(BRIDGE, capture_output=True, check=True, input=OPEN, text=True)
            assert not json.loads(second.stdout.splitlines()[1])["ok"], "the collection was open to a second bridge"
        return listdir(folder)

    os.listdir = listing


plant()
with subprocess.Popen(BRIDGE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as first:
    first.stdin.write(OPEN)
    first.stdin.flush()
    first.stdout.readline()
    assert json.loads(first.stdout.readline())["ok"]
    pid, pipe = split_off(second_bridge)
    found["second_bridge"] = left(pid)
    os.close(pipe)

# Backups from years ago, of which Anki keeps the last one; one of the others cannot be removed, since
# it is a folder.
plant()
ancient = [f"backup-2001-01-01-12.00.{at:02}.colpkg" for at in range(5)]
os.mkdir(os.path.join(backups, ancient[2]))
for name in ancient:
    if name != ancient[2]:
        open(os.path.join(backups, name), "w").close()
pid, pipe = split_off()
code = code_of(pid)
os.close(pipe)
names = set(os.listdir(backups))
found["stuck"] = {
    "code": code,
    "lost": len(OLD - names),
    "made": len([name for name in names - OLD - set(ancient) if is_whole(name)]),
    "stays": sorted(names & set(ancient)) == [ancient[2], ancient[4]],
}


# The backups on another disk, where a file cannot be moved to but only copied.
def another_disk(_):
    move = os.replace

    def replace(source, target):
        if os.path.dirname(source) != os.path.dirname(target):
            raise OSError(errno.EXDEV, os.strerror(errno.EXDEV))
        move(source, target)

    os.replace = replace


def copies_half(then):
    def prepare(ours):
        another_disk(ours)
        copy = shutil.copyfile

        def copyfile(source, target):
            if os.path.dirname(target) != backups:
                return copy(source, target)
            with open(source, "rb") as whole, open(target, "wb") as half:
                half.write(whole.read(os.path.getsize(source) // 2))
            return then()

        shutil.copyfile = copyfile

    return prepare


def is_full():
    raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))


def is_killed():
    os.kill(os.getpid(), signal.SIGKILL)


found["another_disk"] = {}
CASES = {"copied": another_disk, "full": copies_half(is_full), "killed": copies_half(is_killed)}
for name, prepare in CASES.items():
    plant()
    pid, pipe = split_off(prepare)
    found["another_disk"][name] = left(pid)
    os.close(pipe)

# The bridge that opens the collection next removes what the killed one left, and nothing else.
subprocess.run(BRIDGE, check=True, input=OPEN, stdout=subprocess.DEVNULL, text=True)
found["opened_next"] = {"only_old": set(os.listdir(backups)) == OLD}
print(json.dumps(found))
