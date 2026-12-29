"""One account's item is deleted in 1Password itself. Fourteen accounts, the packaged onepassword worker, and only
1Password's own client made up. The way back is the guide's: the engine alone, and the record set to empty."""
import json
import re
import time

import database
import first_start
import outside
import pool14
import routes
from cases import case, clean, finish
from pool14 import CODEX, Answer, command, key, said
from restore_steps import GUIDE, adapted, private, replaced, shell

PLAIN, SIGNED_OUT, SIGNED_OUT_LATER, RUNNING = "codex-c", "codex-d", "codex-b", "codex-a"
# With D246 only the account whose item is gone may be out. Before it the whole pool closes. True from the release on.
ONLY_THAT_ACCOUNT = True


def held(store, slot):
    """The items 1Password holds under this account's name, and whether each says that somebody took it out."""
    items = json.loads((store.folder / "items.json").read_bytes())
    return [bool(re.fullmatch(r"pool-v1\.empty\.[0-9a-f]{64}", item["value"])) for item in items.values()
            if item["title"] == "pool." + slot]


def delete_item(store, slot):
    """What a person does in 1Password. The pool is not told."""
    path = store.folder / "items.json"
    items, info = json.loads(path.read_bytes()), path.stat()
    kept = {ident: item for ident, item in items.items() if item["title"] != "pool." + slot}
    assert len(kept) == len(items) - 1
    fresh = path.with_name("items.by-hand")
    private(fresh, json.dumps(kept))
    pool14.os.chown(fresh, info.st_uid, info.st_gid)
    fresh.replace(path)
    print("Deleted in 1Password itself: the item of", slot)


def serves(pool, bearer, *, without=()):
    """Two long answers on each Codex account that should serve, one after the other."""
    since, tag = time.time(), pool14.secrets.token_hex(2)
    wanted = {slot: 2 for slot in CODEX if slot not in without}
    answers = {}
    for number in range(2 * len(wanted)):
        name = f"item{tag}{number}"
        answers[name] = Answer("codex", bearer, name)
        answers[name].started.wait(60)
    found = {}
    for row in pool.provider.events("turn", since=since):
        if row.get("stay") in answers:
            found[row["slot"]] = found.get(row["slot"], 0) + 1
    for name in answers:
        pool.provider.end(name)
    for answer in answers.values():
        answer.join(timeout=30)
    print("  Served by account", dict(sorted(found.items())), "complete", sum(a.complete for a in answers.values()))
    assert found == wanted and all(answer.complete for answer in answers.values())


def answer_of(words):
    """What a command says about the account. A warning about the administrator's own sign-in stands before it."""
    return words[words.find("Account "):] if "Account " in words else words


def status(host, slot):
    ended, words, _ = command(host, "admin", "status", slot)
    words = answer_of(words)
    assert ended == "ok", said(words)
    print("  Status of", slot, "|", said(words))
    return words


def sign_in(host, slot):
    ended, words, _ = command(host, "sign-in", slot)
    print("  Sign-in of", slot, ended, "|", said(answer_of(words)))
    return ended == "ok"


def connected(host, slot):
    for _ in range(8):
        if status(host, slot).startswith("Account connected."):
            return
        time.sleep(5)
    raise AssertionError("The new sign-in was never confirmed")


