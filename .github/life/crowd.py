"""Many requests that start together, again and again, while accounts renew. The other account of each provider is free.

Each round starts right after an account is due, so the round's own look at the accounts is what starts the renewal.
Whoever is refused with a time to try again does so once after that time.
"""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
import json
import threading
import time

import life
import refusals

# Fewer than one account's places (20), so that the free account alone could serve all of them.
EACH = 10
EVERY = 8


def one(key, model, gate):
    mark = life.marker()
    gate.wait(timeout=30)
    started = time.time()
    try:
        status, retry, body = life.ask(key, model, mark)
        code = life.code_of(status, body)
    except (OSError, HTTPException, AssertionError):
        status, retry, code = -1, None, "no_answer"
    return started, time.time(), model, status, retry, code, mark


def together(pool, key, models):
    """All of them at one moment."""
    gate = threading.Barrier(len(models))
    return [task.result() for task in [pool.submit(one, key, model, gate) for model in models]]


def attempts(cluster, models):
    """{delivery: (model, status, input, streams)} of everything recorded for these models."""
    names = ", ".join(f"'{model}'" for model in models)
    found = json.loads(cluster.admin(f"""
        SELECT coalesce(json_agg(json_build_array(delivery, turn->>'model', turn->>'status', turn->'input', turn->'peakStreams')), '[]')
        FROM (SELECT delivery, turn FROM public.gateway_outbox UNION SELECT delivery, turn FROM public.ledger_attempts) one
        WHERE turn->>'model' IN ({names});
    """, db="managed"))
    return {row[0]: tuple(row[1:]) for row in found}


def rounds(host, cluster, key, models, renewing, times, child, seconds=600):
    """Rounds until each of these accounts has renewed that often. Returns every round."""
    before = {slot: len(life.renewals(host, slot)) for slot in renewing}
    time.sleep(1)  # What was asked just before is written down by then.
    earlier = set(attempts(cluster, models))
    known, done, end, last = set(earlier), [], time.monotonic() + seconds, 0
    with ThreadPoolExecutor(max_workers=EACH * len(models)) as pool:
        while any(len(life.renewals(host, slot)) - before[slot] < times for slot in renewing):
            assert child.poll() is None, "The pool ended"
            if time.monotonic() > end:
                print("Not every account renewed often enough in time")
                break
            at = max(last + EVERY, time.time())
            dues = [due + 0.5 for slot in renewing if (due := life.due(host, slot)) + 0.5 > time.time()]
            # The next round waits for an account that is nearly due, and comes early for one due before it.
            if dues and min(dues) < at + 3:
                at = min(dues)
            time.sleep(max(0, at - time.time()))
            last = time.time()
            first = together(pool, key, [model for model in models for _ in range(EACH)])
            new = attempts(cluster, models).keys() - known
            known |= new
            refused = [row for row in first if row[3] != 200]
            again = []
            if refused:
                time.sleep(max(0, max(row[1] + int(row[4] or 5) for row in refused) + 0.1 - time.time()))
                again = together(pool, key, [row[2] for row in refused])
                known |= attempts(cluster, models).keys()
            done.append({"first": first, "again": again, "new": new})
    idle = [slot for slot in renewing if len(life.renewals(host, slot)) == before[slot]]
    assert not idle, f"Nothing was tried, no renewal of {idle}"
    return done, earlier


