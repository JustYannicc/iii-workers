#!/usr/bin/env python3
"""Read the private, bounded operator snapshot from a managed Pools task."""
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from typing import Any

MAX_SAFE_INTEGER = 9_007_199_254_740_991
MAX_BYTES = 131_072
SNAPSHOT_MAX_AGE_MS = 30_000
INVENTORY_MAX_AGE_MS = 120_000
WRITER_UID = 10002

FAULT_CODES = frozenset("admission_unknown admission_deadline retry_unknown retry_deadline settlement_failed settlement_deadline freshness_expired renewal_unconfirmed lease_lost writer_defect".split())
INVENTORY_CODES = frozenset("scheduled_inventory_available scheduled_inventory_unavailable scheduled_inventory_skipped".split())
LEGACY_OCCURRENCE_CODES = frozenset("tracking_refused_progress tracking_refused_ranges tracking_refused_admissions tracking_refused_losses usage_coverage_gap tool_week_conflict drain_abandon_failed".split())
SAMPLING_CODES = frozenset("sampling_off sampling_snapshot_only sampling_expected sampling_mode_unconfirmed".split())
SAMPLER_LIFECYCLE_CODES = frozenset("sampler_starting sampler_started sampler_restarted sampler_waiting sampler_sampling sampler_spawn_failed sampler_thread_stopped".split())
SAMPLER_TICK_CODES = frozenset("snapshot_not_ready snapshot_disabled_or_unavailable inventory_unavailable capture_unconfirmed recorded".split())
POLICY_CODES = frozenset("quota_policy_permission_denied quota_policy_authorized".split())
DECLARATION_CODES = frozenset("current expires_soon expired not_yet_valid invalid".split())
RECONCILIATION_GROUPS = tuple(frozenset((code,)) for code in "reconciliation_required_codex reconciliation_required_claude reconciliation_required_gemini_api".split())
SAMPLER_OCCURRENCE_CODES = frozenset("sampler_startup_timeout sampler_tick_timeout sampler_capture_timeout renewal_too_short database_unavailable database_mismatch schema_invalid history_unavailable lease_short".split())
STATE_GROUPS = (
    INVENTORY_CODES,
    SAMPLING_CODES,
    *RECONCILIATION_GROUPS,
    SAMPLER_LIFECYCLE_CODES,
    SAMPLER_TICK_CODES,
    POLICY_CODES,
    DECLARATION_CODES,
)
STATE_CODES = frozenset().union(*STATE_GROUPS)
OCCURRENCE_CODES = LEGACY_OCCURRENCE_CODES | SAMPLER_OCCURRENCE_CODES
ROW_CODES = STATE_CODES | OCCURRENCE_CODES
TOP_FIELDS = frozenset("version source runSequence launchOrdinal generation startedAt checkedAt sequence firstFault stopRequested rows".split())
ROW_FIELDS = frozenset("code lastAt observedAt count current".split())


class InvalidSnapshot(ValueError):
    """The file is unreadable as the closed public format."""


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise InvalidSnapshot()
        result[key] = value
    return result


def _reject_constant(_value):
    raise InvalidSnapshot()


def _safe_integer(value, *, minimum=1):
    return type(value) is int and minimum <= value <= MAX_SAFE_INTEGER


