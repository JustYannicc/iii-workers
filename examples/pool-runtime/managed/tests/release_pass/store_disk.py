"""The disk under the database stands still for a while: what does a pool with ten new requests a second do, in both releases?

A machine did that by itself for four and a half seconds, and the pool refused nearly every new request until it was over. Here only the
database is on a disk of its own, which this job stops and lets go again for a fixed time. Everything else goes on. So a refusal that
comes with the pause and goes with it is caused by it, and both releases get exactly the same pauses on the same machine.

The shorter pauses come first, each twice, because a long one may end the pool. After each one the pool rests until everything is booked,
and every answer is compared with its record. Nothing here judges a pool. Red means only that it wasn't measured, for example because the
disk didn't stop as long as it should have. Readings and machine as in `store_long`.
"""
from collections import Counter
from contextlib import contextmanager
import json
import mmap
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time

import database
import first_start
import pool14
import store_long
from pool14 import key
from store_burst import PEOPLE
from store_long import RATE, around, ended, speed
from store_restarts import FAULTS, compare, settled
from store_quarter import by_second, send, tell, used
from watch_closely import figures

# Two orders of the shorter ones, each in half of the jobs, so that a length isn't always met by an equally old pool.
PAUSES = {1: (1, 2, 4.5, 8, 1, 2, 4.5, 8, 12, 12, 20), 2: (8, 4.5, 2, 1, 8, 4.5, 2, 1, 12, 12, 20)}
LEAD, REST = 10, 50
# A key lasts 15 minutes. Everybody gets a new one after this many pauses, while nobody sends, so that no sign-in meets a pause.
RENEW_AFTER, TRIES, AGAIN = 5, 3, 5
NAME, IMAGE, MOUNT, SIZE = "pooldisk", Path("/var/tmp/pooldisk.img"), Path("/mnt/pooldisk"), 6 << 30


def run(*line):
    return subprocess.run(line, check=True, capture_output=True, text=True, timeout=60).stdout.strip()


@contextmanager
def own_disk():
    """A file as a disk, with a layer between that can be stopped. Only on this disposable machine."""
    loop = None
    try:
        with IMAGE.open("wb") as file:
            file.truncate(SIZE)
        loop = run("losetup", "--find", "--show", str(IMAGE))
        run("dmsetup", "create", NAME, "--table", f"0 {run('blockdev', '--getsz', loop)} linear {loop} 0")
        run("mkfs.ext4", "-q", f"/dev/mapper/{NAME}")
        MOUNT.mkdir(mode=0o755, exist_ok=True)
        run("mount", f"/dev/mapper/{NAME}", str(MOUNT))
        MOUNT.chmod(0o755)
        yield
    finally:
        for line in (("dmsetup", "resume", NAME), ("umount", str(MOUNT)), ("dmsetup", "remove", "--retry", NAME), *([("losetup", "--detach", loop)] if loop else [])):
            result = subprocess.run(line, capture_output=True, text=True, timeout=60)
            if result.returncode:
                print("The disk was not put away:", " ".join(line[:2]), "exit", result.returncode, flush=True)
        IMAGE.unlink(missing_ok=True)


class Reading(threading.Thread):
    """One read past every cache, begun while the disk stands still. It shows from outside that reads wait too, not only saves."""

    def __init__(self):
        super().__init__(daemon=True)
        path = MOUNT / "read"
        if not path.exists():
            path.write_bytes(os.urandom(4096))
            run("sync", "-f", str(path))
        # Opened before the pause: only the read itself is to wait.
        self.file, self.took = os.open(path, os.O_RDONLY | os.O_DIRECT), None

    def run(self):
        began = time.time()
        with mmap.mmap(-1, 4096) as page:
            os.readv(self.file, [page])
        self.took = time.time() - began
        os.close(self.file)


def stand_still(seconds):
    """New reads and writes wait, none fails. Returns when it stopped, when it went on, and how long a read waited."""
    reading = Reading()
    # Without --nolockfs the file system would first save everything and then refuse even what needs no disk.
    run("dmsetup", "suspend", "--nolockfs", NAME)
    began = time.time()
    try:
        reading.start()
        time.sleep(seconds)
    finally:
        run("dmsetup", "resume", NAME)
    over = time.time()
    reading.join(timeout=30)
    return began, over, reading.took


