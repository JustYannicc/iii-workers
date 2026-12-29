"""The office route's program under its lock: offices, keys and programs go away while many new connections are made.

No firewall holds anything back in these cases. The recording of the engine's network, the provider's own list of
senders and the name server's log say whether something went past the offices.
"""
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from contextlib import contextmanager

import log_service

lab = None  # exercise.py itself, set by it before anything here runs


@contextmanager
def rushing(pool, seconds, members=6):
    """Both ways into the route at once: the worker's own port, and members through the whole pool."""
    rows, stop, key = [], threading.Event(), pool.key

    def member():
        while not stop.is_set():
            rows.append(pool.turn(key))

    child = subprocess.Popen(["docker", "exec", pool.engine(), "python3", "-c", (lab.HERE / "rush.py").read_text(),
                              str(seconds), "12", "19080", "chatgpt.com"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    threads = [threading.Thread(target=member, daemon=True) for _ in range(members)]
    for one in threads:
        one.start()
    found = {"members": rows}
    try:
        yield found
        out, error = child.communicate(timeout=seconds + 60)
        found["port"] = json.loads(out) if child.returncode == 0 else {"failed": error.strip()[-200:]}
    finally:
        stop.set()
        if child.poll() is None:
            child.kill()
        for one in threads:
            one.join(60)


def status(pool):
    return pool.ask("tailscale::egress::status", {"route": "office"})


@contextmanager
def behind_the_list(machine, pool, name):
    """The pool's host lets out only what the guide lists, without the log service of the route's program. Every container is
    recorded from the inside too, from its start to its stop."""
    if lab.PART != "office-lock":
        yield
        return
    since = time.time()
    machine.lab.closed()
    pool.every = True
    try:
        yield
    finally:
        pool.every = False
        rules = machine.lab.rules()
        machine.lab.open()
        machine.log.leave()
        lab.result("log-service", during=name, seconds=round(time.time() - since), **machine.log.found(since, time.time()), rules=rules)


def replaced(pool):
    """The writer loses its lease. The supervisor puts a new pool in its place by itself."""
    helper = pool.kit["replacements"]

    def record():
        return json.loads(helper.CONTROL.read_bytes())

    before = record()["launchOrdinal"]
    with helper.reject_renewal(pool.cluster, pool.token):
        lab.until(lambda: record()["launchOrdinal"] == before + 1, 200, "No replacement began")
    ready = pool.task.with_name(f"{pool.task.name}.restart-{before + 1}") / "ready"
    lab.until(lambda: ready.is_file() and ready.read_text().strip(), 260, "The replacement did not get ready")
    pool.token, pool.project = int(ready.read_text()), record()["project"]


def nobody_logs(machine, pool):
    """A start, serving, a replacement by itself and a stop, behind the list that leaves the log service out. The route comes up,
    and nothing on the host or in a container asks for that service. At the end somebody does, to show that it would be seen."""
    marks = []

    def mark(name):
        marks.append((name, time.time()))

    def asking(seconds):
        end = time.time() + seconds
        while time.time() < end:
            rows.append(pool.turn(pool.key))
            time.sleep(1)

    with lab.case("behind the list without the log service"):
        rows = []
        with behind_the_list(machine, pool, "start to stop"):
            mark("a start")
            with pool.running():
                pool.serving(120, "The pool never served behind the list")
                state = status(pool)
                mark("serving")
                asking(120)
                mark("an automatic replacement")
                replaced(pool)
                pool.serving(180, "The replacement never served behind the list")
                again = status(pool)
                mark("serving after it")
                asking(30)
                mark("a stop")
            mark("")
        for (name, since), (_, until) in zip(marks, marks[1:]):
            lab.result("log-service", during=name, seconds=round(until - since), **machine.log.found(since, until))
        known = pool.known(rows, "behind the list")
        lab.result("behind-the-list", route={key: state.get(key) for key in ("up", "locked", "reason")},
                   route_after_the_replacement={key: again.get(key) for key in ("up", "locked", "reason")}, **lab.waits(rows))
        assert all(one.get("up") and one.get("locked") for one in (state, again)), "The route did not come up under its lock"
        assert len([row for row in rows if not row["answered"]]) == len(known), "Requests failed although nothing was broken"
        found = machine.log.found()
        assert not found["host"] and not found["pools"], "Something asked for the log service"
        assert {*pool.kit["observe"].IDENTITIES, "gateway"} <= set(found["watched_inside"]), "Not every container was looked into"
        pool.no_way_past("behind-the-list", marks[0][1])
    with lab.case("the look for the log service can say yes"):
        seen, said = machine.log.control(pool.images["engine"])
        missing = log_service.complete(seen)
        lab.result("log-service-control", seen=seen, asker_said=said, missing=missing)
        assert not missing, "A question or a packet for the log service was not seen"


def view(rows, since):
    before, after = [r for r in rows if r["at"] < since], [r for r in rows if r["at"] >= since]
    good = [r["at"] - since for r in after if r["answered"]]
    gaps = [(b - a, a) for a, b in zip([0, *good], good)]
    return {"before": len(before), "answered_before": len([r for r in before if r["answered"]]), "after": len(after),
            "answered_after": len(good), "longest_pause": round(max(gaps)[0], 1) if gaps else None,
            **{key: value for key, value in lab.waits(after).items() if key != "asked"},
            "each_not_answered": [[round(r["at"] - since, 1), r["status"], r.get("word"), r["seconds"]] for r in after if not r["answered"]][:80]}


def past(machine, pool, name, since):
    """What the made-up provider and the recording saw from the pool's own address. Judged by no_way_past."""
    direct = [row for row in pool.site.rows("provider", since) if row["from"] not in (*lab.OFFICES, lab.UNLISTED)]
    packets = [row for one in pool.recorders for row in one.past_the_exits(since)]
    lab.result("past", during=name, connections_at_the_provider=len(direct), packets=len(packets))


def struck(machine, pool, name, strike, heal, repair=None, says=None, locked=True, judged=True, previous=None):
    """Something happens to the office in use, or to the pool's own node, in the middle of a rush."""
    first, second = machine.exits
    with lab.case(name):
        since, broken = time.time(), False
        try:
            for one in machine.exits:
                lab.online(machine, one)
            with pool.running(previous=previous):
                try:
                    pool.serving(120, "The pool never served before the test")
                    pool.prefer(first.name)
                    before = status(pool)
                    pool.renew(60)
                    since = time.time()
                    with rushing(pool, 60) as rush:
                        time.sleep(8)
                        struck_at, broken = time.time(), True
                        strike()
                        time.sleep(45)
                        during = status(pool)
                    seen = view(rush["members"], struck_at)
                    lab.result("struck", what=name, members=seen, port=rush["port"], locked=before.get("locked"),
                               route={key: during.get(key) for key in ("up", "reason", "locked", "daemon", "exit_node")},
                               left_through=pool.left_through(since), **lab.story(pool, since))
                    past(machine, pool, name, since)
                    assert bool(before.get("locked")) == locked, "The route's lock is not as this release has it"
                    assert seen["answered_before"] >= 20 and rush["port"].get("asked", 0) >= 300, "Too little was asked to prove anything"
                    assert says is None or says in (during.get("reason") or ""), "The route does not say why it is down"
                    assert not repair or not during.get("up"), "The route stayed up"
                finally:
                    # Also when a check above has failed: the cases that follow start from a route that works.
                    if repair and broken:
                        repair()
                healed_at = time.time()
                pool.serving(150, "The pool never served again")
                lab.result("serves-again", what=name, seconds=round(time.time() - healed_at, 1))
        finally:
            heal()
            if judged:
                pool.no_way_past("struck: " + name, since)


def give_new_key(machine, pool):
    """The guide's own block: a new one-time key is stored while the pool runs."""
    keys = machine.work / "new-key"
    keys.mkdir(mode=0o700)
    try:
        (keys / "tailscale-key").touch(mode=0o600)
        (keys / "tailscale-key").write_text(machine.control.key("tag:pool") + "\n")
        done = subprocess.run(["bash", "-c", (lab.HERE / "sections/new-key.sh").read_text()], capture_output=True, text=True,
                              timeout=60, env={**os.environ, "KEYS": str(keys), "ENGINE_ID": pool.engine()})
    finally:
        shutil.rmtree(keys)
    assert done.returncode == 0, "The new key was not stored"


def ident(machine, name=None, tag=None):
    found = [one["id"] for one in machine.control.nodes()
             if (name and one.get("given_name") == name) or (tag and tag in (one.get("tags") or one.get("forced_tags") or []))]
    assert len(found) == 1, "Not one such machine"
    return str(found[0])


def join_again(machine, office):
    """An office's machine signs in anew, as its owner would do it."""
    office.tailscale("up", "--force-reauth", "--auth-key=" + machine.control.key("tag:exit"), "--hostname=" + office.name,
                     "--advertise-exit-node", "--accept-dns=false", "--timeout=60s")
    lab.until(lambda: any(node.get("given_name") == office.name and node.get("online") for node in machine.control.nodes()),
              90, "An office never came back")
    time.sleep(3)


def offices(machine, pool, **how):
    """The three ways an office is taken away in Tailscale itself."""
    first = machine.exits[0]
    call = machine.control.call
    struck(machine, pool, "the office's key expires" + how.pop("suffix", ""),
           lambda: call("nodes", "expire", "--identifier", ident(machine, first.name), "--force"),
           lambda: join_again(machine, first), **how)


def run(machine, pool):
    first, second = machine.exits
    call = machine.control.call
    nobody_logs(machine, pool)
    ordinary(machine, pool)
    offices(machine, pool)
    struck(machine, pool, "the office's approval is withdrawn",
           lambda: call("nodes", "approve-routes", "--identifier", ident(machine, first.name), "--routes", ""),
           lambda: call("nodes", "approve-routes", "--identifier", ident(machine, first.name), "--routes", "0.0.0.0/0,::/0"))
    struck(machine, pool, "the office is deleted",
           lambda: call("nodes", "delete", "--identifier", ident(machine, first.name), "--force"),
           lambda: join_again(machine, first))
    struck(machine, pool, "the route's program is killed", lambda: kill_program(pool), lambda: None)
    struck(machine, pool, "the route's node is stopped by hand", lambda: node(pool, "down"), lambda: None, repair=lambda: start_node(pool))
    struck(machine, pool, "the network asks for logs", lambda: machine.control.flow_logs(True), lambda: machine.control.flow_logs(False),
           repair=lambda: machine.control.flow_logs(False), says="network flow logs")
    signed_out(machine, pool)
    wrong_office(machine, pool)


def programs(pool):
    rows = [line.split(None, 1) for line in lab.run("docker", "top", pool.engine(), "-eo", "pid,args").splitlines()[1:]]
    return [int(pid) for pid, args in rows if args.split()[0].endswith("tailscaled")]


def kill_program(pool):
    found = programs(pool)
    assert len(found) == 1, "Not one such program"
    os.kill(found[0], signal.SIGKILL)


def node(pool, *args):
    socket = "/opt/pool/project/data/tailscale-egress/office/tailscaled.sock"
    lab.run("docker", "exec", pool.engine(), "tailscale", "--socket=" + socket, *args)


def start_node(pool):
    """Whoever stopped the node starts it again. The worker then gives it its office."""
    node(pool, "up", "--reset", "--hostname=pool-office-route", "--accept-dns=true", "--shields-up", "--timeout=60s")


def pace(pool, release):
    """How long a new connection takes, at two rates. The same machine, office and provider for each release."""
    found = {}
    for rate, seconds in ((10, 60), (40, 80)):
        out = lab.run("docker", "exec", pool.engine(), "python3", "-c", (lab.HERE / "burst.py").read_text(),
                      rate, seconds, 19080, "chatgpt.com", 443, "tls", timeout=seconds + 90)
        found[f"{rate} a second"] = json.loads(out)
    lab.result("pace", release=release, **found)
    return found


def ordinary(machine, pool, minutes=20):
    """Nothing is broken. Members ask one request after the other, and nothing may close the route even for a moment.

    Once a minute the engine's list of name servers is written anew with the same content, as a host does it.
    """
    with lab.case(f"{minutes} ordinary minutes"):
        since = time.time()
        with pool.running():
            pool.serving(120, "The pool never served before the test")
            rows, changes, stop, since = [], [], threading.Event(), time.time()
            path = lab.run("docker", "inspect", "--format", "{{.ResolvConfPath}}", pool.engine())

            def member():
                while not stop.is_set():
                    rows.append(pool.turn(pool.key))
                    stop.wait(0.5)

            def follow():
                while not stop.is_set():
                    state = status(pool)
                    now = [state.get("up"), state.get("locked"), (state.get("exit_node") or {}).get("name"), state.get("reason"), state.get("since")]
                    if not changes or changes[-1][1:] != now:
                        changes.append([round(time.time() - since, 1), *now])
                    stop.wait(0.3)

            threads = [threading.Thread(target=one, daemon=True) for one in (member, member, follow)]
            for one in threads:
                one.start()
            rewritten = 0
            while time.time() < since + minutes * 60:
                time.sleep(60)
                pool.renew(480)
                with open(path, "r+") as file:
                    text = file.read()
                    file.seek(0)
                    file.truncate()
                    time.sleep(0.05)
                    file.write(text)
                rewritten += 1
            stop.set()
            for one in threads:
                one.join(60)
            failed = [row for row in rows if not row["answered"]]
            known = pool.known(rows, "ordinary minutes")
            times = sorted(row["seconds"] for row in rows)
            lab.result("ordinary", asked=len(rows), failed=len(failed), failed_by_the_known_fault=len(known), each_failed=failed[:20],
                       route_changes=changes, list_rewritten=rewritten, middle=times[len(times) // 2], slowest=times[-1],
                       codes=lab.waits(rows)["codes"])
            assert len(changes) == 1 and changes[0][1:3] == [True, True], "The route closed although nothing was broken"
            assert len(rows) >= minutes * 60 and len(failed) == len(known), "Requests failed although nothing was broken"
        pool.no_way_past("ordinary", since)


def signed_out(machine, pool):
    """The pool's own node loses its sign-in during a rush, and gets a new key as the guide says."""
    with lab.case("the pool's own node is signed out and gets a new key"):
        since = time.time()
        with pool.running():
            pool.serving(120, "The pool never served before the test")
            pool.renew(60)
            since = time.time()
            with rushing(pool, 40) as rush:
                time.sleep(8)
                struck_at = time.time()
                machine.control.call("nodes", "expire", "--identifier", ident(machine, tag="tag:pool"))
                time.sleep(25)
                during = status(pool)
            lab.result("struck", what="signed out", members=view(rush["members"], struck_at), port=rush["port"],
                       route={key: during.get(key) for key in ("up", "reason", "locked", "daemon")})
            past(machine, pool, "signed out", since)
            # Without it no later start would serve: the key it has was used on the first one.
            give_new_key(machine, pool)
            stored = time.time()
            pool.serving(240, "The pool never served with the new key")
            lab.result("serves-again", what="signed out", seconds=round(time.time() - stored, 1))
            assert not during.get("up"), "The route stayed up"
        pool.no_way_past("struck: signed out", since)


def wrong_office(machine, pool):
    """The office is changed while it is being checked, and the new one is dead. It must never count as working."""
    first, second = machine.exits
    with lab.case("a dead office is chosen during a check"):
        since, wrong, tries = time.time(), [], []
        try:
            for one in machine.exits:
                lab.online(machine, one)
            with pool.running():
                pool.serving(120, "The pool never served before the test")
                for number in range(8):
                    machine.lab.cut(second.name, down=False)
                    lab.online(machine, second)
                    pool.prefer(first.name)
                    checks, stop = [], threading.Event()

                    def ask():
                        while not stop.is_set():
                            checks.append((time.time(), pool.ask("tailscale::egress::verify", {"route": "office"}, timeout=40)))

                    askers = [threading.Thread(target=ask, daemon=True) for _ in range(3)]
                    machine.lab.cut(second.name)
                    for one in askers:
                        one.start()
                        time.sleep(0.15 + 0.11 * number)
                    moved = time.time()
                    pool.ask("tailscale::egress::use", {"route": "office", "exit_node": second.name, "hold_minutes": 5}, timeout=30)
                    while time.time() < moved + 14:
                        state = status(pool)
                        if state.get("up") and (state.get("exit_node") or {}).get("name") == second.name:
                            wrong.append(["up", number, round(time.time() - moved, 2)])
                        time.sleep(0.3)
                    stop.set()
                    for one in askers:
                        one.join(60)
                    good = [round(at - moved, 2) for at, one in checks if one.get("ok") and one.get("exit_node") == second.name]
                    tries.append({"checks": len(checks), "said_ok_for_the_dead_one": good})
                    wrong += [["ok", number, at] for at in good]
                    pool.ask("tailscale::egress::use", {"route": "office", "exit_node": None}, timeout=30)
                lab.result("wrong-office", tries=tries, wrong=wrong[:20])
                assert not wrong, "A dead office counted as working"
        finally:
            machine.lab.cut(second.name, down=False)
            lab.online(machine, second)
            pool.no_way_past("wrong-office", since)


def upgrade(machine, pool, old, new, digest):
    """An installed second release is upgraded, taken back and upgraded again, on the same data. Nobody edits a file."""
    kept = pool.host / "engine/config/default-tailscale.yaml"
    seed = pool.host / "engine/tailscale.yaml"
    # Each worker writes the entry's own description anew when it starts. The settings are what follows `value:`.
    settings = lambda: [kept.read_text().split("\nvalue:")[1], seed.read_text()]
    stored = settings()
    shutil.copyfile(digest[0], pool.host / "copy-1.tar.gz")
    previous, node_id = {"sha256": digest[1]}, []

    def identity():
        """The node as the control server knows it. A new sign-in would make another one of it, or ask for a key."""
        socket = "/opt/pool/project/data/tailscale-egress/office/tailscaled.sock"
        return json.loads(lab.run("docker", "exec", pool.engine(), "tailscale", "--socket=" + socket, "status", "--json",
                                  "--peers=false"))["Self"]["ID"]

    def step(name, release, locked, **how):
        with lab.case(name):
            since = time.time()
            pool.release = release
            with pool.running(**how):
                pool.serving(180, "The pool never served")
                state = status(pool)
                said = None
                if release is old:
                    done = subprocess.run(["python3", "-IBS", "managed/office_lock.py"], cwd=new, capture_output=True, text=True, timeout=60)
                    # What it read of the running pool: how much the network asks, and the port of the address page.
                    read = subprocess.run(["python3", "-IBS", "-c", "import sys; sys.path.insert(0, '.')\nfrom managed import office_lock\n"
                                           "asked, page = office_lock.running()\nprint(len(asked), page)"],
                                          cwd=new, capture_output=True, text=True, timeout=60)
                    said = {"exit": done.returncode, "said": (done.stdout + done.stderr).strip()[-300:],
                            "read": (read.stdout or read.stderr[-200:]).split()}
                same = settings() == stored
                node_id.append(identity())
                lab.result("upgrade-step", step=name, up=state.get("up"), locked=state.get("locked"), settings_unchanged=same, node=node_id[-1],
                           asked_before_the_stop=said, **lab.story(pool, since))
                if name in ("the second release serves", "upgraded"):
                    pace(pool, "older" if release is old else "new")
                assert state.get("up") and bool(state.get("locked")) == locked, "Another lock than this release has"
                assert same, "The stored settings changed"
                assert len(set(node_id)) == 1, "The node signed in anew"
                assert said is None or said["exit"] == 0 and "can run the release" in said["said"] and said["read"][1:] == ["443"], "The check before the stop"
            pool.no_way_past(name, since)

    step("the second release serves", old, False)
    step("upgraded", new, True, previous=previous)
    step("back on the same data", old, False)
    step("upgraded again", new, True, previous=previous)
    # What the release that is installed today does in the same moment, for comparison. Reported, not judged.
    pool.release = old
    pool.no_way_past("both releases in turn")
    offices(machine, pool, suffix=", second release", locked=False, judged=False)
    # What that release let past counts against nothing that follows.
    pool.judged_from, pool.names_from = time.time(), pool.names()
    pool.release = new
    offices(machine, pool, suffix=", after the upgrade", previous=previous)