def decode_snapshot(data: bytes) -> dict[str, Any]:
    try:
        value = json.loads(
            data.decode("utf-8", errors="strict"),
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, InvalidSnapshot, RecursionError):
        raise InvalidSnapshot() from None

    if type(value) is not dict or value.keys() - {"freshnessDeadlineAt"} != TOP_FIELDS:
        raise InvalidSnapshot()
    if type(value["version"]) is not int or value["version"] != 1:
        raise InvalidSnapshot()
    if value["source"] != "writer" or type(value["source"]) is not str:
        raise InvalidSnapshot()
    checked_at = value["checkedAt"]
    started_at = value["startedAt"]
    sequence = value["sequence"]
    if not all(_safe_integer(item) for item in (started_at, checked_at, sequence)):
        raise InvalidSnapshot()
    if started_at > checked_at:
        raise InvalidSnapshot()

    run_sequence = value["runSequence"]
    launch_ordinal = value["launchOrdinal"]
    if run_sequence is None and launch_ordinal is None:
        pass
    elif not (
        _safe_integer(run_sequence)
        and _safe_integer(launch_ordinal, minimum=0)
    ):
        raise InvalidSnapshot()

    generation = value["generation"]
    if generation is not None and not _safe_integer(generation):
        raise InvalidSnapshot()
    if type(value["stopRequested"]) is not bool:
        raise InvalidSnapshot()

    deadline = value.get("freshnessDeadlineAt")
    if not _safe_integer(deadline) or deadline < started_at:
        deadline = None

    first_fault = value["firstFault"]
    if first_fault is not None:
        if type(first_fault) is not dict or set(first_fault) != {"code", "at"}:
            raise InvalidSnapshot()
        if type(first_fault["code"]) is not str or first_fault["code"] not in FAULT_CODES:
            raise InvalidSnapshot()
        if not _safe_integer(first_fault["at"]) or not started_at <= first_fault["at"] <= checked_at:
            raise InvalidSnapshot()

    rows = value["rows"]
    if type(rows) is not list or len(rows) > len(ROW_CODES):
        raise InvalidSnapshot()
    found = set()
    output_rows = []
    for row in rows:
        if type(row) is not dict or set(row) != ROW_FIELDS:
            raise InvalidSnapshot()
        code = row["code"]
        if type(code) is not str or code not in ROW_CODES or code in found:
            raise InvalidSnapshot()
        found.add(code)
        last_at = row["lastAt"]
        observed_at = row["observedAt"]
        count = row["count"]
        current = row["current"]
        if not all(_safe_integer(item) for item in (last_at, observed_at, count)):
            raise InvalidSnapshot()
        if not started_at <= last_at <= observed_at <= checked_at or type(current) is not bool:
            raise InvalidSnapshot()
        if code in OCCURRENCE_CODES and (current or last_at != observed_at):
            raise InvalidSnapshot()
        output_rows.append({key: row[key] for key in ("code", "lastAt", "observedAt", "count", "current")})
    for group in STATE_GROUPS:
        history = [row for row in output_rows if row["code"] in group]
        if not history:
            continue
        active = [row for row in history if row["current"]]
        if len(active) != 1 or any(
            row["observedAt"] > active[0]["lastAt"] for row in history if not row["current"]
        ):
            raise InvalidSnapshot()
    output_rows.sort(key=lambda row: row["code"])
    return {
        "version": 1,
        "source": "writer",
        "runSequence": run_sequence,
        "launchOrdinal": launch_ordinal,
        "generation": generation,
        "startedAt": started_at,
        "checkedAt": checked_at,
        "sequence": sequence,
        "firstFault": first_fault,
        "freshnessDeadlineAt": deadline,
        "stopRequested": value["stopRequested"],
        "rows": output_rows,
    }


def _read_private(health_directory, name, expected_uid):
    path = Path(health_directory)
    if not path.is_absolute():
        raise InvalidSnapshot()
    parts = path.parts[1:]
    if not parts or any(part in ("", ".", "..") for part in parts):
        raise InvalidSnapshot()
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    directory_flags = flags | getattr(os, "O_DIRECTORY", 0)
    directory_fd = os.open("/", directory_flags)
    try:
        for part in parts:
            next_fd = os.open(part, directory_flags, dir_fd=directory_fd)
            os.close(directory_fd)
            directory_fd = next_fd
        directory_stat = os.fstat(directory_fd)
        if (
            not stat.S_ISDIR(directory_stat.st_mode)
            or directory_stat.st_uid != expected_uid
            or stat.S_IMODE(directory_stat.st_mode) != 0o700
        ):
            raise InvalidSnapshot()
        try:
            file_fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=directory_fd)
        except FileNotFoundError:
            if name == "stop.json":
                return None
            raise
        try:
            before = os.fstat(file_fd)
            if (
                not stat.S_ISREG(before.st_mode)
                or before.st_uid != expected_uid
                or stat.S_IMODE(before.st_mode) != 0o600
                or before.st_nlink != 1
                or before.st_size < 1
                or before.st_size > MAX_BYTES
            ):
                raise InvalidSnapshot()
            chunks = []
            remaining = MAX_BYTES + 1
            while remaining:
                chunk = os.read(file_fd, min(remaining, 16_384))
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            data = b"".join(chunks)
            after = os.fstat(file_fd)
            if (
                len(data) > MAX_BYTES
                or len(data) != before.st_size
                or before.st_dev != after.st_dev
                or before.st_ino != after.st_ino
                or after.st_size != before.st_size
            ):
                raise InvalidSnapshot()
            return data
        finally:
            os.close(file_fd)
    finally:
        os.close(directory_fd)