@contextmanager
def on_own_disk(plain, *usual):
    """The test's database as always, but its folder is made on that disk. Nothing else is put there."""
    before, tempfile.tempdir = tempfile.tempdir, str(MOUNT)
    try:
        with plain(*usual) as value:
            tempfile.tempdir = before
            assert value[1].directory.is_relative_to(MOUNT), "The database is not on its own disk"
            yield value
    finally:
        tempfile.tempdir = before


def what_came(answers, began, over, rest):
    """The requests sent from the pause on until it was digested: (refusals, served, slowest first byte, second of the last refusal after the
    disk went on). Pure."""
    own = [a for a in answers if began - 1 <= a.asked < over + rest]
    bad = [a for a in own if not a.complete]
    return (dict(Counter(f"{a.status} {a.code}, Retry-After {a.retry_after}" for a in bad)), sum(a.complete for a in own), len(own),
            max((a.waited for a in own if a.complete), default=None), max((round(a.asked - over, 1) for a in bad), default=None))


def not_ready(changes, since, until):
    """When the Gateway said it isn't ready, and for how long: (seconds from `since`, seconds). Pure."""
    front = [(at, value) for at, what, value in changes if what == "front" and since <= at <= until]
    return [(round(at - since, 1), round((front[i + 1][0] if i + 1 < len(front) else until) - at, 1)) for i, (at, value) in enumerate(front) if value != 200]


def red_picture(refused, closed, busiest):
    """Does it look like the run of 31 December, 06:00 UTC? Each sign by itself. Pure."""
    return {"managed_unavailable with 5": refused.get("503 managed_unavailable, Retry-After 5", 0) > 0,
            "unavailable without a time": refused.get("503 unavailable, Retry-After None", 0) > 0,
            "Gateway not ready twice within 20 s": any(b[0] - a[0] <= 20 for a, b in zip(closed, closed[1:])),
            "Gateway above 1.5 processors": busiest > 1.5}


def new_faults(seen, before):
    """What is wrong in the records since the last look. Pure."""
    return {name: seen[name] - before.get(name, 0) for name in FAULTS if seen[name] != before.get(name, 0)}


def booked(pool, cluster, answers, before):
    """After a pause, with nobody asking: is every answer booked once? The records of both pools of a job are in one database."""
    rows, running = settled(cluster)
    seen = compare(rows, [row["tokens"] for row in pool.provider.events("turn")], [a.tokens for a in answers if a.complete])
    return {**{name: seen[name] for name in FAULTS}, "still open": running}, new_faults(seen, before), seen


def new_keys(people):
    """A new key for everybody. One sign-in that fails is tried again. The old keys stay until all new ones are there."""
    rows = []
    for number in range(1, PEOPLE + 1):
        for tries in range(1, TRIES + 1):
            at = time.time()
            try:
                rows.append((at, key(people.host) if number == 1 else key(people.host, f"proof-person-{number}")))
                break
            except Exception as error:  # noqa: BLE001 - told, and the last one ends the phase
                print("    A sign-in failed, try", tries, type(error).__name__, flush=True)
                if tries == TRIES:
                    raise
                time.sleep(AGAIN)
    people.rows = rows


def alive(pool):
    return pool.child.poll() is None


