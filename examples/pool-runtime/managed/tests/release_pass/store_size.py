"""The pilot's size on ARM64: fourteen accounts with 68 limits. Start, declaration, figures, load and store requests."""
from collections import Counter
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

import database
import gateway
import inside_panels
import observe
import pool14
import routes
import sampling
import store_figures
from cases import case, finish
from pool14 import SLOTS, WINDOWS, every_account, key, once, provider_of, total
from store_states import MINUTE, Table

DAY = 86_400_000
# The earlier release of the line, whose own code writes the four weeks.
EARLIER = Path("/opt/earlier/release")


class Load(threading.Thread):
    """Memory and processor use of every part, as the kernel counts them."""

    def __init__(self, project, limits):
        super().__init__(daemon=True)
        self.limits, self.stop, self.began = limits, threading.Event(), time.monotonic()
        self.groups = {role: Path(f"/sys/fs/cgroup/system.slice/docker-{row['Id']}.scope")
                       for role, row in observe.processes(project).items()}
        self.own, self.busy, self.last, self.memory = Counter(), Counter(), {}, {role: [] for role in self.groups}
        self.first = {role: self.cpu(role) for role in self.groups}
        self.start()

    def cpu(self, role):
        return {name: int(value) for name, value in
                (line.split() for line in (self.groups[role] / "cpu.stat").read_text().splitlines())}

    def run(self):
        while not self.stop.wait(2):
            for role, group in self.groups.items():
                try:
                    anon = re.search(r"^anon (\d+)$", (group / "memory.stat").read_text(), re.M)
                    used, now = self.cpu(role)["usage_usec"], time.monotonic()
                except OSError:
                    continue
                self.own[role] = max(self.own[role], int(anon[1]) >> 20)
                self.memory[role].append((time.monotonic() - self.began, int(anon[1]) >> 20))
                if role in self.last:
                    before, at = self.last[role]
                    self.busy[role] = max(self.busy[role], round((used - before) / (now - at) / 1e6, 2))
                self.last[role] = (used, now)

    def growth(self, table):
        """Own memory in each minute, the middle value. A slow leak grows on when the load no longer does."""
        for role, rows in sorted(self.memory.items()):
            minutes = {}
            for at, used in rows:
                minutes.setdefault(int(at // 60), []).append(used)
            middle = [sorted(used)[len(used) // 2] for _, used in sorted(minutes.items())]
            table.note(f"{role}: own memory in MiB, minute by minute, the last one after the load", middle)

    def finish(self, table):
        self.stop.set()
        self.join(timeout=10)
        seconds = time.monotonic() - self.began
        for role in sorted(self.groups):
            limit = self.limits[role]
            try:
                now, peak = self.cpu(role), int((self.groups[role] / "memory.peak").read_text()) >> 20
            except OSError:
                table.cell(f"{role} still runs after the load", False, "its container is gone, so there are no figures")
                continue
            held = now.get("nr_throttled", 0) - self.first[role].get("nr_throttled", 0)
            average = (now["usage_usec"] - self.first[role]["usage_usec"]) / seconds / 1e6
            table.cell(f"{role} within its limits", self.own[role] < 0.8 * limit["memoryMiB"],
                       f"own memory at most {self.own[role]} of {limit['memoryMiB']} MiB, with file cache {peak}. "
                       f"Processor at most {self.busy[role]} of {limit['cpus']}, on average {average:.2f}, "
                       f"slowed down {held} times")


def cutoff_now():
    now = time.time_ns() // 1_000_000
    return (now - DAY // 4) // DAY * DAY


def declare(host, pool, table):
    """The guide's draft, compared with a list written here, then installed."""
    start = time.time_ns() // 1_000_000
    end = start + 30 * DAY
    line = sampling.draft_command(pool.project, start, end)
    began, until = time.time(), time.monotonic() + 200
    while True:
        try:
            sampling.check_draft(pool.release, line)
            break
        except subprocess.CalledProcessError:
            assert time.monotonic() < until, "The packaged draft check never passed"
            time.sleep(3)
    draft = host / "inputs/draft.json"
    subprocess.run([*line, "--output", draft], cwd=pool.release, capture_output=True, check=True, timeout=60)
    rows = {row["account"]: row for row in json.loads(draft.read_bytes())["accounts"]}
    # What differs, by name. The order of the models means nothing.
    wrong = sorted({f"{slot}: {what}" for slot in set(rows) | set(SLOTS) for what, same in (
        [("missing or unknown", False)] if slot not in rows or slot not in SLOTS else [
            ("bucket", rows[slot]["bucket"] == "quota-" + slot), ("provider", rows[slot]["provider"] == provider_of(slot)),
            ("models", sorted(model["model"] for model in rows[slot]["models"]) == sorted(pool14.MODELS[provider_of(slot)])),
            ("limits", sorted(rows[slot]["claudeWindows"]) == WINDOWS if provider_of(slot) == "claude"
             else "codexWindows" not in rows[slot])]) if not same})
    first = rows.get(SLOTS[0], {})
    table.cell("draft and declaration of 14 accounts and 68 limits", not wrong, (
        f"{round(time.time() - began)} s", wrong[:6], wrong and {name: first.get(name) for name in ("bucket", "models", "claudeWindows")}))
    draft.rename(host / "inputs/expected-inventory.json")
    (host / "provision/sampler.dsn").rename(host / "inputs/sampler.dsn")


def seed(host, cutoff, weeks):
    """`weeks`: which of the four weeks in pool14.mjs."""
    began = time.monotonic()
    source = (Path(__file__).with_name("seed14.mjs")).read_bytes()

    def step(name):
        env = dict(os.environ, POOL_NAME=database.POOL, POOL_WATCH_ALIAS_FILE=str(host / "inputs/watch-alias.key"),
                   PROOF_INPUTS=str(host / "inputs"), PROOF_CUTOFF=str(cutoff), PROOF_STEP=name,
                   PROOF_SEED=weeks)
        child = subprocess.Popen(["node", "--input-type=module", "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, cwd=EARLIER / "workers/pools", env=env)
        child.stdin.write(source)
        child.stdin.close()
        return name, child

    def done(rows):
        for name, child in rows:
            out = child.stdout.read()
            assert child.wait(timeout=600) == 0 and f"SEEDED {name}".encode() in out, "Seeding failed: " + name

    done([step("people")])
    done([step(name) for name in ("usage", "0", "1", "2", "3")])
    print("Four weeks for 14 accounts written in seconds", round(time.monotonic() - began))


def reading(cluster):
    """How long the database has worked on Watch's stored readings so far, in ms, and how often it was asked."""
    return json.loads(cluster.admin("""SELECT json_build_array(coalesce(sum(total_exec_time), 0), coalesce(sum(calls), 0))
        FROM pg_stat_statements WHERE query ILIKE '%watch_readings%'
        AND dbid = (SELECT oid FROM pg_database WHERE datname = 'managed');"""))


def figures(pool, table, name, cluster, seed):
    """The page's questions, timed, and their figures against the count by hand in `size`."""
    before = reading(cluster)
    line = inside_panels.command(pool.project)
    line[-1] = Path(__file__).with_name("panels14.mjs")
    result = subprocess.run(line, stdin=subprocess.DEVNULL, capture_output=True, timeout=900)
    rows = [json.loads(row.removeprefix("FIGURES ")) for row in result.stdout.decode("utf-8", "replace").splitlines()
            if row.startswith("FIGURES ")]
    for row in rows:
        if row["name"] == "planning status":
            table.note(f"{name}: planning status", row.get("answer", row.get("error")))
            continue
        # Watch gives a page 20 seconds and its own minute plan 25.
        worked = "answer" in row and "learning" not in json.dumps(row["answer"])
        seen = f"{row['seconds']} s, told busy for {row['busy']} s before, {row.get('answer', row.get('error'))}"
        table.cell(f"{name}: {row['name']}", worked and row["seconds"] < 20, seen)
    store_figures.compare(table, name, seed, {row["name"]: json.dumps(row.get("answer", row.get("error"))) for row in rows})
    after = reading(cluster)
    table.note(f"{name}: of all that the database worked on stored readings", f"{round(after[0] - before[0])} ms, "
               f"asked {round(after[1] - before[1])} times")
    assert result.returncode == 0 and len(rows) == 4, "The questions did not all get an answer"


def settled_start(host, pool, check, candidate, table, *, seeded):
    """The first start of a pool whose fourteen sign-ins are all due."""
    number = len(SLOTS)
    table.note("first start: seconds to ready", round(pool.ready(), 1))
    check(pool.project, candidate.images, directory_only=True, seeded=seeded)
    pool.front()
    end = time.time() + 5 * MINUTE
    while len({row["slot"] for row in pool.provider.events("renewal")}) < number and time.time() < end:
        time.sleep(2)
    time.sleep(20)
    renewals = Counter(row["slot"] for row in pool.provider.events("renewal"))
    table.cell("all fourteen sign-ins renewed once", renewals == {slot: 1 for slot in SLOTS}
               and not pool.provider.events("reused"), f"accounts {len(renewals)}, renewals {total(renewals)}")
    asked = pool.store.count(pool.began)
    # Worked out from the renewals that were seen: each makes two items and deletes two, and nothing else writes. A record
    # is read twice at the start and six times for its renewal, once more if somebody asks for it in the middle. Lookups
    # vary, but one for each account is the most.
    renewed = total(renewals)
    table.cell("requests of a start in which all renew", asked["create"] == asked["delete"] == 2 * renewed
               and asked["read"] <= 2 * number + 7 * renewed and asked["vaults"] <= number,
               f"{total(asked)}. {dict(asked)}. Allowed for {renewed} renewals: {2 * renewed} created and deleted, at most "
               f"{2 * number + 7 * renewed} reads and {number} lookups")


def setting(work, host, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    print("Machine", os.cpu_count(), "processors", os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") >> 20, "MiB")
    return ca, candidate, candidate.directory, []


def size(work, host, tasks, installer, node_trust, *, job="size"):
    """The short part: starts, declaration, dial and forecast, load. The figures of figures.json, counted by hand for three people:

    Claude, `size`: 24 x 12 requests in four weeks on each of ten accounts, 72 a week. Each takes 0.8 % of the common week,
    so 57.6 % of it are used and the dial says 42. The three need 10 x 57.6 / 80 = 7.2, so 8 accounts, and 10 are there.
    20 more people make 23, who need 7.2 x 23 / 3 = 55.2, so 56.
    Claude, `unused`: the same on nine accounts, 51.84 % of ten weeks: the dial says 48, and 23 people need 49.7, so 50.
    ChatGPT: five requests a day, six days a week, each 5.2 % of a week: 156 % for three people. With 20 % kept back they
    need 1.95, so 2 accounts, and 23 people 14.95, so 15. Each takes 45 % of five hours, and an account that gets the
    second one within five hours has 10 % left, which is the dial.
    """
    ca, candidate, release, failures = setting(work, host, installer, node_trust)
    table, store, cutoff = Table(job, failures), pool14.Store(host), cutoff_now()
    limits = json.loads((host / "limits.json").read_bytes())
    number = len(SLOTS)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, lifetimes={slot: 100 * MINUTE for slot in SLOTS},
                       week_starts_on=(time.gmtime(cutoff // 1000).tm_wday + 1) % 7)
        with case(failures, "first start, renewals and declaration", release=release), \
                pool14.started(host, release, tasks / "first") as pool:
            settled_start(host, pool, check, candidate, table, seeded=True)
            declare(host, pool, table)
            every_account(pool, key(host))
        seed(host, cutoff, job)

        with case(failures, "pool in the pilot's size", release=release), \
                pool14.started(host, release, tasks / "pilot", "--sampling-inputs") as pool:
            table.note("start with readings: seconds to ready", round(pool.ready(), 1))
            pool.front()
            load = Load(pool.project, limits)
            at = gateway.sample(release, pool.task, int((pool.task / "ready").stat().st_mtime * 1000))
            inside_panels.wait_for_tick(pool.task, at)
            asked = store.count(pool.began)
            # A start reads each record twice, never more or less: that is the pool's own promise and stays exact. All
            # records are asked for at once, and each may look the vault up before the first answer is remembered. So the
            # lookups vary, 2 to 10 in the starts seen so far, but there can't be more than one for each account.
            table.cell("requests of one start", asked["read"] == 2 * number and asked["vaults"] <= number,
                       f"{total(asked)}. {dict(asked)}. Allowed: exactly {2 * number} reads and at most {number} lookups")
            with case(failures, "request on each account"):
                every_account(pool, key(host))
            with case(failures, "requests in the same moment"):
                for number in (1, 5, 14, 28, 56):
                    table.note("requests in the same moment",
                               lambda number=number: pool14.burst(pool, key(host), number))
                    time.sleep(3)
            # Four times each with nothing else running, and four times while people work.
            for turn in range(1, 5):
                with case(failures, f"figures, quiet, time {turn}"):
                    figures(pool, table, f"quiet {turn}", cluster, job)
            with case(failures, "figures under load"):
                held, quiet, seen = pool14.fill(pool, key(host), name="busy"), threading.Event(), []
                bearer = key(host)
                # Two on each account are all the places there are. One of them ends, so that short ones find a place.
                for rows in held.values():
                    word, answer = rows.pop()
                    pool.provider.end(word)
                    answer.join(timeout=30)

                def requests():
                    while not quiet.wait(0.4):
                        seen.append(pool14.Answer("claude" if len(seen) % 4 else "codex", bearer))

                worker = threading.Thread(target=requests, daemon=True)
                worker.start()
                try:
                    for turn in range(1, 5):
                        with case(failures, f"figures, under load, time {turn}"):
                            figures(pool, table, f"under load {turn}", cluster, job)
                finally:
                    quiet.set()
                    worker.join()
                _, complete, ending = pool14.end_answers(pool, held)
                for answer in seen:
                    answer.join(timeout=60)
                served = sum(answer.complete for answer in seen)
                table.cell("answers during the figures", complete == ending and served == len(seen),
                           f"{complete} of {ending} long and {served} of {len(seen)} short ones complete. The others: "
                           + str(dict(Counter(f"{answer.status} {answer.code}" for answer in seen if not answer.complete))))
            report = pool.report()
            shape = report.get("usageShape", {})
            table.cell("operator report", report.get("inventoryEvidence", {}).get("state") == "available"
                       and sorted(shape.get("checked", [])) == ["claude", "codex"] and not shape.get("codes"),
                       (shape, report.get("secretStore")))
            table.cell("readings go on", sampling.status(release, pool.task).startswith("Sampling recorded"),
                       "last reading recorded")
            load.finish(table)
    table.sign_ins()
    finish(failures)


def hour(work, host, tasks, installer, node_trust):
    """What an ordinary hour with fourteen accounts asks of the store. It really takes an hour."""
    ca, candidate, release, failures = setting(work, host, installer, node_trust)
    table, number = Table("hour", failures), len(SLOTS)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, lifetimes={slot: 100 * MINUTE for slot in SLOTS})
        with case(failures, "an ordinary hour", release=release), \
                pool14.started(host, release, tasks / "hour") as pool:
            settled_start(host, pool, check, candidate, table, seeded=False)
            began = time.time()
            bearer, taken, statuses = key(host), time.time(), Counter()
            while time.time() < began + 60 * MINUTE:
                if time.time() - taken > 10 * MINUTE:
                    bearer, taken = key(host), time.time()
                statuses.update(once(provider, bearer) for provider in pool14.MODELS)
                time.sleep(28)
            asked = pool.store.count(began, began + 60 * MINUTE)
            # Each record is read again after 45 minutes, so once or twice in an hour. The vault is looked up every ten
            # minutes, which can fall into this hour once more than it has tens. Nothing writes.
            lookups = 60 // 10 + 1
            table.cell("requests of an ordinary hour", number <= asked["read"] <= 2 * number and asked["vaults"] <= lookups
                       and total(asked) == asked["read"] + asked["vaults"], f"{total(asked)}. {dict(asked)}. Allowed: "
                       f"{number} to {2 * number} reads, at most {lookups} lookups, nothing written")
            table.cell("requests of members in that hour", set(statuses) == {200}, dict(statuses))
    table.sign_ins()
    finish(failures)
