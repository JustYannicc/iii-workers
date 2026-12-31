"""Counts Watch's regular captures against the minutes in which the writer ran, and lists every lost one with its time.

A pool takes one regular capture a minute, at second 1. One lost capture costs a pool its exact number for weeks, and nothing
else says so. `counted` wraps the test's database: it notes when each writer started and ended, and counts once at the end,
over the whole job. It only writes down. A job that disturbs nothing asks `lost` itself and judges it."""
from contextlib import contextmanager
import json
import os
import subprocess
import tempfile
import time

MINUTE = 60_000
# A writer needs a moment until its first regular capture, and the minute of its end may stay without one.
ROWS = """SELECT coalesce(json_agg(json_build_array(at_ms, coalesce(payload::jsonb->>'unavailable', '') = 'true') ORDER BY at_ms), '[]')
  FROM public.watch_readings WHERE at_ms >= {since} AND payload::jsonb->>'regular' = 'true';"""


def clock(ms):
    return time.strftime("%H:%M:%S", time.gmtime(ms / 1000))


def slot(at):
    """The minute a regular capture belongs to: it is due at second 1."""
    return (at - 1000) // MINUTE


def compare(rows, spans):
    """rows: (at_ms, unavailable). spans: (start, end) of each writer in ms. Between the first and the last capture of one
    writer every minute has to have one. (minutes that count, [lost], [unavailable])"""
    due, gone, bare = 0, [], []
    for start, end in spans:
        own = [(at, empty) for at, empty in rows if start <= at <= end]
        if len(own) < 2:
            continue
        have = {slot(at) for at, _ in own}
        first, last = min(have), max(have)
        due += last - first + 1
        gone += [(minute * MINUTE) + 1000 for minute in range(first, last + 1) if minute not in have]
        bare += [at for at, empty in own if empty]
    return due, gone, bare


def stored(cluster, since):
    return json.loads(cluster.admin(ROWS.format(since=int(since)), db="managed"))


def lost(cluster, since):
    """For a pool that runs undisturbed since then (ms): the minutes that count and the lost ones."""
    due, gone, _ = compare(stored(cluster, since), [(since, time.time() * 1000)])
    return due, gone


def spans_of(lines, now):
    """Start and end of each writer from `docker events`."""
    running, spans = {}, []
    for line in lines:
        try:
            at, action, ident, service = line.split(" ", 3)
        except ValueError:
            continue
        if service.strip() != "pools":
            continue
        ms = int(at) / 1e6
        if action == "start":
            running[ident] = ms
        elif action == "die" and ident in running:
            spans.append((running.pop(ident), ms))
    return sorted(spans + [(start, now) for start in running.values()])


def report(cluster, since, spans):
    due, gone, bare = compare(stored(cluster, since), spans)
    if due:
        print("REGULAR CAPTURES | minutes with a writer", due, "| lost", len(gone), [clock(at) for at in gone],
              "| without any account's reading", len(bare), "| writers", len(spans), flush=True)


def program(name):
    """The program itself. Some jobs put a script of the same name in front of it, which would start it as `docker` again."""
    for folder in os.get_exec_path():
        path = os.path.join(folder, name)
        if os.access(path, os.X_OK) and os.path.isfile(path):
            with open(path, "rb") as file:
                if file.read(4) == b"\x7fELF":
                    return path
    raise FileNotFoundError(name)


def counted(provision):
    @contextmanager
    def wrapped(*args, **more):
        since = time.time() * 1000
        with tempfile.TemporaryFile("w+") as out, tempfile.TemporaryDirectory() as own:
            # Under a name of its own: the guide's restart by hand waits until no process called `docker` runs.
            listener = os.path.join(own, "count-captures")
            os.symlink(program("docker"), listener)
            events = subprocess.Popen(
                [listener, "events", "--filter", "type=container", "--filter", "event=start", "--filter", "event=die", "--format",
                 "{{.TimeNano}} {{.Action}} {{.Actor.ID}} {{index .Actor.Attributes \"com.docker.compose.service\"}}"], stdout=out, stderr=subprocess.DEVNULL)
            try:
                with provision(*args, **more) as given:
                    try:
                        yield given
                    finally:
                        # Whatever goes wrong here never makes a job red.
                        try:
                            out.seek(0)
                            report(given[1], since, spans_of(out.read().splitlines(), time.time() * 1000))
                        except Exception as error:
                            print("REGULAR CAPTURES | not counted:", type(error).__name__, flush=True)
            finally:
                events.kill()
                events.wait()
    return wrapped
