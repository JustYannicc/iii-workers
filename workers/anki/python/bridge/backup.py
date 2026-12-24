"""Anki's own backup, made by a process of its own from a copy of the collection.

Anki keeps every other program out of an open collection with a lock on its file. A process loses
its locks on a file as soon as it closes any handle to it (https://sqlite.org/howtocorrupt.html,
2.2), and Anki's backup opens the collection's file, reads it and closes it. Made by the process
that holds the collection, a backup would leave it open to others, who could then remove the
write-ahead log this process goes on writing to. So the file is opened by another process only: this
file, run as a program.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile


def make(collection: str, backups: str, scratch: str) -> None:
    """Writes a backup of an open collection to `backups` and rotates them, as Anki does. Nothing may
    write to the collection meanwhile. Raises when no backup was made."""
    os.makedirs(scratch, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="backup-", dir=scratch, ignore_cleanup_errors=True) as folder:
        # The answers' stream stays the bridge's own, and so do the requests on standard input.
        command = [sys.executable, "-I", os.path.abspath(__file__), os.path.realpath(collection), backups, folder]
        subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=sys.stderr)  # noqa: S603


def main(collection: str, backups: str, folder: str) -> None:
    import shutil

    import anki.lang
    from anki.collection import Collection

    copy = os.path.join(folder, "copy.anki2")
    # What was written last is in the write-ahead log until Anki moves it into the collection.
    for end in ("", "-wal"):
        if os.path.exists(collection + end):
            shutil.copyfile(collection + end, copy + end)
    # A backup holds a line for older versions of Anki, in this language.
    anki.lang.set_lang("en_US")
    col = Collection(copy)
    try:
        if not col.create_backup(backup_folder=backups, force=True, wait_for_completion=True):
            sys.exit("Anki made no backup")
    finally:
        col.close()


if __name__ == "__main__":
    main(*sys.argv[1:])