def set_empty(host, release, slot):
    """Section 4, steps 4, 5, 6 and 8, with the pool down."""
    engine = host / "engine"
    paths = host / "pool.env"
    private(paths, f"RELEASE={release}\nENGINE={engine}\n")
    adapted("the engine alone also gets the made-up 1Password's folder and the made-up provider's certificate")
    bootstrap = '  --mount "type=bind,source=$ENGINE/bootstrap,target=/private/onepassword/bootstrap,readonly" \\\n'
    text = replaced(GUIDE["engine-alone"], (bootstrap, bootstrap + "".join(
        f'  --mount "type=bind,source=$ENGINE/state/{name},target=/run/pool/state/{name}{mode}" \\\n'
        for name, mode in (("store", ""), ("usage.crt", ",readonly"), ("usage.key", ",readonly")))))
    setup = shell("engine-alone", text + '\nprintf "SETUP=%s\\n" "$SETUP"\n', cwd=release,
                  env={"POOL_ENV": str(paths)}).stdout
    setup = re.search(r"^SETUP=(/\S+)$", setup, re.M)[1]
    try:
        end = time.monotonic() + 180
        while True:
            answer = shell("status", GUIDE["store-status"], cwd=release, accept=range(256)).stdout
            if '"reachable": true' in answer or '"reachable":true' in answer:
                break
            assert time.monotonic() < end, "The 1Password worker was never reachable"
            time.sleep(2)
        line = replaced(GUIDE["empty-record"], ('"name":"pool.<slot>"', f'"name":"pool.{slot}"'))
        answer = json.loads(shell("empty-record", line, cwd=release).stdout)
        assert answer["consumers"] == ["pools"] and answer["backend"] == "onepassword"
        print("COMMAND THAT WORKED:", " ".join(line.replace("\\\n", " ").split()))
    finally:
        shell("engine-clean", GUIDE["engine-clean"], cwd=release, env={"SETUP": setup, "ENGINE": str(engine)})


def empty_running(release, engine, slot):
    """The guide's block for a pool that runs, with the one helper it uses."""
    block = replaced(GUIDE["empty-running"], ("pool.<slot>", f"pool.{slot}"))
    helper = ('pool_call() { docker exec "$ENGINE_ID" iii --no-update-check call "$@" '
              "--engine ws://127.0.0.1:39869 --no-follow; }\n")
    return json.loads(shell("empty-running", helper + block, cwd=release, env={"ENGINE_ID": engine}).stdout)


def refused_start(host, release, task):
    with pool14.started(host, release, task) as pool:
        result = pool.child.wait(timeout=480)
        text = pool.log.read_text()
        print("Start without the item: exit", result, "after seconds", round(time.time() - pool.began))
        assert result == 1 and "Managed pool ready" not in text and not (task / "ready").exists()
        print("   says:", [line[:160] for line in text.splitlines() if line.startswith("Managed task failed during ")])
        project = json.loads(first_start.CONTROL.read_bytes())["project"]
    if pool.control() != "stopped":
        outside.restart_by_hand(release, project)


def out(pool, bearer, slot, what):
    """After the writer had to look at the record again: is the whole pool closed, or only this account out?"""
    seen = []
    for _ in range(25):
        seen.append(pool.readyz())
        # A try at an account in doubt may close the pool for up to five seconds. Longer is the whole pool.
        if len(seen) >= 8 and 200 not in seen[-8:]:
            break
        time.sleep(1)
    whole = 200 not in seen[-8:]
    print("FINDING", what, "| the WHOLE pool closes" if whole else "| the pool stays ready", "| readiness by second", seen)
    if whole:
        assert not ONLY_THAT_ACCOUNT, "The whole pool closed"
        return
    serves(pool, bearer, without=(slot,))
    print("FINDING", what, "| only that account is out")


