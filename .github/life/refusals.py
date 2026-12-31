"""For each refused request of the load: what the pool recorded, who was renewing and whether a provider was asked.

It only reads. The pool's own list of accounts is not asked for: reading it is what starts a due renewal.
"""
import json
import time

import life

SNAPSHOT = """
    SELECT json_build_object(
      'attempts', (SELECT coalesce(json_agg(json_build_object('id', delivery, 'from', source, 'status', turn->>'status',
          'input', turn->'input', 'streams', turn->'peakStreams', 'final', turn->'final')), '[]') FROM (
          SELECT delivery, turn, 'outbox' AS source FROM public.gateway_outbox
          UNION ALL SELECT delivery, turn, 'ledger' FROM public.ledger_attempts) one
          WHERE turn->>'model' = '{model}'),
      'locked', (SELECT coalesce(json_agg(json_build_object('account', account, 'phase', phase,
          'outcome', coalesce(outcome, 'none'), 'since', extract(epoch FROM started_at))), '[]') FROM public.pool_account_audit
          WHERE pool = 'proof' AND reconciled_at IS NULL AND (outcome IS NULL OR outcome = 'uncertain')),
      'route', (SELECT json_build_object('active', body::jsonb->'active', 'cooldowns', body::jsonb->'cooldowns',
          'settled', body::jsonb->'settled')
          FROM public.gateway_route_state WHERE pool = 'proof'));
"""


def clock(second):
    return time.strftime("%H:%M:%S", time.gmtime(second)) + f".{int(second % 1 * 1000):03}"


def shares(settled):
    """Each entry with what it added itself. Since D277 a limit has several, oldest first, each with the running total."""
    before, found = {}, []
    for one in settled:
        key = (one["provider"], one.get("bucket"), one.get("unit"), one.get("metered"), one.get("metered") and one.get("resetAt"))
        found.append((one, one["amount"] - before.get(key, 0)))
        before[key] = one["amount"]
    return found


def summary(name, serving, told, spans, since, until, *, sent, tokens, gaps=None):
    """What tells a limit from a fault: how many per renewal, sent or charged, without a time, not served the next time."""
    moves, wrong, most = life.JOB["free"], [], {}
    for model, slots in serving.items():
        mine, each = [one for one in told if one["model"] == model], {}
        for one in mine:
            for renewal in one["of"]:
                each[renewal] = each.get(renewal, 0) + 1
        bare, per = [one for one in mine if one["free"]], {}
        for one in bare:
            for renewal in one["of"]:
                per[renewal] = per.get(renewal, 0) + 1
        most[model] = max(per.values(), default=0)
        wrong += [(model, what) for what, found in {
            "refused although an account was free": bool(bare) and moves,
            "refused with nobody renewing": any(not one["of"] for one in bare),
            "not a 503 with a time to try again": any(one["status"] != 503 or not one["retry"] for one in bare),
            "not served the next time": any(not one["again"] for one in bare),
            "a refused request reached a provider": sent[model] > 0, "a refused request was charged": tokens[model] > 0,
        }.items() if found]
        print("SUMMARY", life.JOB.get("commit"), name, model, json.dumps({
            "renewals": {slot: sum(start <= until and end >= since for start, end in spans.get(slot, ())) for slot in slots},
            "refused": len(mine), "most refusals in one renewal": max(each.values(), default=0),
            "refused in each renewal": sorted(each.values(), reverse=True),
            "refused while an account was free": sum(one["free"] for one in mine),
            "refused outside any renewal": sum(not one["of"] for one in mine),
            "not a 503": sum(one["status"] != 503 for one in mine),
            "without Retry-After": sum(not one["retry"] for one in mine), "sent to a provider": sent[model],
            "with tokens or charged": tokens[model], "records not readable": sum(not one["read"] for one in mine),
            "next request not served": sum(not one["again"] for one in mine), "longest gap": gaps and gaps[model]}))
    print("RULE", name, "D275 is in the tested source: nobody is refused while an account is free" if moves else
          "D275 is not in the tested source: refused only while an account renews, 503 with a time to try again, uncharged, served the next time",
          "| most refusals in one renewal while an account was free, only told", most, "| broken by", wrong or "nothing")
    assert not wrong, wrong