def disk_phase(cluster, pauses, everything, table, name, pool, people, seconds, base, prices, closely, disk):
    since, answers, seen = time.time(), [], []
    faults, _, _ = booked(pool, cluster, everything, {})
    table.note(f"{name}: records before the first pause", faults)
    print("    The phase began at", time.strftime("%H:%M:%S UTC", time.gmtime(since)), "and seconds are counted from there", flush=True)
    for number, length in enumerate(pauses, 1):
        if number == RENEW_AFTER + 1:
            before = people.ages()
            try:
                new_keys(people)
            except Exception as error:  # noqa: BLE001 - told as not measured: with the old keys every refusal would be for the wrong reason
                table.cell(f"{name}: new keys for everybody, the phase ends here without the pauses {pauses[number - 1:]}", False, type(error).__name__)
                break
            table.note(f"{name}: new keys, ages of the youngest and the oldest before and after, s", (before, people.ages()))
        own = []
        sender = threading.Thread(target=send, args=(people, RATE, time.time() + LEAD + length + REST, own), daemon=True)
        sender.start()
        time.sleep(LEAD)
        ages = people.ages()
        began, over, read = stand_still(length)
        sender.join()
        ended(own)
        ages = {"at the pause": ages, "at the end": people.ages()}
        answers += own
        everything += own
        seen.append((length, began, over))
        refused, served, asked, slowest, last = what_came(own, began, over, REST)
        longest = max((ms for at, ms in disk.saves if began - 1 <= at <= over), default=0)
        parts = used(seconds.rows, began - 1, over + REST)
        waiting = max((row[2] for row in by_second(own, began - 1, over + REST, time.time()).values()), default=0)
        closed = not_ready(pool.changes, began, over + REST)
        busiest = {role: max((row[0].get(role, 0) for row in parts.values()), default=0) for role in ("gateway", "pools", "access")}
        table.note(f"PAUSE of {length} s, {name}", {
            "served": f"{served} of {asked}", "refused": refused, "slowest first byte s": slowest, "last refusal sent, s after the disk went on": last, "most waiting": waiting,
            "Gateway not ready (s from the pause, for s)": closed, "processor, busiest second": busiest, "red run's picture": red_picture(refused, closed, busiest["gateway"]),
            "age of the youngest and the oldest key s": ages, "longest save ms": longest, "a read waited s": None if read is None else round(read, 2), "supervisor runs": alive(pool), "record": json.loads(first_start.CONTROL.read_bytes()).get("state"),
            "replaced by itself so far": json.loads(first_start.CONTROL.read_bytes()).get("launches"), "began at second": round(began - since)})
        table.cell(f"{name}, pause of {length} s at second {round(began - since)}: the disk stood still that long",
                   length <= over - began < length + 1 and longest >= 1000 * (length - 1.1) and read is not None and read >= length - .5,
                   (round(over - began, 2), longest, read))
        try:
            faults, new, whole = booked(pool, cluster, everything, faults)
            table.note(f"RECORDS after the pause of {length} s, {name}", {"new faults": new or "none", **whole, "still open": faults["still open"]})
        except Exception as error:  # noqa: BLE001 - told as not measured, the pauses go on
            table.cell(f"{name}: the records after the pause of {length} s could be read", False, type(error).__name__)
        if not alive(pool) or pool14.ended_for_good(pool, since):
            table.note(f"{name}: THE POOL ENDED FOR GOOD after a pause of", length)
            pool14.evidence(pool)
            break
    until = time.time()
    table.note(f"{name}: the writer's processors on average", speed(seconds.rows, since, until))
    table.cell(f"{name}: could be measured", tell(table, pool, name, answers, since, since, until, seconds, base), base.odd)
    table.note(f"{name}: node, helpers and disk", lambda: figures(closely, disk, since, until, time.time()))
    print("    The pauses (length, from second, to second):", [(length, round(a - since, 1), round(b - since, 1)) for length, a, b in seen], flush=True)
    around(name, pool, answers, since, until, seconds, base, closely, disk)


def exercise(work, host, tasks, installer, node_trust, first, number):
    plain, held, everything = database.provision, {}, []

    @contextmanager
    def provision(*usual):
        with on_own_disk(plain, *usual) as value:
            held["cluster"] = value[1]
            yield value

    database.provision = provision
    store_long.long_phase = lambda *usual: disk_phase(held["cluster"], PAUSES[number], everything, *usual)
    with own_disk():
        # The switch itself, before anything depends on it.
        began, over, read = stand_still(.5)
        assert .5 <= over - began < 1.5 and read is not None and read >= .4, "The disk can't be stopped here"
        store_long.exercise(work, host, tasks, installer, node_trust, first)