def read_private_snapshot(health_directory, *, expected_uid=WRITER_UID):
    return _read_private(health_directory, "operator.json", expected_uid)


def read_stop_result(health_directory, *, expected_uid=WRITER_UID):
    data = _read_private(health_directory, "stop-result.json", expected_uid)
    value = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object)
    if (type(value) is not dict or value.keys() != {"version", "runSequence", "launchOrdinal", "markerRecorded", "childExit"}
            or type(value["version"]) is not int or value["version"] != 1
            or not _safe_integer(value["runSequence"]) or not _safe_integer(value["launchOrdinal"], minimum=0)
            or type(value["markerRecorded"]) is not bool):
        raise InvalidSnapshot()
    code = value["childExit"]
    if code is not None and (type(code) is not int or not -127 <= code <= 255):
        raise InvalidSnapshot()
    return value


def read_stop_marker(health_directory, *, expected_uid=WRITER_UID):
    data = _read_private(health_directory, "stop.json", expected_uid)
    if data is None:
        return None
    marker = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object)
    if (type(marker) is not dict or marker.keys() != {"version", "runSequence", "launchOrdinal", "stopRequested"}
            or type(marker["version"]) is not int or marker["version"] != 1
            or not _safe_integer(marker["runSequence"]) or not _safe_integer(marker["launchOrdinal"], minimum=0)
            or marker["stopRequested"] is not True):
        raise InvalidSnapshot()
    return marker


def task_stop_requested(health_directory, attempt, *, expected_uid=WRITER_UID):
    try:
        marker = read_stop_marker(health_directory, expected_uid=expected_uid)
    except (OSError, ValueError, RecursionError):
        return True
    # Only an earlier explicit run can be ignored. A future run is inconsistent.
    return marker is not None and marker["runSequence"] >= attempt.run_sequence


def describe_snapshot(snapshot: dict[str, Any], *, now_ms: int) -> dict[str, Any]:
    checked_at = snapshot["checkedAt"]
    if checked_at > now_ms:
        status = "future_snapshot"
    elif now_ms - checked_at > SNAPSHOT_MAX_AGE_MS:
        status = "stale_snapshot"
    else:
        status = "fresh_snapshot"

    # A missed slot can be recent even when no read has finished for hours.
    last_read = max((row["observedAt"] for row in snapshot["rows"]
                     if row["code"] in INVENTORY_CODES
                     and row["code"] != "scheduled_inventory_skipped"), default=None)
    active_inventory = next(
        (row for row in snapshot["rows"] if row["code"] in INVENTORY_CODES and row["current"]),
        None,
    )
    if active_inventory is None:
        inventory = {"state": "missing", "ageMs": None, "overdue": True}
    else:
        age = max(0, now_ms - active_inventory["observedAt"])
        state = active_inventory["code"].removeprefix("scheduled_inventory_")
        inventory = {
            "state": state,
            "ageMs": age,
            "overdue": last_read is None or now_ms - last_read > INVENTORY_MAX_AGE_MS,
        }
    return {
        "status": status,
        "checkedAt": checked_at,
        "runSequence": snapshot["runSequence"],
        "launchOrdinal": snapshot["launchOrdinal"],
        "generation": snapshot["generation"],
        "sequence": snapshot["sequence"],
        "freshnessDeadlineAt": snapshot["freshnessDeadlineAt"],
        "stopRequested": snapshot["stopRequested"],
        "firstFault": snapshot["firstFault"] if snapshot["firstFault"] is not None else "first_fault_unknown",
        "firstFaultStatus": (
            "recorded" if snapshot["firstFault"] is not None
            else "unknown_publication_may_have_been_interrupted"
        ),
        "inventoryEvidence": inventory,
        "rows": snapshot["rows"],
    }


