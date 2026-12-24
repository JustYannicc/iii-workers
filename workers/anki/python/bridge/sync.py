"""Sync with the person's own Anki sync server, the way Anki's apps do, never overwriting a side.

A normal sync merges both ways and is always safe. A full sync replaces one side with the other:
- the worker downloads only when it has nothing the server lacks (its first sync, or a full sync
  the server asks for while nothing is pending here), and only after a backup;
- it uploads only when asked to (`full-upload`) and only to a server that holds no collection;
- anything else stops syncing and says why, until a person decides.
"""

from __future__ import annotations

import time
from typing import Any
from urllib.parse import urlparse

from anki.errors import NetworkError, SyncError, SyncErrorKind
from anki.sync_pb2 import SyncAuth, SyncCollectionResponse, SyncStatusResponse

from .core import Fail, iso, not_approved, plain
from .store import STORE

Required = SyncCollectionResponse.ChangesRequired

REFUSED_HOSTS = ("ankiweb.net",)
# Media goes on syncing in Anki's backend after this; sync.status reports it. Waiting longer would
# hold every other request, since the bridge answers one at a time.
MEDIA_WAIT_SECONDS = 10


class Account:
    def __init__(self) -> None:
        self.endpoint = ""
        self.username = ""
        self.password = ""
        self.problem: str | None = None
        self.wanted = False
        self.auth: SyncAuth | None = None
        self.last: dict[str, Any] | None = None

    def configure(self, wanted: bool, endpoint: str, username: str, password: str, problem: str | None) -> None:
        if (endpoint, username, password) != (self.endpoint, self.username, self.password):
            self.auth = None
        self.wanted = wanted
        self.endpoint, self.username, self.password = endpoint, username, password
        self.problem = problem

    @property
    def configured(self) -> bool:
        """Whether this collection syncs: an account is named, even one that cannot be read now."""
        return self.wanted


ACCOUNT = Account()


def refuse_ankiweb(endpoint: str) -> None:
    host = (urlparse(endpoint).hostname or "").lower()
    if any(host == each or host.endswith("." + each) for each in REFUSED_HOSTS):
        raise Fail(
            "NotOffered",
            reason="AnkiWeb allows only Anki's own apps to sync; point the worker at your own Anki sync server",
        )


def login() -> SyncAuth:
    if not ACCOUNT.configured:
        raise Fail("NotSetUp", setting="ANKI_ACCOUNT (no sync account is named)")
    if ACCOUNT.problem is not None:
        raise Fail("NotSetUp", setting=ACCOUNT.problem)
    refuse_ankiweb(ACCOUNT.endpoint)
    if ACCOUNT.auth is None:
        col = STORE.need()
        try:
            ACCOUNT.auth = col.sync_login(ACCOUNT.username, ACCOUNT.password, ACCOUNT.endpoint)
        except SyncError as error:
            raise failed(error) from error
        except NetworkError as error:
            raise Fail("SyncFailed", reason="the sync server could not be reached", auth=False) from error
    return ACCOUNT.auth


def failed(error: Exception) -> Fail:
    auth = isinstance(error, SyncError) and error.kind == SyncErrorKind.AUTH
    if auth:
        ACCOUNT.auth = None
        return Fail("SyncFailed", reason="the sync server refused the username or password", auth=True)
    if isinstance(error, NetworkError):
        return Fail("SyncFailed", reason="the sync server could not be reached", auth=False)
    return Fail("SyncFailed", reason=plain(str(error).splitlines()[0][:300]), auth=False)


# What a person makes. Collection settings (config) are left out: a new collection has some.
MADE = ("notes", "cards", "revlog", "graves", "decks", "deck_config", "notetypes", "tags")


def holds_nothing() -> bool:
    """Nothing a person made is here: no notes, cards or reviews, and no deck, preset, note type or
    tag waiting to be sent. Taking the server's copy then cannot lose anything."""
    col = STORE.need()
    pending = STORE.pending()
    return (
        col.note_count() == 0
        and col.card_count() == 0
        and not col.db.scalar("select count() from revlog")
        and all(pending[table] == 0 for table in MADE)
    )


def nothing_pending() -> bool:
    """Nothing changed here since the last sync, by Anki's own records."""
    last = STORE.last_sync()
    return last > 0 and sum(STORE.pending().values()) == 0 and STORE.need().mod <= last


def full(upload: bool, auth: SyncAuth, server_usn: int | None) -> None:
    STORE.backup()
    col = STORE.need()
    col.close_for_full_sync()
    try:
        col.full_upload_or_download(auth=auth, server_usn=server_usn, upload=upload)
    except (SyncError, NetworkError) as error:
        raise failed(error) from error
    finally:
        col.reopen(after_full_sync=True)
    # A downloaded collection is a different collection: back it up before its first write too.
    STORE.backed_up = False
    STORE.owe_full_sync(None)


def media(auth: SyncAuth) -> str:
    col = STORE.need()
    col.sync_media(auth)
    deadline = time.monotonic() + MEDIA_WAIT_SECONDS
    while time.monotonic() < deadline:
        status = col.media_sync_status()
        if not status.active:
            return "done"
        time.sleep(0.2)
    return "running"


def probe(auth: SyncAuth) -> Any:
    """A normal sync, which Anki makes whenever it can, or the full sync it would need instead."""
    try:
        out = STORE.need().sync_collection(auth, False)
    except (SyncError, NetworkError) as error:
        raise failed(error) from error
    if out.new_endpoint:
        auth.endpoint = out.new_endpoint
    return out


