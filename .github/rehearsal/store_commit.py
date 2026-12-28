"""A renewal whose second write hangs: the provider has handed out the new sign-in, and the store never answers.

The write is lost, or it lands and only its answer is lost. Does the account go on, and does the new sign-in arrive in
the end? And when an administrator signs the account out meanwhile: nothing that lands late may ever bring it back.
"""
import json
import re
import time

import database
import pool14
import routes
from cases import case, finish
from pool14 import KEPT, SLOTS, command, every_account, key, plain, said
from store_states import MINUTE, Table

LOST, LANDED = "silent", "landed"
# What the pool itself writes for an account that was signed out, and what the command then says.
MARKER, OUT = "the empty marker", "disconnected by an administrator"
WORDS = {LOST: "write lost", LANDED: "write landed, answer lost"}
RENEWALS = (("codex-d", LOST), ("codex-c", LANDED))
# The first administrator repeats the sign-out as the command says. The second never does, and the pool restarts.
REPEATED, FORGOTTEN = ("claude-i", LANDED), ("claude-j", LOST)
# Twenty minutes left of eighty: due at once, however the pool spreads its renewals.
DUE = [20 * MINUTE, 60 * MINUTE]
# A request without an answer ends after five minutes. What waited behind it runs then.
HANG = 5 * MINUTE


def journal(cluster, slot):
    """What the pool's own record says of the account's last change."""
    row = cluster.admin(f"""SELECT coalesce((SELECT row_to_json(found) FROM (
        SELECT phase, outcome, reconciled_at IS NOT NULL AS reconciled FROM public.pool_account_audit
        WHERE pool = 'proof' AND account = '{slot}' ORDER BY started_at DESC LIMIT 1) found), '{{}}'::json);""",
                        db="managed")
    return json.loads(row)


def stored(pool, slot):
    """What the secrets worker's list points to for this account, and how many other items carry its name."""
    items = json.loads((pool.store.folder / "items.json").read_bytes())
    records = json.loads((pool.host / "engine/vault/vault.json").read_bytes())["secrets"]
    current = records["pool." + slot]["backend"]["reference"].split("/")[1]
    value = items.get(current, {}).get("value")
    if value is None:
        kind = "no item"
    elif re.fullmatch(r"pool-v1\.empty\.[a-f0-9]{64}", value):
        kind = MARKER
    else:
        kind = "a sign-in"
    spare = [ident for ident, item in items.items() if item["title"] == "pool." + slot and ident != current]
    return {"points to": kind, "spare items": len(spare)}


def serving(pool, bearer):
    held = pool14.fill(pool, bearer, name="look" + str(int(time.time()))[-5:])
    pool14.end_answers(pool, held)
    return set(held)


def hang(pool, slot, how):
    """Make the account's renewal due and let the store's writes hang between its two writes. When that was."""
    pool.provider.settings(storeWritesAfterRenewal={slot: how})
    since = time.time()
    pool14.replace_record(pool, slot, DUE)
    while not (seen := pool.provider.events("renewal", slot, since=since)):
        assert time.time() < since + 8 * MINUTE, "The renewal never came"
        time.sleep(0.5)
    print("The provider renewed", slot, "after seconds", round(seen[0]["at"] / 1000 - since))
    return seen[0]["at"] / 1000


def look(pool, cluster, slot, began, history, out):
    """One look at the account and at everybody else."""
    now = round(time.time() - began)
    there = serving(pool, key(pool.host))
    words = {"serves": slot in there, "others out": sorted(set(SLOTS) - there - {slot} - out),
             "ready": pool.last.get("front"), "store": pool.last.get("store"),
             "status": plain(command(pool.host, "admin", "status", slot)[1]), "journal": journal(cluster, slot),
             "stored": stored(pool, slot)}
    if not history or history[-1][1] != words:
        history.append((now, words))
        print("  after seconds", now, json.dumps(words))
    return words


def store_is_back(pool, began):
    # It is well again after a minute. Only what already hangs does not know.
    time.sleep(max(0, began + MINUTE - time.time()))
    pool.store.behave()


def renewal(pool, table, cluster, slot, how, out):
    """Nobody interferes. The account goes on in the end, or a person is told."""
    name = f"renewal, {WORDS[how]}"
    began, history = hang(pool, slot, how), []
    store_is_back(pool, began)
    gone = again = None
    while time.time() < began + 11 * MINUTE:
        words, now = look(pool, cluster, slot, began, history, out), round(time.time() - began)
        if words["others out"]:
            table.cell(f"{name}: the other accounts serve", False, f"second {now}, out {words['others out']}")
        if not words["serves"] and gone is None:
            gone = now
        if words["serves"] and gone is not None:
            again = now
            break
        time.sleep(30)
    last = history[-1][1]
    table.note(f"{name}: out from second, serves again from second", (gone, again))
    table.note(f"{name}: requests at the store", dict(pool.store.count(began)))
    table.note(f"{name}: in the store at the end", last["stored"])
    renewals = len(pool.provider.events("renewal", slot))
    table.cell(f"{name}: renewed once, no refresh token used twice", renewals == 1
               and not pool.provider.events("reused"), f"renewals {renewals}")
    table.cell(f"{name}: it serves in the end, or its status says uncertain",
               last["serves"] or "uncertain" in last["status"], last["status"])
    if not last["serves"]:
        out.add(slot)