def way_back(host, release, tasks, failures, store, slot, *, name, status_after, during=None):
    """Refused start, record set to empty, start, new sign-in, one item."""
    with case(failures, f"{name}: a new start is refused", release=release):
        assert held(store, slot) == []
        refused_start(host, release, tasks / f"gone-{slot}")
    with case(failures, f"{name}: the record set to empty", release=release):
        set_empty(host, release, slot)
        assert held(store, slot) == [False]
        with pool14.started(host, release, tasks / f"emptied-{slot}") as pool:
            print("Ready after seconds", round(pool.ready(), 1), "with the record of", slot, "set to empty")
            pool.front()
            bearer = key(host)
            words = status(host, slot)
            serves(pool, bearer, without=(slot,))
            direct = sign_in(host, slot)
            print("FINDING", name, "| needs another disconnect before the sign-in:", not direct)
            if not direct:
                ended, said_then, _ = command(host, "admin", "disconnect", slot)
                print("  Repeated disconnect", ended, "|", said(answer_of(said_then)))
                assert ended == "ok" and sign_in(host, slot), "Still refused after the repeated disconnect"
            connected(host, slot)
            serves(pool, bearer)
            print("Items named after", slot, len(held(store, slot)))
            assert held(store, slot) == [False]
            assert words.startswith(status_after), "Another status than expected"
            assert direct is (slot == PLAIN), "The sign-in went another way than expected"
            if during:
                during(pool, bearer)
        if pool.control() != "stopped":
            clean(release)


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    store = pool14.Store(host)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca)
        with pool14.started(host, release, tasks / "first") as pool:
            pool.ready()
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            bearer = key(host)
            serves(pool, bearer)
            delete_item(store, PLAIN)
            with case(failures, "the running pool right after the deletion"):
                serves(pool, bearer)
            with case(failures, "the running pool once the record is due again"):
                pool.age(61)
                out(pool, bearer, PLAIN, "item deleted, record due")
        if pool.control() != "stopped":
            clean(release)

        def take_out_first(pool, _):
            ended, words, _ = command(host, "admin", "disconnect", SIGNED_OUT)
            assert ended == "ok", said(words)
            assert held(store, SIGNED_OUT) == [True]
            delete_item(store, SIGNED_OUT)

        def take_out_while_gone(pool, bearer):
            delete_item(store, SIGNED_OUT_LATER)
            ended, words, _ = command(host, "admin", "disconnect", SIGNED_OUT_LATER)
            print("FINDING sign-out while the item is gone:", ended, "|", said(words[words.find("Routing "):]))
            assert ended == "refused" and pool14.KEPT in words, "Not the expected answer"
            assert held(store, SIGNED_OUT_LATER) == [], "The sign-out wrote an item"
            out(pool, bearer, SIGNED_OUT_LATER, "signed out while the item is gone")

        def repair_running(pool, bearer):
            """The guide's first way: the record is written while the pool runs, and nothing is stopped."""
            delete_item(store, RUNNING)
            pool.age(61)
            out(pool, bearer, RUNNING, "item deleted, to be repaired in the running pool")
            answer = empty_running(release, pool.engine, RUNNING)
            assert answer["consumers"] == ["pools"] and answer["backend"] == "onepassword"
            assert held(store, RUNNING) == [False]
            assert status(host, RUNNING).startswith("Account disconnected."), "Another status than expected"
            serves(pool, bearer, without=(RUNNING,))
            assert sign_in(host, RUNNING), "The sign-in was refused"
            connected(host, RUNNING)
            serves(pool, bearer)
            assert held(store, RUNNING) == [False] and pool.child.poll() is None
            print("FINDING repaired in the running pool, without a stop")

        way_back(host, release, tasks, failures, store, PLAIN, name="account signed in",
                 status_after="Account disconnected.", during=take_out_first)
        if held(store, SIGNED_OUT):
            print("The second account was not prepared. Doing that now.")
            delete_item(store, SIGNED_OUT)
        way_back(host, release, tasks, failures, store, SIGNED_OUT, name="account taken out before the deletion",
                 status_after="Account disconnected by an administrator.", during=take_out_while_gone)
        if held(store, SIGNED_OUT_LATER):
            print("The third account was not prepared. Doing that now.")
            delete_item(store, SIGNED_OUT_LATER)
        way_back(host, release, tasks, failures, store, SIGNED_OUT_LATER, name="account signed out while the item was gone",
                 status_after="Account disconnecting.", during=repair_running)
        with case(failures, "a start after the repair in the running pool", release=release), \
                pool14.started(host, release, tasks / "after-repair") as pool:
            print("Ready after seconds", round(pool.ready(), 1))
            pool.front()
            serves(pool, key(host))
        every = {slot: len(held(store, slot)) for slot in pool14.SLOTS}
        print("Items for each account at the end", every)
        with case(failures, "exactly one item for each account"):
            assert set(every.values()) == {1}
    finish(failures)
