"""One short closing of each kind in an installed pool: the terminal names it, the history holds it in words that the first release
accepts, nobody is sent a message, and the pool still replaces itself afterwards."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import time

import host_observer
import lab
import locked
from build import run
from cases import finish
from pool import reader
from without import ROUTE, missing

HERE = Path(__file__).resolve().parent
# In front of docker and node on this disposable host. A look whose name stands in the file takes longer than its limit.
SLOW = """#!/bin/bash
name=other
case " $* " in
  *" ledger::status "*) name=ledger ;;
  *" inspect "*"{{.State.Status}} {{.RestartCount}}"*) name=containers ;;
  *generation.mjs*) name=lease ;;
esac
if [ "$(cat @FILE@ 2>/dev/null)" = "$name" ]; then sleep 9; fi
exec @REAL@ "$@"
"""


def slow_down(host):
    file = host / "slow-look"
    for name in ("docker", "node"):
        wrapper = host / "bin" / name
        # The host already has a node of its own there, which trusts the test's certificates.
        real = wrapper.rename(wrapper.with_name(name + "-itself")) if wrapper.exists() else shutil.which(name)
        wrapper.write_text(SLOW.replace("@FILE@", str(file)).replace("@REAL@", str(real)))
        wrapper.chmod(0o500)
    return file


def history():
    return json.loads((host_observer.OPERATOR / "host.json").read_bytes())


def first_release_reads():
    """The format check of the release that somebody would go back to, over the file as it is now."""
    code = "import json,sys; sys.path.insert(0,sys.argv[1]); from managed import host_schema; host_schema.validate(json.load(open(sys.argv[2])))"
    path = host_observer.OPERATOR / "host.json"
    return subprocess.run(["python3", "-IBSc", code, HERE / "first-release", path], capture_output=True, text=True, check=False)


def key(row):
    return tuple(row[part] for part in ("state", "cause", "stage", "service"))


def closing(pool, title, begin, end, words, row):
    ready, lines = pool.live() / "ready", len(pool.log.read_text().splitlines())
    # Older closings drop out of the history, so only what is newer than this counts.
    known = history()["eventSequence"]

    def written():
        return len([one for one in history()["history"] if key(one) == row and one["eventSequence"] > known])

    print("CLOSING", title, flush=True)
    began = time.monotonic()
    begin()
    try:
        lab.wait(lambda: not ready.exists(), 60, "The pool did not close")
        closed = time.monotonic()
        # The line follows within the same look.
        lab.wait(lambda: words in pool.log.read_text().split("\n", lines)[-1], 15, "The terminal does not name it")
    finally:
        end()
    lab.wait(ready.exists, 90, "The pool did not open again")
    opened = time.monotonic()
    time.sleep(7)
    said = [line for line in pool.log.read_text().splitlines()[lines:] if line.startswith(("Admission", "Every serving", "Managed", "Waiting"))]
    print("  closed after seconds", round(closed - began, 1), "for", round(opened - closed, 1), "terminal", said)
    print("  record", pool.state(), "new rows of this kind", written())
    assert any(line.startswith("Admission is closed: ") and words in line for line in said), "The terminal does not name it"
    assert "Every serving check answers again." in said and pool.state() == "active"
    assert written() == 1, "The history does not hold it once"
    reads = first_release_reads()
    print("  the first release reads this history:", reads.returncode == 0, reads.stderr.strip()[-200:])
    assert reads.returncode == 0
    assert pool.child.poll() is None and int(ready.read_text()) == pool.token, "It is no longer the same pool"


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    wall = lab.Firewall()
    wall.close()
    traffic = lab.Traffic()
    with locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
        mail = reader(pool, "private-" + secrets.token_hex(12))
        locked.first(pool)
        pool.stop()
        file = slow_down(host)

        def slow(name):
            return lambda: file.write_text(name), lambda: file.unlink(missing_ok=True)

        route, database = missing(wall, pool, ROUTE), wall.without("database")
        lost, late = ("failure", "readiness_lost", "detection"), ("failure", "command_timeout")
        kinds = [
            ("Pools is not ready", route.__enter__, lambda: route.__exit__(None, None, None), "Pools is not ready", (*lost, "pools")),
            ("the database is away", database.__enter__, lambda: database.__exit__(None, None, None),
             "the database could not be used", ("failure", "generation_unverified", "detection", None)),
            ("Ledger answers too slowly", *slow("ledger"), "the answer from Ledger took too long", (*late, "detection", "ledger")),
            ("Docker answers too slowly", *slow("containers"), "the look at the containers took too long", (*late, "inspect", None)),
            ("the lease check is too slow", *slow("lease"), "the look at the lease took too long", (*late, "database", None)),
        ]
        with pool.step(failures, "every closing has a name"):
            pool.start()
            locked.turn_again(pool, cluster, 120)
            launched, told = json.loads(locked.replacements.CONTROL.read_bytes())["launchOrdinal"], len(mail.texts())
            for kind in kinds:
                closing(pool, *kind)
            locked.turn_again(pool, cluster, 120)
            now = json.loads(locked.replacements.CONTROL.read_bytes())["launchOrdinal"]
            print("Replacements meanwhile", now - launched, "messages", mail.kinds()[told:])
            assert now == launched and len(mail.texts()) == told, "A short closing counted or was sent to somebody"
            report = json.loads(subprocess.run(["python3", "-IBS", "managed/signals.py", "--operator-state", str(host_observer.OPERATOR)],
                                               cwd=pool.release, capture_output=True, text=True, timeout=20, check=True).stdout)
            said = [(row["cause"], row["stage"], row["service"], row.get("explanation")) for row in report["history"]
                    if row["cause"] in ("readiness_lost", "generation_unverified", "command_timeout")]
            for row in said:
                print("  the report says", *row)
            assert said and all(row[3] for row in said), "The report does not explain a closing"
        with pool.step(failures, "the pool still replaces itself"):
            pool.recover()
            locked.replaced(pool, cluster, mail)
            locked.turn_again(pool, cluster, 120)
            rows = history()["history"]
            print("The history after the replacement", [(row["state"], row["cause"], row["service"]) for row in rows])
            assert first_release_reads().returncode == 0
            closing(pool, "Ledger once more, after the replacement", *slow("ledger"), "the answer from Ledger took too long",
                    (*late, "detection", "ledger"))
            assert any(row["state"] == "restart_recovered" for row in history()["history"]), "The replacement is gone from the history"
        if pool.child.poll() is None:
            pool.stop()
        print("Containers left", run("docker", "ps", "-q").split() or "none", "umask", oct(os.umask(0o077)))
    finish(failures)