def sync(args: dict[str, Any]) -> dict[str, Any]:
    auth = login()
    col = STORE.need()
    pending = STORE.pending()
    modified_before = col.mod
    out = probe(auth)
    required = out.required
    full_sync = None
    if required in (Required.FULL_DOWNLOAD, Required.FULL_SYNC):
        # Taking the server's copy only when nothing here would be lost; otherwise a person decides,
        # and nothing more is written here until they have.
        if not (holds_nothing() or nothing_pending()):
            STORE.owe_full_sync("either")
            raise Fail("FullSyncRequired", direction="either", pending=pending)
        full(False, auth, out.server_media_usn)
        full_sync = "download"
    elif required == Required.FULL_UPLOAD:
        STORE.owe_full_sync("upload")
        raise Fail("FullSyncRequired", direction="upload", pending=pending)
    elif STORE.last_sync() == 0 and holds_nothing():
        # A new worker and a new server: both empty, so Anki syncs nothing and marks nothing. Taking
        # the server's empty copy loses nothing and makes this collection the server's.
        full(False, auth, out.server_media_usn)
        full_sync = "download"
    STORE.owe_full_sync(None)
    media_state = media(auth) if args.get("media", True) else "skipped"
    col = STORE.need()
    result = {
        "full_sync": full_sync,
        # A download sends nothing: what was pending here was taken back by the server's copy.
        "sent": {table: 0 for table in pending} if full_sync else pending,
        "received": col.mod != modified_before or full_sync is not None,
        "media": media_state,
        "server_message": out.server_message or None,
        "at": iso(time.time()),
    }
    ACCOUNT.last = result
    return result


def status(_: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    server = None
    if ACCOUNT.configured:
        try:
            answer = col.sync_status(login())
            server = SyncStatusResponse.Required.Name(answer.required).lower()
        except Fail as failure:
            server = f"unknown: {failure.fields.get('reason') or failure.tag}"
        except (SyncError, NetworkError) as error:
            server = f"unknown: {failed(error).fields['reason']}"
    last = STORE.last_sync()
    try:
        media_active = bool(col.media_sync_status().active)
    except Exception:  # noqa: BLE001 - a media sync that failed says so on the next sync
        media_active = False
    return {
        "configured": ACCOUNT.configured,
        "media_syncing": media_active,
        "endpoint": ACCOUNT.endpoint or None,
        "last_sync": iso(last / 1000) if last else None,
        "pending": STORE.pending(),
        "server": server,
        "last_result": ACCOUNT.last,
    }


NO_FULL_SYNC = "no full sync is needed: the collection synced normally"


NOT_OWED = "no full sync is owed: call anki::sync, which says when the server asks for one"
EMPTY_SERVER = "the server holds no collection; downloading would leave this one empty"


def note(out: Any) -> None:
    """Keeps the marker in step with what a check of the server found."""
    if out.required == Required.FULL_UPLOAD:
        STORE.owe_full_sync("upload")
    elif out.required in (Required.FULL_DOWNLOAD, Required.FULL_SYNC):
        STORE.owe_full_sync("either")
    else:
        STORE.owe_full_sync(None)


def full_download_preview(_: dict[str, Any]) -> dict[str, Any]:
    """What taking the server's copy would lose here, from what the last sync found (Anki's status
    check cannot see a full sync coming). It changes nothing."""
    login()
    col = STORE.need()
    if STORE.owed_direction == "upload":
        raise Fail("NotOffered", reason=EMPTY_SERVER)
    if STORE.owed_direction != "either":
        raise Fail("NotOffered", reason=NOT_OWED)
    last = STORE.last_sync()
    return {"would_discard": STORE.pending(), "notes": col.note_count(), "last_sync": iso(last / 1000) if last else None}


def full_download(args: dict[str, Any]) -> dict[str, Any]:
    """Takes the server's copy when the server asks for a full sync, losing only what the person
    read about; it syncs normally instead when it can, and never takes an empty server's copy."""
    auth = login()
    STORE.need()
    pending = STORE.pending()
    if pending != args.get("discards_now"):
        raise not_approved("changes")
    out = probe(auth)
    note(out)
    if out.required == Required.FULL_UPLOAD:
        raise Fail("NotOffered", reason=EMPTY_SERVER)
    if out.required not in (Required.FULL_DOWNLOAD, Required.FULL_SYNC):
        raise Fail("NotOffered", reason=NO_FULL_SYNC)
    full(False, auth, out.server_media_usn)
    return {"discarded": pending, "notes": STORE.need().note_count()}


def full_upload(args: dict[str, Any]) -> dict[str, Any]:
    """Sends this copy to a server that holds none. The dry run changes nothing: it reports what the
    last sync found; the real run checks again that the server is empty."""
    auth = login()
    col = STORE.need()
    if args.get("dry_run", True):
        if STORE.owed_direction != "upload":
            raise Fail("NotOffered", reason=NOT_OWED if STORE.owed_direction is None else "the server already holds a collection; uploading would overwrite it and every device's history")
        return {"dry_run": True, "notes": col.note_count(), "cards": col.card_count()}
    out = probe(auth)
    note(out)
    if out.required in (Required.FULL_DOWNLOAD, Required.FULL_SYNC):
        raise Fail(
            "NotOffered",
            reason="the server already holds a collection; uploading would overwrite it and every device's history",
        )
    if out.required != Required.FULL_UPLOAD:
        raise Fail("NotOffered", reason=NO_FULL_SYNC)
    full(True, auth, None)
    return {"dry_run": False, "notes": STORE.need().note_count(), "cards": STORE.need().card_count()}
