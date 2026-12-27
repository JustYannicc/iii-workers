"""What a member saw, and what of it is a failure. Pure functions: the run and `judge_log.py` judge with the same ones.

D281: an exit's network stack drops a new connection that reuses a port it saw closed less than a minute ago
(tailscale/tailscale#22083). The route's port then reports failure after five seconds. That one path is named and not
judged, any other failed request is.
"""


def seen(rows, since):
    """What a member saw after a moment: when it first worked again, and what still failed after that."""
    later = [row for row in rows if row["at"] >= since]
    bad = [row for row in later if not row["answered"]]
    back = next((row for row in later if bad and row["at"] > bad[0]["at"] and row["answered"]), None)
    kinds = {}
    for row in bad:
        kinds[str(row["status"])] = kinds.get(str(row["status"]), 0) + 1
    return {"asked": len(later), "failed": len(bad), "answers_instead": kinds, "since": since,
            "each": [[round(row["at"] - since, 1), row["status"], row["seconds"]] for row in later][:300],
            "first_failure_after": round(bad[0]["at"] - since, 1) if bad else None,
            "working_again_after": round(back["at"] + back["seconds"] - since, 1) if back else None,
            "failed_after_that": len([row for row in bad if back and row["at"] > back["at"]])}


def is_d281(request, path):
    """Whether a failed request went exactly this way: one connection asked of the route's port, both lookups answered at
    once by one exit, none of the exit's own to the provider, nothing arrived, and the port's failure after five seconds."""
    if request["answered"] or request["status"] != 502 or not 4.9 <= request["seconds"] <= 5.6:
        return False
    refused = [one for one in path["port"] if one["answer"] != 0]
    # With several members asking, what arrived belongs to somebody else's connection, opened right before it.
    opened = [one["answered_after"] for one in path["port"] if one["answer"] == 0 and one["answered_after"] is not None]
    if len(refused) != 1 or not all(any(-0.05 <= at - other <= 0.15 for other in opened) for at in path["arrived_after"]):
        return False
    asked = refused[0]
    if (asked["answer"] is None or asked["answered_after"] is None or not 0 <= asked["after"] <= 0.6
            or not 4.9 <= asked["answered_after"] - asked["after"] <= 5.2):
        return False
    # Another connection of that moment, such as a usage reading, has its own lookups and its own way to the provider.
    others = [one["after"] for one in path["port"] if one["answer"] == 0]
    looked = [row for row in path["exits"] if "looks up" in row[2] and abs(row[0] - asked["after"]) <= 0.1]
    kinds = {row[2].rsplit(" ", 1)[1] for row in looked}
    quick = all(row[3] is not None and row[3] <= 0.5 for row in looked)
    connects = [row for row in path["exits"] if row[2] == "connects to provider"]
    explained = [row for row in connects if any(abs(row[0] - after) <= 0.5 for after in others)]
    beside = sum(abs(after - asked["after"]) <= 0.1 for after in others)
    return (len(looked) >= 2 * (1 + beside) and len({row[1] for row in looked}) == 1 and {"IPv4", "IPv6"} <= kinds and quick
            and len(connects) == len(explained) and len(connects) <= len(others))


def lone(rows, row):
    """Whether the requests right before and after it were answered. During an outage they are not."""
    index = rows.index(row)
    return 0 < index < len(rows) - 1 and rows[index - 1]["answered"] and rows[index + 1]["answered"]


def named(rows, path_of):
    """The failed requests among `rows` that are D281 and nothing else. `path_of` gives a request's way, or None."""
    found = []
    for row in rows:
        if not row["answered"] and lone(rows, row):
            path = path_of(row)
            if path and is_d281(row, path):
                found.append(row)
    return found


def lost(what, rows, since, seconds, must_fail=True, known=()):
    """The pool comes back by itself within a time and stays. Fails too if nothing was away, or nobody asked."""
    view = seen([row for row in rows if row not in known], since)
    assert view["asked"] >= 20, f"{what}: too few requests to say anything"
    assert view["failed"] or not must_fail, f"{what}: no request failed, so the test took nothing away"
    if view["failed"]:
        assert view["working_again_after"] is not None, f"{what}: the pool never came back by itself"
        assert view["working_again_after"] <= seconds, f"{what}: the pool came back late"
        assert view["failed_after_that"] == 0, f"{what}: requests failed after the return"


def often(count, repaired):
    """With the worker that asks a second time, both have to hit the fault. Once a run is luck, more is not."""
    assert not repaired or count <= 1, f"{count} requests hung although the worker asks a second time"
