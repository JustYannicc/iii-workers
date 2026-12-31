"""Twenty times a second: what node's main loop and the helper programs of the Gateway and the writer do. Once a second: the disk.

Each connection between the two starts one short-lived python3 on each side, which has two seconds. A pool that stops for a moment
shows here whether node ran without a pause, waited for a processor or slept, which helper took long, and how long the disk needed.
"""
import os
from pathlib import Path
import re
import threading
import time

import observe

ROLES = {"gateway": "Gateway", "pools": "writer"}
EVERY, LATE, LIMIT = .05, .5, 1.95
TICK = os.sysconf("SC_CLK_TCK")


def stat(pid):
    """(name, processor ticks of its own, when it started in ticks since the machine's start) of a process."""
    text = Path(f"/proc/{pid}/stat").read_text()
    words = text.rsplit(")", 1)[1].split()
    return text.split("(", 1)[1].rsplit(")", 1)[0], int(words[11]) + int(words[12]), int(words[19])


def node_of(folder):
    """The process of this container that is node itself: the one with the most processor time."""
    found = []
    for pid in (folder / "cgroup.procs").read_text().split():
        try:
            name, used, _ = stat(pid)
        except (OSError, ValueError, IndexError):
            continue
        if name.startswith(("node", "MainThread")):
            found.append((used, pid))
    return max(found)[1] if found else None


class Closely(threading.Thread):
    def __init__(self, project):
        super().__init__(daemon=True)
        rows = observe.processes(project)
        self.folders = {role: Path(f"/sys/fs/cgroup/system.slice/docker-{rows[role]['Id']}.scope") for role in ROLES}
        self.nodes = {role: node_of(folder) for role, folder in self.folders.items()}
        # (time, ns it ran, ns it waited for a processor) of node's main thread.
        self.loops = {role: [] for role in ROLES}
        # (side, started, ended or None) of each helper that was seen. Those shorter than one look can be missed.
        self.helpers, self.alive, self.known = [], {}, {role: set() for role in ROLES}
        self.boot = time.time() - time.clock_gettime(time.CLOCK_BOOTTIME)
        self.stop = threading.Event()
        self.start()

    def look(self, now):
        for role, folder in self.folders.items():
            try:
                pids = set((folder / "cgroup.procs").read_text().split())
            except OSError:
                continue
            for pid in pids - self.known[role]:
                try:
                    name, _, began = stat(pid)
                except (OSError, ValueError, IndexError):
                    continue
                # A helper has node's name until it has become python3, so it is looked at again.
                if name.startswith("python"):
                    self.alive[role, pid] = self.boot + began / TICK
                    self.known[role].add(pid)
            for pid in self.known[role] - pids:
                self.helpers.append((role, self.alive.pop((role, pid)), now))
            self.known[role] &= pids
            try:
                ran, waited, _ = Path(f"/proc/{self.nodes[role]}/task/{self.nodes[role]}/schedstat").read_text().split()
                self.loops[role].append((now, int(ran), int(waited)))
            except (OSError, ValueError):
                pass

    def run(self):
        while not self.stop.wait(EVERY):
            self.look(time.time())

    def finish(self):
        self.stop.set()
        self.join(timeout=5)
        self.helpers += [(role, began, None) for (role, _), began in self.alive.items()]


class Disk(threading.Thread):
    """Each second one small file saved for good beside the database, and what the kernel says of its disks."""

    def __init__(self, folder):
        super().__init__(daemon=True)
        self.file, self.stop, self.saves, self.rows = Path(folder) / "probe", threading.Event(), [], []
        self.start()

    def run(self):
        threading.Thread(target=self.kernel, daemon=True).start()
        with self.file.open("wb", buffering=0) as file:
            while not self.stop.wait(1 - time.time() % 1):
                began = time.time()
                try:
                    os.pwrite(file.fileno(), os.urandom(4096), 0)
                    os.fsync(file.fileno())
                except OSError as error:
                    print("THE DISK PROBE FAILED", error.errno, flush=True)
                    return
                self.saves.append((began, round(1000 * (time.time() - began))))

    def kernel(self):
        while not self.stop.wait(1 - time.time() % 1):
            done = waited = 0
            for line in Path("/proc/diskstats").read_text().splitlines():
                words = line.split()
                if re.fullmatch(r"(sd[a-z]+|vd[a-z]+|nvme\d+n\d+)", words[2]):
                    # Reads, writes and flushes, and the ms each of them waited, added up.
                    done += int(words[3]) + int(words[7]) + (int(words[18]) if len(words) > 19 else 0)
                    waited += int(words[6]) + int(words[10]) + (int(words[19]) if len(words) > 19 else 0)
            full = re.search(r"full .* total=(\d+)", Path("/proc/pressure/io").read_text())
            self.rows.append((time.time(), done, waited, int(full[1]) / 1e6 if full else 0.0))