USAGE_CODES = frozenset((
    "invalid_header", "claude_invalid_usage", "claude_extra_usage_enabled",
    "claude_unknown_field", "claude_unknown_exhausted", "claude_conflicting_windows",
    "claude_no_limits", "claude_week_unclear",
    "codex_invalid_usage", "codex_additional_limit", "codex_additional_blocked",
    "codex_credits_available", "codex_credits_unclear",
))


def _observation(directory, uid, snapshot, report, now, suffix, fields, *, later=False):
    """The companion file of exactly this inventory. With `later`, it may hold fields nobody here knows."""
    # A reader between renames must never join different publications.
    evidence = report["inventoryEvidence"]
    age = evidence["ageMs"]
    deadline = snapshot["freshnessDeadlineAt"]
    if (report["status"] != "fresh_snapshot" or report["taskStopRequested"]
            or snapshot["stopRequested"] or snapshot["firstFault"] is not None
            or deadline is None or deadline <= now
            or snapshot["runSequence"] is None or snapshot["generation"] is None):
        return None, "unverified"
    if evidence["state"] != "available":
        return None, evidence["state"]
    if age is None or age >= INVENTORY_MAX_AGE_MS:
        return None, "stale"
    try:
        data = _read_private(directory, "operator.json." + suffix, uid)
        item = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (OSError, ValueError, RecursionError):
        return None, "unverified"
    binding = ("version", "runSequence", "launchOrdinal", "generation",
               "startedAt", "sequence", "checkedAt")
    known = {*binding, "observedAt", *fields}
    if (type(item) is not dict or not known <= item.keys() or not later and item.keys() != known
            or any(type(item[k]) is not int or item[k] != snapshot[k] for k in binding)
            or not _safe_integer(item["observedAt"]) or item["observedAt"] != now - age):
        return None, "unverified"
    return item, "unverified"


SECRET_STORE_STATES = frozenset("ok limited read_only unreachable not_understood not_understood_limited refused".split())


def _dated_word(directory, uid, snapshot, report, suffix, word, words, moment):
    """One word of a closed list and its time, from exactly this publication, or None."""
    if report["status"] != "fresh_snapshot":
        return None
    try:
        data = _read_private(directory, "operator.json." + suffix, uid)
        item = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (OSError, ValueError, RecursionError):
        return None
    binding = ("version", "runSequence", "launchOrdinal", "generation",
               "startedAt", "sequence", "checkedAt")
    # A reader between renames must never join different publications.
    if (type(item) is not dict or item.keys() != {*binding, word, moment}
            or any(type(item[k]) is not type(snapshot[k]) or item[k] != snapshot[k] for k in binding)
            or type(item[word]) is not str or item[word] not in words
            or not _safe_integer(item[moment])
            or not snapshot["startedAt"] <= item[moment] <= snapshot["checkedAt"]):
        return None
    return {word: item[word], moment: item[moment]}


def _secret_store(directory, uid, snapshot, report):
    found = _dated_word(directory, uid, snapshot, report, "secret-store", "state", SECRET_STORE_STATES, "since")
    return found or {"state": "unknown", "since": None}


MISSED_REASONS = frozenset(
    "late still_reading busy ledger route lease slow_check proxy_failed proxy_slow unknown".split())


def _missed_inventory(directory, uid, snapshot, report):
    """Why the last scheduled inventory that gave nothing did so, or None if this writer names none."""
    return _dated_word(directory, uid, snapshot, report, "missed", "reason", MISSED_REASONS, "at")