class Load(life.Load):
    """The same load at the same pace. After each answer it looks once into the pool's records."""

    def __init__(self, key, models, host, cluster):
        super().__init__(key, models)
        self.host, self.cluster = host, cluster
        self.known, self.looks, self.blind = {model: set() for model in models}, {}, 0

    def answered(self, row):
        model = row[2]
        try:
            found = json.loads(self.cluster.admin(SNAPSHOT.replace("{model}", model), db="managed"))
        except Exception as error:  # noqa: BLE001 - a look that fails must not end the load
            self.blind += 1
            print("The records could not be read after a request:", type(error).__name__)
            return
        at = time.time()
        # Only this load asks for this model, one request after the other. Whatever is new belongs to this request.
        fresh = {one["id"]: one for one in found["attempts"] if one["id"] not in self.known[model]}
        self.known[model] |= fresh.keys()
        self.looks[row[0]] = (at, list(fresh.values()), found["locked"], found["route"] or {})

    def asked(self, model, started, ended):
        """The accounts at which the made-up provider saw this request."""
        return [row["slot"] for row in life.events(self.host, kind="turn", step="start", model=model)
                if started - 0.05 <= row["at"] / 1000 <= ended + 0.05]

    def explain(self, name, since=0):
        spans, serving = life.changes(self.cluster), {
            model: [slot for slot, row in life.SLOTS.items() if model in row["models"]] for model in self.models}
        for slot in sorted({slot for slots in serving.values() for slot in slots}):
            provider = {step: [clock(row["at"] / 1000) for row in life.events(self.host, slot=slot, kind="renewal", step=step)
                               if row["at"] / 1000 >= since] for step in ("start", "end")}
            print("RENEWALS", name, slot, "journal", [(clock(start), "open" if end == float("inf") else clock(end))
                                                       for start, end in spans.get(slot, ()) if end >= since],
                  "| at the provider", list(zip(provider["start"], provider["end"])))
        counts, told = {}, []
        for row in [row for row in self.rows if row[0] >= since]:
            started, ended, model, status, retry, code = row
            out = [slot for slot in serving[model] if any(start <= ended and end >= started for start, end in spans.get(slot, ()))]
            when = "nobody renewing" if not out else "all renewing" if len(out) == len(serving[model]) else "+".join(out) + " renewing"
            slots = self.asked(model, started, ended)
            who = f"{status} " + ("+".join(slots) or "no provider asked")
            kinds = counts.setdefault(model, {}).setdefault(when, {})
            kinds[who] = kinds.get(who, 0) + 1
            if status == 200:
                continue
            at, attempts, locked, route = self.looks.get(started, (None, None, [], {}))
            later = next((one for one in self.rows if one[2] == model and one[0] > started), None)
            of = [(slot, start) for slot in serving[model] for start, end in spans.get(slot, ()) if start <= ended and end >= started]
            # The next request may meet a renewal of its own. That is another refusal, not the same one going on.
            busy = later is not None and any(start <= later[1] and end >= later[0] and (slot, start) not in of
                                             for slot in serving[model] for start, end in spans.get(slot, ()))
            # Whatever was charged to this provider while the request ran. A refusal charges nothing.
            charged = [share for one, share in shares(route.get("settled") or []) if one["provider"] == life.SLOTS[serving[model][0]].get("provider")
                       and started <= one["settledAt"] / 1000 <= ended + 0.05 and share]
            # It is this request's own unless another answer of the provider ended about then.
            other = any(row["step"] in ("end", "cut") and started - 2 <= row["at"] / 1000 <= ended + 0.05
                        and life.SLOTS[row["slot"]].get("provider") == life.SLOTS[serving[model][0]].get("provider")
                        for row in life.events(self.host, kind="turn"))
            told.append({"free": len(out) < len(serving[model]), "retry": bool(retry), "sent": bool(slots),
                         "tokens": any(one["input"] or one["status"] == "completed" for one in attempts or []), "charged": bool(charged) and not other,
                         "read": attempts is not None, "again": later is None or later[3] == 200 or busy, "model": model, "status": status,
                         "of": of})
            print("REFUSED", name, clock(started), "to", clock(ended), model, status, code, "Retry-After", retry, "|", when, "| next request",
                  None if later is None else (later[3], f"after {later[0] - started:.1f} s"), "| charged meanwhile", charged or "nothing")
            print("  journal rows near it, seconds from its start:", {slot: [(round(start - started, 3), round(end - started, 3))
                  for start, end in spans.get(slot, ()) if start - 5 <= ended and end + 5 >= started] for slot in serving[model]})
            print("  the pool recorded:", "nothing readable" if attempts is None else
                  [{key: value for key, value in one.items() if key != "id"} for one in attempts],
                  "(streams 0: refused before an account was chosen)", "| provider asked:", slots or "no")
            if at is not None:
                print("  locked", round(at - ended, 3), "s after the answer:", [
                    (one["account"], one["phase"], one["outcome"], round(one["since"] - started, 3)) for one in locked],
                    "| held for running answers:", [(one["account"], one["model"]) for one in route.get("active") or []],
                    "| resting:", [(one["account"], round(one["retryAt"] / 1000 - started, 1)) for one in route.get("cooldowns") or []])
            print("  last usage read, seconds before it:", {slot: round(started - max(
                (one["at"] / 1000 for one in life.events(self.host, kind="usage", slot=slot) if one["at"] / 1000 <= started),
                default=0), 1) for slot in serving[model]})
        print("SERVED BY", name, json.dumps(counts, sort_keys=True), "| looks that failed", self.blind)
        by = {model: [one for one in told if one["model"] == model] for model in serving}
        summary(name, serving, told, spans, since, self.rows[-1][1], gaps=self.gaps(since),
                sent={model: sum(one["sent"] for one in mine) for model, mine in by.items()},
                tokens={model: sum(one["tokens"] or one["charged"] for one in mine) for model, mine in by.items()})
