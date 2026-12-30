"""Refusals as callers got them against refusals as the pool wrote them down.

The pool writes `denied` if the accounts had no room, and `failed` and never sent if its own queue was full. Both reach the caller
as 429 `capacity`. A long wait always means `denied`. One second can be either, so those are only counted. What the pool could not
write down it counts in its own log.
"""
from collections import Counter
import json
import os
import re
import subprocess
import tempfile
import time

import captures
import observe
from store_restarts import QUARTER
from store_states import MINUTE

# A refusal so near to the end of a quarter hour may be written down in either.
NEAR = 2
WRITTEN = 2 * MINUTE


class Log:
    """The writer's own log from its start to its end, also once its container is gone."""

    def __init__(self, project):
        self.folder, self.file = tempfile.TemporaryDirectory(), tempfile.TemporaryFile("w+")
        # Under a name of its own: the guide's restart by hand waits until no process called `docker` runs.
        program = os.path.join(self.folder.name, "follow-writer")
        os.symlink(captures.program("docker"), program)
        self.child = subprocess.Popen([program, "logs", "--follow", observe.processes(project)["pools"]["Id"]],
                                      stdin=subprocess.DEVNULL, stdout=self.file, stderr=subprocess.STDOUT)

    def finish(self):
        """All of it. It ends by itself with the writer."""
        try:
            self.child.wait(timeout=30)
            whole = True
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()
            whole = False
        self.file.seek(0)
        text = self.file.read()
        self.file.close()
        self.folder.cleanup()
        return text.splitlines(), whole


def lost(lines):
    """How many refusals the writer says it could not write down, all its lines together. None: a line without a number. Pure."""
    said = [line for line in lines if "denial_record_failed" in line]
    found = [re.search(r"\blost\W{1,4}(\d+)", line) for line in said]
    return None if None in found else sum(int(match[1]) for match in found)


def what(answer):
    """What a refusal means for the records. Pure."""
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
    return "unknown"


def refusals(answers):
    """For each quarter hour: how many refusals of each kind callers got, and how many of all so near its end or its beginning that
    the next one or the last one may have them. Pure."""
    found = {}
    for answer in answers:
        at = answer.ended or time.time()
        bucket = int(at // QUARTER * QUARTER)
        kind, row = what(answer), found.setdefault(bucket, Counter())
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


def undisturbed(got, written, missing):
    """(whether the numbers fit, the numbers) while the pool ran on. Every request has its answer then, so none may be unknown and no
    record too many. What is missing may not be more than the writer said it lost in all its life. Pure."""
    asked, told, callers, _ = totals(got, written)
    return missing is not None and not callers["unknown"] and 0 <= asked - told <= missing, {
        "refusals callers got": asked, "written down": told, "said to be lost, in the whole log": missing, "answers that may or may not have a record": callers["unknown"]}


def matches(got, written, missing):
    """(whether the numbers fit, the numbers). An answer nobody can place, and one that was cut off, may have a record. Pure."""
    asked, told, callers, records = totals(got, written)
    told += missing or 0
    return missing is not None and asked <= told <= asked + callers["unknown"], {
        "refusals callers got": asked, "of them told to wait longer than a second": callers["full, long wait"], "written as denied": records["denied"],
        "written as failed, never sent": records["failed"], "said to be lost": missing, "answers that may or may not have a record": callers["unknown"]}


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