def loop_seconds(rows, since, until):
    """{second: (share it ran, share it waited for a processor, longest stretch it ran without a pause, longest it waited, ms)}. Pure.
    A stretch counts in the second in which it ends."""
    found, busy, starved = {}, 0.0, 0.0
    for (at, ran, waited), (then, more, longer) in zip(rows, rows[1:]):
        took = then - at
        if took <= 0:
            continue
        run, wait = (more - ran) / 1e9, (longer - waited) / 1e9
        busy = busy + took if run >= .9 * took else 0.0
        starved = starved + took if wait >= .9 * took else 0.0
        if since <= at < until:
            own = found.setdefault(int(at - since), [0.0, 0.0, 0, 0])
            own[0] += run
            own[1] += wait
            own[2], own[3] = max(own[2], round(1000 * busy)), max(own[3], round(1000 * starved))
    return {second: (round(run, 2), round(wait, 2), long, short) for second, (run, wait, long, short) in found.items()}


def late_helpers(rows, since, until, now, least=LATE):
    """The helpers that took at least so long: (side, started, ended, seconds), counted from `since`. Pure."""
    return sorted(((role, round(began - since, 2), None if ended is None else round(ended - since, 2), round((ended or now) - began, 2))
                   for role, began, ended in rows if began < until and (ended or now) > since and (ended or now) - began >= least), key=lambda row: row[1])


def disk_seconds(saves, rows, since, until):
    """{second: [ms of the probe's save, middle ms one request waited in the kernel, seconds in which everything waited for the disk]}. Pure."""
    found = {}
    for at, ms in saves:
        if since <= at < until:
            found.setdefault(int(at - since), [0, 0, 0.0])[0] = ms
    for (at, done, waited, full), (_, more, longer, fuller) in zip(rows, rows[1:]):
        if since <= at < until:
            own = found.setdefault(int(at - since), [0, 0, 0.0])
            own[1], own[2] = round((longer - waited) / max(1, more - done), 1), round(fuller - full, 2)
    return found


def figures(closely, disk, since, until, now):
    """A phase in figures. The longest of each, and at which second."""
    def most(rows, index):
        second = max(rows, key=lambda one: rows[one][index], default=None)
        return (rows[second][index], second) if second is not None else None

    loops = {role: loop_seconds(closely.loops[role], since, until) for role in ROLES}
    slow, saved = late_helpers(closely.helpers, since, until, now), disk_seconds(disk.saves, disk.rows, since, until)
    lives = {role: sorted(round(1000 * ((ended or now) - began)) for side, began, ended in closely.helpers if side == role and since <= began < until) for role in ROLES}
    return {
        **{f"{name}: node ran without a pause, longest ms and second": most(loops[role], 2) for role, name in ROLES.items()},
        **{f"{name}: node waited for a processor, longest ms and second": most(loops[role], 3) for role, name in ROLES.items()},
        **{f"{name}: helpers seen, ms median, 99 %, longest": (len(own), own[len(own) // 2], own[int(len(own) * .99)], own[-1]) if (own := lives[role]) else None for role, name in ROLES.items()},
        f"helpers of {LATE} s or more": len(slow), "of those that missed their 2 s": sum(row[3] >= LIMIT for row in slow),
        "saving one small file, longest ms and second": most(saved, 0), "one request at the disk, middle ms of the worst second": most(saved, 1),
        "everything waited for the disk, most seconds in one": most(saved, 2)}


def line(second, loops, disk):
    """One second of a trouble. Pure."""
    words = [f"{second:+4}  closely"]
    for role, name in ROLES.items():
        if own := loops[role].get(second):
            words.append(f"{name}'s node ran {own[0]} waited {own[1]}, without a pause {own[2]} ms, waited at a stretch {own[3]} ms")
    if own := disk.get(second):
        words.append(f"disk: save {own[0]} ms, a request {own[1]} ms, all waited {own[2]} s")
    return " | ".join(words)
