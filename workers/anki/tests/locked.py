"""Whether the collection stays the bridge's alone while it is open, and whether what it wrote is
there after it is killed, asked of the bridge as the worker runs it (run by tests/suites/locked.ts).
Prints one JSON object."""

import json
import os
import signal
import subprocess
import sys

import anki.collection  # noqa: F401
import anki.lang
from anki._backend import RustBackend
from anki.collection import Collection

anki.lang.set_lang("en_US")
RUN, root = sys.argv[1:3]
folder = os.path.join(root, "person")
path = os.path.join(folder, "collection.anki2")

# Another program: it opens the collection, writes to it and closes it, which also removes the
# write-ahead log when nobody else holds the collection.
OTHER = """
import sqlite3, sys
other = sqlite3.connect(sys.argv[1], timeout=0)
try:
    other.execute("create table if not exists another_program (at)")
    other.commit()
    print("wrote")
except sqlite3.OperationalError as error:
    print(error)
other.close()
"""


def another_program():
    ran = subprocess.run([sys.executable, "-I", "-c", OTHER, path], capture_output=True, check=True, text=True)
    return ran.stdout.strip()


class Bridge:
    def __init__(self):
        self.process = subprocess.Popen([sys.executable, "-I", RUN], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.process.stdout.readline()
        self.must("configure", folder=folder)

    def must(self, op, **args):
        self.process.stdin.write(json.dumps({"id": 1, "op": op, "args": args}) + "\n")
        self.process.stdin.flush()
        answer = json.loads(self.process.stdout.readline())
        assert answer["ok"], (op, answer)
        return answer["result"]

    def add(self, name, count):
        notes = [{"deck": "Default", "fields": {"Front": f"{name} {at}"}, "note_type": "Basic"} for at in range(count)]
        self.must("notes.add-many", dry_run=False, notes=notes)

    def kill(self):
        self.process.send_signal(signal.SIGKILL)
        self.process.wait()

    def close(self):
        self.process.stdin.close()
        self.process.wait()


def notes_in(backup, name):
    """How many notes a backup holds, restored into a new collection the way Anki restores one."""
    into = os.path.join(root, name)
    os.makedirs(into)
    restored = os.path.join(into, "collection.anki2")
    RustBackend().import_collection_package(
        col_path=restored,
        backup_path=os.path.join(folder, "backups", backup),
        media_folder=os.path.join(into, "collection.media"),
        media_db=os.path.join(into, "collection.media.db2"),
    )
    col = Collection(restored)
    count = col.note_count()
    col.close()
    return count


found = {}
first = Bridge()
found["opened"] = another_program()
first.add("before", 3)
found["first_write"] = another_program()
found["backups_after_first_write"] = len(first.must("backups.list")["backups"])
first.add("after", 25)
first.kill()

second = Bridge()
found["notes_after_kill"] = second.must("notes.find", query="deck:*")["total"]
# The backup before this write holds what was written before the kill, which was still in the log.
second.add("again", 1)
found["first_write_after_kill"] = another_program()
backups = second.must("backups.list")["backups"]
found["notes_in_backup"] = notes_in(backups[0]["name"], "restored")
made = second.must("backups.create")
found["asked_for"] = {"created": made["created"], "other": another_program()}
found["asked_again"] = second.must("backups.create")["created"]
scratch = os.path.join(folder, ".scratch")
found["left_behind"] = os.listdir(scratch) if os.path.exists(scratch) else []

# Everything else that reads or writes files beside the collection.
note = second.must("notes.find", query="deck:*")["notes"][0]["id"]
package = second.must("export", deck="Default")["data"]
second.must("media.add", filename="held.txt", data="aGVsZA==")
OTHERS = {
    "export": {"deck": "Default", "format": "csv"},
    "import": {"data": package, "dry_run": False, "format": "apkg"},
    "import dry run": {"data": package, "format": "apkg"},
    "media.check": {},
    "media.get": {"filename": "held.txt"},
    "media.size": {"filename": "held.txt"},
    "notes.find-replace dry run": {"ids": [note], "replacement": "b", "search": "a"},
    "stats": {},
}
found["others"] = {}
for name, args in OTHERS.items():
    second.must(name.split(" ")[0], **args)
    found["others"][name] = another_program()
second.close()
print(json.dumps(found))
