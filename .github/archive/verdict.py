"""What a member saw, and what of it is a failure. Pure functions: the run and `judge_log.py` judge with the same ones.

D281: an exit's network stack drops a new connection that reuses a port it saw closed less than a minute ago
(tailscale/tailscale#22083). The route's port then reports failure after five seconds. That one path is named and not
judged, any other failed request is. What the caller sees of it depends on the release: see `is_d281`.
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
            "failed_after_that": len([row for row in bad if back and row["at"] > back["at"]]),
            "slow": len([row for row in later if row["seconds"] >= 2]), **{key: value for key, value in waits(later).items() if key != "asked"}}


def dropped(asked, path, begins):
    """Whether one connection asked of the route's port went exactly this way: both lookups answered at once by one exit, none of the
    exit's own to the provider, and the port's failure after five seconds. `begins` is when it has to have been asked."""
    if (asked["answer"] in (None, 0) or asked["answered_after"] is None or not begins[0] <= asked["after"] <= begins[1]
            or not 4.9 <= asked["answered_after"] - asked["after"] <= 5.2):
        return False
    # Another connection of that moment, such as a usage reading, has its own lookups and its own way to the provider.
    others = [one["after"] for one in path["port"] if one["answer"] == 0]
    looked = [row for row in path["exits"] if "looks up" in row[2] and abs(row[0] - asked["after"]) <= 0.1]
    kinds = {row[2].rsplit(" ", 1)[1] for row in looked}
    quick = all(row[3] is not None and row[3] <= 0.5 for row in looked)
    beside = sum(abs(after - asked["after"]) <= 0.1 for after in others)
    return len(looked) >= 2 * (1 + beside) and len({row[1] for row in looked}) == 1 and {"IPv4", "IPv6"} <= kinds and quick


def is_d281(request, path, moves=True):
    """Whether a failed request failed for this alone. A connection that never came about proves that the request never left, so
    the pool gives it to its other account at once (`moves`). Then the caller sees nothing of one such fault but five seconds,
    and only two in a row end the request: with 503 `unavailable`, never with 502. A release from before that ends it after the
    first, with 502. Nothing may have arrived at the provider in either case."""
    status, word, shortest, longest, wanted = (503, "unavailable", 9.8, 12.5, 2) if moves else (502, None, 4.9, 5.6, 1)
    if (request["answered"] or request["status"] != status or not shortest <= request["seconds"] <= longest
            or word and request.get("word") != word):
        return False
    refused = sorted((one for one in path["port"] if one["answer"] != 0), key=lambda one: one["after"])
    # With several members asking, what arrived belongs to somebody else's connection, opened right before it.
    opened = [one["answered_after"] for one in path["port"] if one["answer"] == 0 and one["answered_after"] is not None]
    if len(refused) != wanted or not all(any(-0.05 <= at - other <= 0.15 for other in opened) for at in path["arrived_after"]):
        return False
    begins = (0, 0.6)
    for asked in refused:
        if not dropped(asked, path, begins):
            return False
        # The other account's turn: the first one is settled, and the member and the route are checked again.
        begins = (asked["answered_after"], asked["answered_after"] + 1)
    others = [one["after"] for one in path["port"] if one["answer"] == 0]
    connects = [row for row in path["exits"] if row[2] == "connects to provider"]
    explained = [row for row in connects if any(abs(row[0] - after) <= 0.5 for after in others)]
    return len(connects) == len(explained) and len(connects) <= len(others)


def moved(request, path):
    """An answered request whose first connection never came about: the other account served it."""
    refused = [one for one in path["port"] if one["answer"] not in (None, 0)]
    return request["answered"] and len(refused) == 1 and refused[0]["answered_after"] is not None \
        and request["seconds"] >= refused[0]["answered_after"] - 0.1


def waits(rows):
    """Every answer by its code and word, and how long a caller waited at most for each."""
    codes = {}
    for row in rows:
        one = codes.setdefault(" ".join(str(part) for part in (row["status"], row.get("word")) if part), {"count": 0, "longest": 0})
        one["count"] += 1
        one["longest"] = max(one["longest"], row["seconds"])
    return {"asked": len(rows), "codes": codes, "longest": max((row["seconds"] for row in rows), default=None),
            # Two tries of twelve seconds is what the pool's own guide promises where a route takes connections and stays silent.
            "over_24_s": len([row for row in rows if row["seconds"] > 24.5])}


def lone(rows, row):
    """Whether the requests right before and after it were answered. During an outage they are not."""
    index = rows.index(row)
    return 0 < index < len(rows) - 1 and rows[index - 1]["answered"] and rows[index + 1]["answered"]


def named(rows, path_of, moves=True):
    """The failed requests among `rows` that are D281 and nothing else. `path_of` gives a request's way, or None."""
    found = []
    for row in rows:
        if not row["answered"] and lone(rows, row):
            path = path_of(row)
            if path and is_d281(row, path, moves):
                found.append(row)
    return found


def lost(what, rows, since, seconds, must_fail=True, known=()):
    """The pool comes back by itself within a time and stays. Fails too if nothing was away, or nobody asked."""
    view = seen([row for row in rows if row not in known], since)
    assert view["asked"] >= 20, f"{what}: too few requests to say anything"
    # A request that never left goes to the other account, so a short outage can show as a wait and as nothing else.
    assert view["failed"] or view["slow"] or not must_fail, f"{what}: no request failed or waited, so the test took nothing away"
    if view["failed"]:
        assert view["working_again_after"] is not None, f"{what}: the pool never came back by itself"
        assert view["working_again_after"] <= seconds, f"{what}: the pool came back late"
        assert view["failed_after_that"] == 0, f"{what}: requests failed after the return"


def often(count, repaired):
    """With the worker that asks a second time, both have to hit the fault. Once a run is luck, more is not."""
    assert not repaired or count <= 1, f"{count} requests hung although the worker asks a second time"