def _own_refusals(directory, uid, snapshot, report):
    """Keys refused in the last hour because their owner asked for too much at once, or None while nobody can say.

    This names people by the UUID that lists and revokes their key. It never leaves the private report."""
    if report["status"] != "fresh_snapshot":
        return None
    try:
        data = _read_private(directory, "operator.json.own-refusals", uid)
        item = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (OSError, ValueError, RecursionError):
        return None
    binding = ("version", "runSequence", "launchOrdinal", "generation",
               "startedAt", "sequence", "checkedAt")
    # A reader between renames must never join different publications.
    if (type(item) is not dict or item.keys() != {*binding, "keys"}
            or any(type(item[k]) is not type(snapshot[k]) or item[k] != snapshot[k] for k in binding)
            or type(item["keys"]) is not list or len(item["keys"]) > 64):
        return None
    for row in item["keys"]:
        if (type(row) is not dict or row.keys() != {"credential", "count", "since", "at"}
                or type(row["credential"]) is not str
                or not re.fullmatch("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", row["credential"])
                or not all(_safe_integer(row[key]) for key in ("count", "since", "at"))
                or not row["since"] <= row["at"] <= snapshot["checkedAt"]):
            return None
    return item["keys"]


RENEWAL_REASONS = frozenset(
    "route_closed provider_busy provider_blocks client_refused account_busy secret_store waits_for_others lost unconfirmed".split())


def _renewals(directory, uid, snapshot, report, now):
    """Accounts whose due renewal did not work, or None while nobody can say."""
    item, _ = _observation(directory, uid, snapshot, report, now, "renewals", {"accounts"})
    rows = item["accounts"] if item is not None else None
    if type(rows) is not list or len(rows) > 512:
        return None
    for row in rows:
        if (type(row) is not dict or row.keys() != {"position", "provider", "reason", "until"}
                or not _safe_integer(row["position"]) or not _safe_integer(row["until"])
                or type(row["provider"]) is not str or row["provider"] not in ("claude", "codex")
                or type(row["reason"]) is not str or row["reason"] not in RENEWAL_REASONS):
            return None
    return sorted(rows, key=lambda row: row["until"])


LEFT_OUT_REASONS = {"claude": ("extra_usage_enabled", "extra_usage_unclear"), "codex": ("credits_available",)}


def _left_out(directory, uid, snapshot, report, now):
    """Accounts left out because use beyond their plan would be paid, or None while nobody can say."""
    item, _ = _observation(directory, uid, snapshot, report, now, "left-out", {"accounts", "read", "withoutWeek", "order"})
    if item is None or any(type(item[key]) is not list or len(item[key]) > 512 for key in ("accounts", "read", "withoutWeek")):
        return None
    if type(item["order"]) is not str or not re.fullmatch("[a-f0-9]{16}", item["order"]):
        return None
    if not all(_safe_integer(position) for position in item["withoutWeek"]):
        return None
    for row in item["accounts"]:
        if (type(row) is not dict or row.keys() != {"position", "provider", "reason"}
                or not _safe_integer(row["position"])
                or type(row["provider"]) is not str or type(row["reason"]) is not str
                or row["reason"] not in LEFT_OUT_REASONS.get(row["provider"], ())):
            return None
    for row in item["read"]:
        if (type(row) is not dict or row.keys() != {"position", "provider", "left"}
                or not _safe_integer(row["position"]) or type(row["left"]) is not bool
                or type(row["provider"]) is not str or row["provider"] not in LEFT_OUT_REASONS):
            return None
    unserved = {row["provider"] for row in item["accounts"]} - {row["provider"] for row in item["read"]}
    return {"accounts": sorted(item["accounts"], key=lambda row: row["position"]),
            "read": sorted(item["read"], key=lambda row: row["position"]), "unserved": sorted(unserved),
            "withoutWeek": sorted(item["withoutWeek"]), "order": item["order"]}


