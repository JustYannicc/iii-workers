"""Refusals as callers got them against refusals as the pool wrote them down.

The pool writes `denied` if the accounts had no room, and `failed` and never sent if its own queue was full. Both reach the caller
as 429 `capacity`. A long wait always means `denied`. One second can be either, so those are only counted. In an installed pool the
writer prints into nothing, so what it could not write down nobody can read: it has to be all of them.
"""
from collections import Counter
import json
import time

from store_restarts import QUARTER
from store_states import MINUTE

# A refusal so near to the end of a quarter hour may be written down in either.
NEAR = 2
WRITTEN = 2 * MINUTE


def what(answer, booked=True):
    """What a refusal means for the records. `booked`: False if no account had room all the time, so that nothing was ever booked. Pure."""
    if answer.complete:
        return "served"
    if not answer.connected:
        return "no record"
    if (answer.status, answer.code) == (429, "capacity"):
        return "full, long wait" if int(answer.retry_after or 0) > 1 else "full, one second"
    if (answer.status, answer.code) == (503, "inventory_unavailable"):
        return "inventory"
    # The Gateway in front of a closed pool, a pool that stops, and a person's own limit leave no record.
    if answer.code in ("managed_unavailable", "rate_limited") or (answer.status, answer.code, answer.retry_after) == (503, "unavailable", "5"):
        return "no record"
    # Access did not answer in time, before the pool decided anything. Only a request that has its account already can end so later.
    if not booked and (answer.status, answer.code, answer.retry_after) == (503, "unavailable", "1"):
        return "no record"
    # Without a time to wait: the last look before the answer failed, and the refusal can be noted already.
    return "unknown"


def refusals(answers, booked=True):
    """For each quarter hour: how many refusals of each kind callers got, and how many of all so near its end or its beginning that
    the next one or the last one may have them. Pure."""
    found = {}
    for answer in answers:
        at = answer.ended or time.time()
        bucket = int(at // QUARTER * QUARTER)
        kind, row = what(answer, booked), found.setdefault(bucket, Counter())
        row[kind] += 1
        if kind.startswith("full") or kind == "inventory":
            row["near an end"] += min(at - bucket, bucket + QUARTER - at) < NEAR
    return found


RECORDED = ("full, long wait", "full, one second", "inventory")


def recorded(rows):
    """For each quarter hour: refusals as the pool wrote them down. Only an attempt that was the last one of its request. Pure."""
    found = {}
    for _, status, value, _, bucket, final in rows:
        if final and (status == "denied" or status == "failed" and value == 0):
            found.setdefault(bucket // 1000, Counter())[status] += 1
    return found


def totals(got, written):
    """All quarter hours together: (refusals that have to have a record, records, both by kind)."""
    callers = Counter()
    for row in got.values():
        callers.update(row)
    records = Counter()
    for row in written.values():
        records.update(row)
    return sum(callers[kind] for kind in RECORDED), sum(records.values()), callers, records


def undisturbed(got, written):
    """(whether the numbers fit, the numbers) while the pool ran on and every request had its answer: exactly as many, and none unknown. Pure."""
    asked, told, callers, _ = totals(got, written)
    return asked == told and not callers["unknown"], {
        "refusals callers got": asked, "written down": told, "answers that may or may not have a record": callers["unknown"]}


def matches(got, written):
    """(whether the numbers fit, the numbers). An answer nobody can place, and one that was cut off, may have a record. Pure."""
    asked, told, callers, records = totals(got, written)
    return asked <= told <= asked + callers["unknown"], {
        "refusals callers got": asked, "of them told to wait longer than a second": callers["full, long wait"], "written as denied": records["denied"],
        "written as failed, never sent": records["failed"], "missing": max(0, asked - told), "more than refusals": max(0, told - asked),
        "answers that may or may not have a record": callers["unknown"]}


def rows_since(cluster, bucket):
    """Every record of a model request from this quarter hour on, Ledger's and those that wait for it:
    (where, status, input, output, quarter hour in ms, last attempt)."""
    return json.loads(cluster.admin(f"""SELECT coalesce(json_agg(entry), '[]'::json) FROM (
        SELECT json_build_array('ledger', turn->>'status', turn->'input', turn->'output', bucket, turn->'final') AS entry
        FROM public.ledger_attempts WHERE bucket >= {bucket * 1000}
        UNION ALL
        SELECT json_build_array('waiting', turn->>'status', turn->'input', turn->'output', bucket, turn->'final')
        FROM public.gateway_outbox WHERE bucket >= {bucket * 1000} AND turn->>'kind' IS DISTINCT FROM 'tool_week') found;""", db="managed"))


def written(cluster, bucket, seconds=WRITTEN):
    """Wait until Ledger has every record. The rows, how long that took, and how many waited at most."""
    began, most = time.time(), 0
    while True:
        rows = rows_since(cluster, bucket)
        waiting = sum(where != "ledger" for where, *_ in rows)
        most = max(most, waiting)
        if not waiting and time.time() > began + 5 or time.time() > began + seconds:
            return rows, round(time.time() - began), most, waiting
        time.sleep(1)
