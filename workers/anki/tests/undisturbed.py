"""Whether what says it changes nothing leaves the collection as it was, asked of the bridge itself
(run by tests/suites/undisturbed.ts). For each such operation: the last answer can still be taken
back after it, the collection's own time of change moves only with the write that follows, the bridge
says that nothing was written, and other processes stay kept out. Prints a JSON object by operation."""

import json
import os
import subprocess
import sys
import time

sys.path.insert(0, sys.argv[1])

import anki.lang  # noqa: E402
from bridge.main import OPS, PROTOCOL, handle  # noqa: E402
from bridge.store import STORE  # noqa: E402

anki.lang.set_lang("en_US")
folder = sys.argv[2]


def must(op, **args):
    # Anki keeps the time of a change in milliseconds: the next one falls in another.
    while STORE.col is not None and time.time() * 1000 < STORE.col.mod + 1:
        pass
    answer = handle({"id": 1, "op": op, "args": args})
    assert answer["ok"], (op, answer)
    return answer


must("configure", folder=folder)
must("decks.create", name="Below::One")
must("note-types.create", name="Three", copy_of="Basic", fields=["Front", "Back", "Source"])
spec = {"deck": "Default", "tags": ["lang", "lang::es"]}
ids = [must("notes.add", note_type="Basic", fields={"Front": f"word {at}"}, **spec)["result"]["id"] for at in range(120)]
# Three months of reviews for forty of them, enough for FSRS to fit its parameters to.
for at, note in enumerate(ids[:40]):
    card = STORE.col.get_note(note).card_ids()[0]
    for days, after in ((90, 2), (80, 5), (65, 12), (40, 30), (9, 60)):
        moment = int(time.time() * 1000) - days * 86400000 + at
        rating = 1 if (at + days) % 7 == 0 else 3
        STORE.col.db.execute("insert into revlog values (?,?,?,?,?,?,?,?,?)", moment, card, -1, rating, after, 1, 2500, 1000, int(days != 90))
    STORE.col.db.execute("update cards set type = 2, queue = 2, due = 5, ivl = 60, factor = 2500, reps = 5 where id = ?", card)
must("media.add", filename="held.txt", data="aGVsZA==")
# One card with a memory from another device and only a manual reschedule here: switching FSRS on
# cannot be taken back for it, so fsrs.set tries it on a copy and refuses.
card = STORE.col.get_note(ids[40]).card_ids()[0]
STORE.col.db.execute("insert into revlog values (?,?,?,?,?,?,?,?,?)", int(time.time() * 1000) - 86400000, card, -1, 0, 30, 20, 2500, 0, 4)
elsewhere = json.dumps({"s": 55.5, "d": 4.4, "dr": 0.9})
STORE.col.db.execute("update cards set type = 2, queue = 2, due = 5, ivl = 30, factor = 2500, reps = 4, data = ? where id = ?", elsewhere, card)

of = {"ids": ids[-2:]}
package = must("export", deck="Default")["result"]["data"]
QUIET = {
    "cards.forget.preview": {"query": "deck:Default"},
    "cards.reschedule.preview": {"query": "deck:Default"},
    "decks.delete.preview": {"deck": "Below"},
    "fsrs.optimize.preview": {"deck": "Default"},
    "fsrs.set": {"enabled": True},
    "fsrs.switch.preview": {"enabled": True},
    "import": {"data": package, "format": "apkg"},
    "media.delete.preview": {"filenames": ["held.txt"]},
    "note-types.delete.preview": {"note_type": "Three"},
    "notes.change-type.preview": {**of, "note_type": "Three"},
    "notes.delete.preview": of,
    "notes.find-replace.preview": {**of, "search": "word", "replacement": "other"},
    "sync.full-download.preview": {},
    "tags.remove.preview": {**of, "tags": ["lang"]},
    "tags.rename": {"from": "lang", "to": "language"},
}
assert {op for op in OPS if op.endswith(".preview")} <= set(QUIET), "a preview is missing here"


def changed():
    return STORE.col.db.scalar("select mod from col"), STORE.col.mod


def is_locked():
    """Whether another process is kept out, as Anki does until its own backup lets go of the lock."""
    reads = "import sqlite3, sys; sqlite3.connect(sys.argv[1], timeout=0).execute('select mod from col').fetchone()"
    ran = subprocess.run([sys.executable, "-I", "-c", reads, STORE.path], capture_output=True, text=True)
    return "locked" in ran.stderr


def answer():
    card = must("review.next", deck="Default")["result"]["card"]
    must("review.answer", card_id=card["id"], rating="good")
    return card["id"]


found = {}
for op, args in QUIET.items():
    card = answer()
    before = changed()
    quiet = handle({"id": 1, "op": op, "args": args})
    after = changed()
    undone = handle({"id": 1, "op": "review.undo", "args": {"card_id": card}})
    # The same again, with an ordinary write after it, and closed.
    answer()
    quiet_again = handle({"id": 1, "op": op, "args": args})
    write = must("tags.add", ids=ids[:1], tags=[op.replace(".", "-")], dry_run=False)
    written = changed()
    STORE.close()
    must("configure", folder=folder)
    reopened = changed()
    # Opened, and nothing written yet.
    handle({"id": 1, "op": op, "args": args})
    found[op] = {
        "closed_as_written": reopened == written,
        "left_nothing": not os.path.exists(os.path.join(folder, ".scratch")) or not os.listdir(os.path.join(folder, ".scratch")),
        "locked": is_locked(),
        "answered": quiet["ok"] and quiet_again["ok"],
        "undone": undone["ok"],
        "unchanged": after == before,
        "write_wrote": write["wrote"] and written != after,
        "wrote": quiet["wrote"] or quiet_again["wrote"],
    }
# A collection that synced once, with sync switched off since: the two changes that force a full sync
# are refused in their previews already, as the changes themselves are. fsrs.set asks first.
STORE.col.db.execute("update col set ls = scm + 1")
STORE.close()
must("configure", folder=folder)
refused = {}
for op in ("fsrs.set", "note-types.delete.preview", "notes.change-type.preview"):
    refused[op] = handle({"id": 1, "op": op, "args": QUIET[op]}).get("failure", {}).get("_tag")
# A full sync is owed, sync still switched off: a preview is refused as the change itself is.
STORE.owe_full_sync("either")
owed = {op: handle({"id": 1, "op": op, "args": args}).get("failure", {}).get("_tag") for op, args in QUIET.items() if op.endswith(".preview")}
STORE.close()
# The bridge keeps standard output for its own answers.
PROTOCOL.write(json.dumps({"found": found, "owed": owed, "refused": refused}) + "\n")
PROTOCOL.flush()