OUT_REASONS = frozenset(
    "lost unconfirmed no_sign_in signed_out refused denied unreadable expired not_read empty_limit".split())
OUT_PROVIDERS = frozenset(("codex", "claude", "google-ultra", "meta", "xai", "gemini-api"))


def _accounts_out(directory, uid, snapshot, report, now):
    """Accounts without a working sign-in or waiting for a limit nobody names, or None while nobody can say.

    A later writer can know more reasons and fields. They never cost the list."""
    item, _ = _observation(directory, uid, snapshot, report, now, "accounts-out", {"accounts"}, later=True)
    rows = item["accounts"] if item is not None else None
    if type(rows) is not list or len(rows) > 512:
        return None
    out = []
    for row in rows:
        if (type(row) is not dict or not _safe_integer(row.get("position"))
                or type(row.get("provider")) is not str or type(row.get("reason")) is not str
                or "until" in row and not _safe_integer(row["until"])
                or any(row.get(key, True) is not True for key in ("estimated", "partly"))):
            return None
        out.append({"position": row["position"],
                    "provider": row["provider"] if row["provider"] in OUT_PROVIDERS else "other",
                    "reason": row["reason"] if row["reason"] in OUT_REASONS else "other",
                    **{key: row[key] for key in ("until", "estimated", "partly") if key in row}})
    if len({row["position"] for row in out}) != len(out):
        return None
    return sorted(out, key=lambda row: (row.get("until", MAX_SAFE_INTEGER), row["position"]))


def _usage_pages(directory, uid, snapshot, report, now):
    """Claude accounts whose usage page gives no complete answer, the longest silence first, or None while nobody can say."""
    item, _ = _observation(directory, uid, snapshot, report, now, "usage-pages", {"accounts"})
    rows = item["accounts"] if item is not None else None
    if type(rows) is not list or len(rows) > 512:
        return None
    for row in rows:
        if (type(row) is not dict or row.keys() != {"position", "provider", "since", "answered", "counted"}
                or not _safe_integer(row["position"]) or not _safe_integer(row["since"])
                or type(row["answered"]) is not bool or type(row["counted"]) is not bool or row["provider"] != "claude"):
            return None
    return sorted(rows, key=lambda row: (row["since"], row["position"]))


ANSWERS_WORDS = frozenset("proven closed learning differs workspace other".split())


def _answers(directory, uid, snapshot, report, now):
    """Whether the answers of each ChatGPT account can stand in for its usage page, and since when that is silent.

    None while nobody can say."""
    item, _ = _observation(directory, uid, snapshot, report, now, "answers", {"accounts"})
    rows = item["accounts"] if item is not None else None
    if type(rows) is not list or len(rows) > 512:
        return None
    for row in rows:
        if (type(row) is not dict or row.keys() - {"since", "answered"} != {"position", "provider", "word"}
                or ("since" in row) != ("answered" in row) or not _safe_integer(row.get("since", 1))
                or type(row.get("answered", True)) is not bool
                or not _safe_integer(row["position"]) or row["provider"] != "codex"
                or type(row["word"]) is not str or row["word"] not in ANSWERS_WORDS):
            return None
    return sorted(rows, key=lambda row: row["position"])


OUTSIDE_STATES = frozenset("""
    office_route address_check secret_store checking usage_record usage_quarter usage_database
""".split())
# The writer publishes every five seconds. Two missed ones prove nothing about now.
OUTSIDE_MAX_AGE_MS = 12_000


