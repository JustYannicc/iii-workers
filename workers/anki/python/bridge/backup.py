"""Anki's own backup, made by a process of its own from a copy of the collection.

Anki keeps every other program out of an open collection with a lock on its file. A process loses
its locks on a file as soon as it closes any handle to it (https://sqlite.org/howtocorrupt.html,
2.2), and Anki's backup opens the collection's file, reads it and closes it. Made by the process
that holds the collection, a backup would leave it open to others, who could then remove the
write-ahead log this process goes on writing to. So the file is opened by another process only: this
file, run as a program.

That process ends with the one that started it, which holds the other end of its standard input: when
the bridge is gone, a new one may open the collection, and nobody waits for this backup any more. All
it makes is in one folder until the backup is whole, so nothing half made is ever among the backups.
"""

from __future__ import annotations

import contextlib
import errno
import glob
import os
import select
import shutil
import subprocess
import sys
import tempfile
import threading
import time

# What a backup's name ends with while it is copied to another disk: no backup to Anki or the worker.
UNFINISHED = ".unfinished"


def remove_unfinished(backups: str) -> None:
    """Removes what a process that was killed left of a backup it copied to another disk."""
    for path in glob.glob(os.path.join(glob.escape(backups), "backup-*.colpkg" + UNFINISHED)):
        with contextlib.suppress(OSError):
            os.remove(path)


def make(collection: str, backups: str, scratch: str) -> None:
    """Writes a backup of an open collection to `backups` and rotates them, as Anki does. Nothing may
    write to the collection meanwhile. Raises when no backup was made."""
    os.makedirs(scratch, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="backup-", dir=scratch, ignore_cleanup_errors=True) as folder:
        command = [sys.executable, "-I", os.path.abspath(__file__), os.path.realpath(collection), backups, folder]
        # The answers' stream stays the bridge's own. Nothing is sent on the pipe: it closes with this process.
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=sys.stderr) as maker:  # noqa: S603
            code = maker.wait()
        if code != 0:
            raise subprocess.CalledProcessError(code, command)


class Bridge(threading.Thread):
    """Waits for the end of the process that started this one, then removes `folder` and ends this one."""

    def __init__(self, folder: str) -> None:
        super().__init__(daemon=True)
        self.folder = folder

    @staticmethod
    def is_gone() -> bool:
        """Asked of the pipe itself, on which nothing is ever sent: this thread may not have run yet."""
        return bool(select.select([0], [], [], 0)[0])

    def run(self) -> None:
        while os.read(0, 1024):
            pass
        # Anki may be writing a file into it, so once may not be enough; what stays all the same is
        # removed when the collection is opened next.
        for _ in range(100):
            shutil.rmtree(self.folder, ignore_errors=True)
            if not os.path.exists(self.folder):
                break
            time.sleep(0.01)
        os._exit(1)


def main(collection: str, backups: str, folder: str) -> None:
    bridge = Bridge(folder)
    bridge.start()
    try:
        copy_and_back_up(collection, backups, folder)
    finally:
        # What failed because the folder was removed must not end this process before all of it is.
        if bridge.is_gone():
            bridge.join()
        # Nobody may be left to remove it: the bridge can go while this process is ending.
        shutil.rmtree(folder, ignore_errors=True)


def copy_and_back_up(collection: str, backups: str, folder: str) -> None:
    import anki.lang
    from anki.collection import Collection

    copy = os.path.join(folder, "copy.anki2")
    # What was written last is in the write-ahead log until Anki moves it into the collection.
    for end in ("", "-wal"):
        if os.path.exists(collection + end):
            shutil.copyfile(collection + end, copy + end)
    # Anki writes a backup under its final name and goes by the names alone to choose which old ones to
    # remove. So it does both in a folder with the same names, and what it did is done to the backups.
    before = {name for name in os.listdir(backups) if name.endswith(".colpkg")}
    made = os.path.join(folder, "backups")
    os.mkdir(made)
    for name in before:
        open(os.path.join(made, name), "w").close()
    # A backup holds a line for older versions of Anki, in this language.
    anki.lang.set_lang("en_US")
    col = Collection(copy)
    try:
        if not col.create_backup(backup_folder=made, force=True, wait_for_completion=True):
            sys.exit("Anki made no backup")
    finally:
        col.close()
    after = set(os.listdir(made))
    # When the bridge is gone, this folder is being emptied, by the thread or by a new bridge: what is
    # missing in it then is not what Anki removed.
    if Bridge.is_gone():
        sys.exit("the bridge is gone")
    for name in after:
        # A backup made twice in one second has the name of the one before.
        if name not in before or os.path.getsize(os.path.join(made, name)):
            put(os.path.join(made, name), os.path.join(backups, name))
    for name in before - after:
        # As in Anki, one that cannot be removed stays: the new backup is there.
        try:
            os.remove(os.path.join(backups, name))
        except OSError as error:
            print(f"an old backup could not be removed: {error.strerror}", file=sys.stderr)


def put(made: str, backup: str) -> None:
    """Moves a whole backup to its place, where it is never seen half, also on another disk."""
    try:
        os.replace(made, backup)
        return
    except OSError as error:
        if error.errno != errno.EXDEV:
            raise
    try:
        shutil.copyfile(made, backup + UNFINISHED)
        os.replace(backup + UNFINISHED, backup)
    finally:
        with contextlib.suppress(OSError):
            os.remove(backup + UNFINISHED)


if __name__ == "__main__":
    main(*sys.argv[1:])