def report(name, host, cluster, models, done, earlier):
    """Each renewal with the requests that were on their way, then the same summary as for the single requests."""
    time.sleep(3)  # The last answers are written down a moment after they end.
    spans, records = life.changes(cluster), attempts(cluster, models)
    serving = {model: [slot for slot, row in life.SLOTS.items() if model in row["models"]] for model in models}
    begun, over = done[0]["first"][0][0] - 1, max(row[1] for one in done for row in one["first"] + one["again"])
    turns = [row for row in life.events(host, kind="turn", step="start") if row["model"] in models]
    told, sent, tokens, served = [], dict.fromkeys(models, 0), dict.fromkeys(models, 0), {model: {} for model in models}
    for number, one in enumerate(done):
        for model in models:
            rows = [row for row in one["first"] if row[2] == model]
            start, end = min(row[0] for row in rows), max(row[1] for row in rows)
            good = sum(row[3] == 200 for row in rows)
            mine, lost = {row[6] for row in rows}, {row[6] for row in rows if row[3] != 200}
            seen = [row["slot"] for row in turns if row.get("mark") in mine]
            near = [row for row in turns if row["model"] == model and row.get("mark") not in mine and start - 0.05 <= row["at"] / 1000 <= end + 0.05]
            for slot in seen:
                served[model][slot] = served[model].get(slot, 0) + 1
            kept = [records[key] for key in one["new"] if key in records and records[key][0] == model]
            # Whoever was refused may leave an attempt with input 0 and nothing else.
            dropped = [row for row in kept if row[1] in ("failed", "denied") and row[2] == 0]
            sent[model] += sum(row.get("mark") in lost for row in turns)
            locks = {slot: [round(a - start, 3) for a, b in spans.get(slot, ()) if a <= end and b >= start] for slot in serving[model]}
            bad = [row for row in rows if row[3] != 200]
            if bad or any(locks.values()) or len(seen) != good or near:
                kinds = {}
                for row in bad:
                    kinds[f"{row[3]} {row[5]}"] = kinds.get(f"{row[3]} {row[5]}", 0) + 1
                repeats = [row for row in one["again"] if row[2] == model]
                print("ROUND", name, number, refusals.clock(start), model, "took", round(end - start, 3), "s | locked after", locks,
                      "| on their way at that moment", {slot: [sum(row[0] <= start + at <= row[1] for row in rows) for at in found]
                                                        for slot, found in locks.items() if found},
                      "| served", good, "by", {slot: seen.count(slot) for slot in sorted(set(seen))}, "| refused", kinds,
                      "| recorded and dropped, chosen before", sum(bool(row[3]) for row in dropped), "never chosen",
                      sum(not row[3] for row in dropped), "| asked again, served", sum(row[3] == 200 for row in repeats), "of", len(repeats))
            if len(seen) != good or near:
                # Only told. A request that arrived twice ends the job in `sent_once`.
                order = {mark: number for number, mark in enumerate(sorted(mine))}
                print("  ODD ROUND", number, model, "provider saw", len(seen), "answered", good, "others near it", len(near))
                for row in life.events(host, kind="turn", model=model):
                    if start - 0.2 <= row["at"] / 1000 <= end + 0.2:
                        mark = row.get("mark")
                        whose = f"request {order[mark]} of this round" if mark in order else (
                            f"this test's, sent {life.MARKED[mark] - start:.3f} s from the round" if mark in life.MARKED else "not from this test")
                        print("   ", round(row["at"] / 1000 - start, 3), row["slot"], row["step"], row.get("path"), "id", row.get("id"), "|", whose)
                print("    the pool recorded (status, input, streams):", sorted((row[1:] for row in kept), key=str))
            repeats = iter([row for row in one["again"] if row[2] == model])
            for started, ended, _, status, retry, *_ in bad:
                repeat = next(repeats, None)
                hit = [(slot, a) for slot in serving[model] for a, b in spans.get(slot, ()) if a <= ended and b >= started]
                told.append({"model": model, "status": status, "retry": bool(retry), "of": hit, "read": True,
                             "free": len({slot for slot, _ in hit}) < len(serving[model]), "again": repeat is not None and repeat[3] == 200})
    for model in models:
        # Over all rounds, since a record may arrive after its own round was counted.
        used = sum(row[0] == model and not (row[1] in ("failed", "denied") and row[2] == 0) for key, row in records.items() if key not in earlier)
        tokens[model] = max(0, used - sum(row[2] == model and row[3] == 200 for one in done for row in one["first"] + one["again"]))
    print("SERVED BY", name, json.dumps(served, sort_keys=True), "| rounds", len(done), "of", EACH, "for each model")
    refusals.summary(name, serving, told, spans, begun, over, sent=sent, tokens=tokens)


def exercise(name, host, cluster, key, models, renewing, times, child):
    done, earlier = rounds(host, cluster, key, models, renewing, times, child)
    report(name, host, cluster, models, done, earlier)