def outside(directory, launch, *, expected_uid=WRITER_UID):
    """What the writer of exactly this launch says the pool waits for.

    Its age is read from the kernel's monotonic clock, which every container on
    the host shares and no time service sets."""
    unknown = {"state": "unknown", "since": None}
    try:
        data = _read_private(directory, "operator.json.outside", expected_uid)
        item = json.loads(data.decode("ascii"), object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (OSError, ValueError, RecursionError):
        return unknown
    binding = ("runSequence", "launchOrdinal", "generation")
    if (type(item) is not dict or item.keys() != {"version", *binding, "state", "since", "at"}
            or any(type(item[k]) is not int for k in item.keys() - {"state"})
            or item["version"] != 1 or any(item[k] != launch[k] for k in binding)
            or type(item["state"]) is not str or item["state"] not in OUTSIDE_STATES
            or not _safe_integer(item["since"])
            or not 0 <= time.monotonic_ns() // 1_000_000 - item["at"] <= OUTSIDE_MAX_AGE_MS):
        return unknown
    return {"state": item["state"], "since": item["since"]}


def _usage_shape(directory, uid, snapshot, report, now):
    unknown = {"checked": [], "codes": [], "counts": {}}
    item, _ = _observation(directory, uid, snapshot, report, now, "usage-shape", unknown)
    if item is None:
        return unknown
    counts = item["counts"]
    if (type(counts) is not dict or not counts.keys() <= USAGE_CODES
            or not all(_safe_integer(n) for n in counts.values())):
        return unknown
    for key, allowed in (("checked", {"claude", "codex"}), ("codes", counts)):
        values = item[key]
        if (type(values) is not list or len(values) > len(allowed)
                or any(type(v) is not str or v not in allowed for v in values)
                or len(values) != len(set(values))):
            return unknown
    if "invalid_header" in item["codes"] and (item["checked"] or len(item["codes"]) != 1):
        return unknown
    return {key: item[key] for key in unknown}


def _team_availability(directory, uid, snapshot, report, now):
    item, reason = _observation(directory, uid, snapshot, report, now, "availability", {"until", "reason"})
    age = report["inventoryEvidence"]["ageMs"]
    unknown = {"verdict": "Unknown", "reason": reason, "ageMs": age}
    if item is None or not _safe_integer(item["until"]) or type(item["reason"]) is not str:
        return unknown
    if item["until"] <= now:
        return {**unknown, "reason": "stale"}
    reason = item["reason"]
    if reason == "candidate":
        verdict = "Team account observed"
    elif reason in ("no_reading", "no_route", "blocked", "limits"):
        verdict = "No usable team account observed"
    elif reason == "restricted":
        verdict = "Unknown"
    else:
        return unknown
    return {"verdict": verdict, "reason": reason, "ageMs": age}


def check_writer(
    health_directory, *, expected_uid: int = WRITER_UID, now_ms: int
) -> tuple[dict[str, Any], int]:
    try:
        snapshot = decode_snapshot(read_private_snapshot(health_directory, expected_uid=expected_uid))
    except FileNotFoundError:
        return _alarm("missing_snapshot")
    except PermissionError:
        return _alarm("unreadable_snapshot")
    except (OSError, InvalidSnapshot, ValueError):
        return _alarm("invalid_snapshot")
    try:
        marker = read_stop_marker(health_directory, expected_uid=expected_uid)
    except (OSError, ValueError, RecursionError):
        return _alarm("invalid_stop_marker")
    result = describe_snapshot(snapshot, now_ms=now_ms)
    result["taskStopRequested"] = marker is not None and (
        snapshot["runSequence"] is None or marker["runSequence"] >= snapshot["runSequence"]
    )
    result["usageShape"] = _usage_shape(health_directory, expected_uid, snapshot, result, now_ms)
    result["secretStore"] = _secret_store(health_directory, expected_uid, snapshot, result)
    result["missedInventory"] = _missed_inventory(health_directory, expected_uid, snapshot, result)
    result["ownRefusals"] = _own_refusals(health_directory, expected_uid, snapshot, result)
    result["renewals"] = _renewals(health_directory, expected_uid, snapshot, result, now_ms)
    result["leftOut"] = _left_out(health_directory, expected_uid, snapshot, result, now_ms)
    result["accountsOut"] = _accounts_out(health_directory, expected_uid, snapshot, result, now_ms)
    result["usagePages"] = _usage_pages(health_directory, expected_uid, snapshot, result, now_ms)
    result["answers"] = _answers(health_directory, expected_uid, snapshot, result, now_ms)
    result["outside"] = outside(health_directory, snapshot, expected_uid=expected_uid)
    result["teamAvailability"] = _team_availability(
        health_directory, expected_uid, snapshot, result, now_ms)
    return result, (0 if result["status"] == "fresh_snapshot" else 1)


def _alarm(reason):
    return {
        "status": "alarm",
        "reason": reason,
        "firstFault": "first_fault_unknown",
        "firstFaultStatus": "unknown_publication_may_have_been_interrupted",
    }, 1


def check_host(directory, *, now_ms=None):
    from managed import host_control, host_schema, host_store

    if Path(directory) != host_control.ROOT / "operator":
        return {"status": "alarm", "reason": "invalid_directory"}, 1
    try:
        snapshot = host_store.read()
    except FileNotFoundError:
        return {"status": "alarm", "reason": "missing_snapshot"}, 1
    except PermissionError:
        return {"status": "alarm", "reason": "unreadable_snapshot"}, 1
    except (OSError, ValueError, TypeError, RecursionError, RuntimeError):
        return {"status": "alarm", "reason": "invalid_snapshot"}, 1
    if now_ms is None:
        now_ms = time.time_ns() // 1_000_000
    age = now_ms - snapshot["checkedAt"]
    if age < 0:
        return {"status": "alarm", "reason": "future_snapshot"}, 1
    if snapshot["lifecycle"] == "active" and age > SNAPSHOT_MAX_AGE_MS:
        return {"status": "alarm", "reason": "stale_snapshot"}, 1
    snapshot["status"] = "fresh_snapshot" if snapshot["lifecycle"] == "active" else "terminal_history"
    pending = None
    for event in snapshot["history"]:
        if event["state"] == "failure" and event["stage"] == "cleanup":
            detail = host_schema.VOLUME_CLEANUP.get(event["cause"])
            if detail:
                event["volumeCause"], event["explanation"] = detail
        key = (event["state"], event["cause"], event["stage"], event["service"])
        if key == host_schema.MIGRATION_INTENT:
            pending = event
        elif key == host_schema.MIGRATION_DONE:
            pending = None
        if key in host_schema.OUTSIDE.values():
            event["explanation"] = (
                "Something outside the pool is away. Requests are refused until it returns. Nothing needs a restart."
            )
        if key in host_schema.RECORDS.values():
            event["explanation"] = (
                "The pool cannot keep usage records. Requests are refused until that is repaired. Delete nothing. "
                "See \"Wait for the usage records\" in the supervisor guide."
            )
        if key in host_schema.MISSING:
            event["worker"] = host_schema.MISSING[key]
            event["explanation"] = (
                "This worker was not registered with the engine. The pool refuses requests until it is back, or it stops."
            )
        if key in host_schema.CLOSINGS:
            event["explanation"] = (
                host_schema.CLOSINGS[key] + " The pool refused requests until everything was in order again, or it stopped."
            )
        trace = host_schema.TRACE_EVENTS.get(key)
        if trace:
            event["traceCause"], event["explanation"] = trace
        if event["cause"] == "supervisor_stopped_writer":
            event["explanation"] = (
                "Database grace expired. The writer was still running, so the supervisor stopped it. "
                "No automatic restart. Start manually after verification."
            )
    if pending is not None:
        pending["traceCause"] = "trace_policy_migration_pending"
        pending["explanation"] = "Upgrade started without confirmation. Verify the policy on the stopped host."
    return snapshot, 0


def main(argv=None):
    args = sys.argv[1:] if argv is None else list(argv)
    if len(args) != 2 or args[0] not in ("--writer-health", "--operator-state") or not Path(args[1]).is_absolute():
        print(json.dumps({"status": "usage", "reason": "invalid_arguments"}, separators=(",", ":")))
        return 2
    if args[0] == "--operator-state":
        result, code = check_host(args[1])
    else:
        result, code = check_writer(args[1], now_ms=time.time_ns() // 1_000_000)
    print(json.dumps(result, separators=(",", ":")))
    return code


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    raise SystemExit(main())
