"""The one collection this process holds open, and the rules every write goes through.

The rules protect a person's review history on every device that syncs with the same server:

- before its first sync the worker writes nothing, so its first sync is never a choice between
  overwriting the server and throwing away what an agent wrote;
- the first write after the collection is opened makes a backup first;
- a write that would force a full sync (adding a field or a template, deleting a note type,
  changing a note's type) is undone at once and refused, because the next sync would then have
  to overwrite one side.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from typing import Any, TypeVar

from anki.collection import Collection

from . import backup
from .core import Fail

T = TypeVar("T")

COPY = "import shutil, sys\nfor at in range(1, len(sys.argv), 2):\n    shutil.copyfile(sys.argv[at], sys.argv[at + 1])"

PENDING_TABLES = ("notes", "cards", "revlog", "graves", "decks", "deck_config", "notetypes", "tags", "config")


class Store:
    def __init__(self) -> None:
        self.col: Collection | None = None
        self.folder = ""
        self.sync_configured = False
        self.backed_up = False
        self.backed_up_mod = 0

    # Opening and closing

    def open(self, folder: str, sync_configured: bool) -> dict[str, Any]:
        if self.col is not None and self.folder == folder:
            self.sync_configured = sync_configured
            return self.describe()
        self.close()
        os.makedirs(os.path.join(folder, "backups"), exist_ok=True)
        self.col = Collection(self.path_in(folder))
        # Copies a dry run or a backup left when the process died in the middle of one; only the worker's
        # own. After the collection is opened: until then another bridge may hold it, and be using them.
        shutil.rmtree(os.path.join(folder, ".scratch"), ignore_errors=True)
        backup.remove_unfinished(os.path.join(folder, "backups"))
        self.folder = folder
        self.sync_configured = sync_configured
        self.backed_up = False
        return self.describe()

    @staticmethod
    def path_in(folder: str) -> str:
        return os.path.join(folder, "collection.anki2")

    @property
    def path(self) -> str:
        return self.path_in(self.folder)

    @property
    def owed_marker(self) -> str:
        """Present while the server asks for a full sync a person has not decided yet; kept on disk
        so a restart does not forget it before the next sync finds it again."""
        return os.path.join(self.folder, "full-sync-owed")

    @property
    def full_sync_owed(self) -> bool:
        return os.path.exists(self.owed_marker)

    @property
    def owed_direction(self) -> str | None:
        """upload (the server holds no collection) or either, as the last sync found; None if none owed."""
        if not self.full_sync_owed:
            return None
        with open(self.owed_marker) as marker:
            return marker.read().strip() or "either"

    def owe_full_sync(self, direction: str | None) -> None:
        if direction is not None:
            with open(self.owed_marker, "w") as marker:
                marker.write(direction + "\n")
        elif self.full_sync_owed:
            os.remove(self.owed_marker)

    @property
    def backups(self) -> str:
        return os.path.join(self.folder, "backups")

    def close(self) -> None:
        if self.col is not None:
            self.col.close()
            self.col = None

    def need(self) -> Collection:
        if self.col is None:
            raise Fail("NotSetUp", setting="folder")
        return self.col

    def describe(self) -> dict[str, Any]:
        col = self.need()
        return {
            "notes": col.note_count(),
            "cards": col.card_count(),
            "last_sync": self.last_sync(),
            "schema_changed": bool(col.schema_changed()),
        }

    # What sync needs to know

    def last_sync(self) -> int:
        """When the collection last synced, in milliseconds; 0 if it never has."""
        return int(self.need().db.scalar("select ls from col") or 0)

    def pending(self) -> dict[str, int]:
        """Changes made here that the server does not have yet, per kind of record."""
        col = self.need()
        # An error here must not read as "nothing pending": that count authorises a download.
        return {table: int(col.db.scalar(f"select count() from {table} where usn = -1") or 0) for table in PENDING_TABLES}  # noqa: S608

    def may_read(self) -> int:
        """A collection that syncs is a placeholder until its first sync."""
        last = self.last_sync()
        if self.sync_configured and not last:
            raise Fail("NotSyncedYet")
        return last

    # Writes

    def may_write(self) -> None:
        """Refuses what no write can do now: before the first sync, and while a full sync is owed. A
        preview is refused the same, or a person would be asked about a change that then is."""
        col = self.need()
        self.may_read()
        owed = self.owed_direction
        if owed is not None or (self.sync_configured and col.schema_changed()):
            # A full sync is owed already: anything written now could reach the server only by
            # overwriting one side. Also while sync is switched off: it is still owed when it is on.
            raise Fail("FullSyncRequired", direction=owed or "either", pending=self.pending())

    def write(self, operation: str, run: Callable[[Collection], T]) -> T:
        self.may_write()
        col = self.need()
        if not self.backed_up:
            self.backup()
        schema_before = bool(col.schema_changed())
        try:
            result = run(col)
        except BaseException:
            # A write that failed after changing the schema is undone as well.
            if not schema_before and col.schema_changed():
                self.undo_schema_change(col)
            raise
        if not schema_before and col.schema_changed():
            undone = self.undo_schema_change(col)
            raise Fail("WouldForceFullSync", operation=operation, undone=undone)
        return result

    def no_full_sync(self, operation: str) -> None:
        """Refuses, in the change's preview, what Anki always makes a full sync: while the collection
        syncs, and with sync switched off since, as `write` does."""
        if self.sync_configured or not self.need().schema_changed():
            raise Fail("WouldForceFullSync", operation=operation, undone=True)

    def copy(self, path: str) -> Collection:
        """A copy of the collection, opened: for dry runs that must change something to count it.

        Its files are copied while nothing is written, since the bridge answers one request at a
        time, and by a process of its own: Anki holds a lock on the collection, which a process
        loses when it closes the file it opened to read it. SQL through Anki, such as `vacuum into`,
        would make it forget the last answer, so that it could not be taken back."""
        self.need()
        files = [part for end in ("", "-wal") if os.path.exists(self.path + end) for part in (self.path + end, path + end)]
        subprocess.run([sys.executable, "-I", "-S", "-c", COPY, *files], check=True, stdin=subprocess.DEVNULL, stdout=sys.stderr)  # noqa: S603
        return Collection(path)

    @staticmethod
    def undo_schema_change(col: Collection) -> bool:
        try:
            if col.undo_status().undo:
                col.undo()
        except Exception:  # noqa: BLE001 - reported as undone=false below
            return False
        return not col.schema_changed()

    def backup(self) -> bool:
        """A backup in Anki's own format and rotation; False when nothing changed since the last one."""
        mod = self.need().mod
        if self.backed_up and mod == self.backed_up_mod:
            return False
        backup.make(self.path, self.backups, os.path.join(self.folder, ".scratch"))
        self.backed_up, self.backed_up_mod = True, mod
        return True


STORE = Store()