def never_back(pool, table, name, slot, signed_out):
    counts = {what: len(pool.provider.events(what, slot, since=signed_out)) for what in ("turn", "renewal")}
    table.cell(f"{name}: no request and no renewal reached the provider since the sign-out", not any(counts.values()),
               counts)


def signed_out_meanwhile(pool, table, cluster, slot, how, out, *, repeat):
    """An administrator signs the account out while the renewal's second write hangs."""
    name = f"sign-out meanwhile, {WORDS[how]}"
    began, history = hang(pool, slot, how), []
    time.sleep(10)
    pool14.pace("administrator")
    ended, words, _ = command(pool.host, "admin", "disconnect", slot, paced=True)
    signed_out = time.time()
    out.add(slot)
    table.cell(f"{name}: the sign-out is done, or says that it is not", ended == "ok" or KEPT in words
               or "Disconnect unconfirmed" in words, f"{ended}: {said(words)}")
    store_is_back(pool, began)
    finished = ended == "ok"
    while time.time() < began + HANG + 4 * MINUTE:
        look(pool, cluster, slot, began, history, out)
        if repeat and not finished and time.time() > began + HANG + 30:
            ended, words, _ = command(pool.host, "admin", "disconnect", slot)
            finished = ended == "ok"
            table.note(f"{name}: repeated after {round(time.time() - began)} s", f"{ended}: {said(words)}")
        time.sleep(20)
    last = history[-1][1]
    if repeat:
        # The hang is over for minutes by now, so whatever waited behind it has landed.
        table.cell(f"{name}: the repeated sign-out finishes and stays", finished and OUT in last["status"],
                   (last["status"], last["journal"]))
        table.cell(f"{name}: the store's list points to the empty marker, not to the late sign-in",
                   last["stored"]["points to"] == MARKER, last["stored"])
    else:
        table.note(f"{name}: in the store, sign-out never repeated", last["stored"])
    table.cell(f"{name}: the account stays out after the hang", not any(row["serves"] for _, row in history),
               last["status"])
    never_back(pool, table, name, slot, signed_out)
    return signed_out


def after_restart(pool, table, cluster, signed_out, out):
    """A new writer reads everything anew. It must come to the same end."""
    table.note("after the restart: seconds to ready", round(pool.ready(), 1))
    pool.front()
    # Longer than two rounds of the minute's readings.
    time.sleep(150)
    there = serving(pool, key(pool.host))
    for slot, _ in RENEWALS:
        table.note(f"after the restart: {slot}", {"serves": slot in there, "journal": journal(cluster, slot),
                                                "stored": stored(pool, slot)})
    table.cell("after the restart: the accounts that served still do", set(SLOTS) - out <= there,
               f"accounts {len(there)}, out before {sorted(out)}")
    for slot, how in (REPEATED, FORGOTTEN):
        name = f"after the restart, {'repeated' if (slot, how) == REPEATED else 'forgotten'} sign-out"
        _, words, _ = command(pool.host, "admin", "status", slot)
        right = OUT in words or (slot == FORGOTTEN[0] and KEPT in words)
        table.cell(f"{name}: the account stays out", slot not in there and right,
                   (said(words), journal(cluster, slot), stored(pool, slot)))
        never_back(pool, table, name, slot, signed_out[slot])
        ended, words, _ = command(pool.host, "admin", "disconnect", slot)
        done = plain(command(pool.host, "admin", "status", slot)[1])
        table.cell(f"{name}: signing out once more finishes it", ended == "ok" and OUT in done
                   and stored(pool, slot)["points to"] == MARKER, (said(words), done, stored(pool, slot)))
        ended, words, _ = command(pool.host, "sign-in", slot)
        table.cell(f"{name}: a new sign-in works", ended == "ok", said(words))
    time.sleep(75)
    there = serving(pool, key(pool.host))
    table.cell("after the restart: both serve on their new sign-in", {REPEATED[0], FORGOTTEN[0]} <= there,
               f"accounts {len(there)}")
    table.cell("no refresh token was used twice", not pool.provider.events("reused"),
               len(pool.provider.events("reused")))


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table, signed_out, out = Table("commit", failures), {}, set()
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca)
        with case(failures, "a renewal's second write hangs", release=release), \
                pool14.started(host, release, tasks / "commit") as pool:
            print("Ready after seconds", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            with case(failures, "a request on each account"):
                every_account(pool, key(host))
            # The case that must never go wrong comes first.
            for (slot, how), repeat in ((REPEATED, True), (FORGOTTEN, False)):
                with case(failures, f"{slot}: signed out meanwhile, {WORDS[how]}"):
                    signed_out[slot] = signed_out_meanwhile(pool, table, cluster, slot, how, out, repeat=repeat)
            for slot, how in RENEWALS:
                with case(failures, f"{slot}: {WORDS[how]}"):
                    renewal(pool, table, cluster, slot, how, out)
        with case(failures, "the same accounts after a clean stop and start", release=release), \
                pool14.started(host, release, tasks / "after") as pool:
            after_restart(pool, table, cluster, signed_out, out)
    table.sign_ins()
    finish(failures)
