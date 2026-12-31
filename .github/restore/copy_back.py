"""The database with its logins and the pool's files are copied, everything is lost, and the copy comes back into an empty cluster and
an empty ENGINE. Once by a superuser, once by an administrator who has only CREATEROLE and CREATEDB.

Every command is printed as a person types it, with its exit code and its last two lines. A password is never part of one.

Four clusters, one after the other on one address, so that no file of the pool has to change:
  1  set up by a superuser. The pool runs in it, serves and stops. The superuser copies it.
  2  empty, the superuser brings everything back. Checked, started, serves.
  3  set up by the small administrator, with the same content and never started. The small administrator copies it.
  4  empty, the small administrator brings everything back. Checked, started, serves.
The pool's files are copied once, after the stop, and come back twice into an empty ENGINE.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time

import database
import fixtures
import inside_calls
import observe
import routes
import sampling
from build import run
from cases import case, finish, open_front, wait_ready
from restore_people import Address, Person, models, turn
from restore_steps import (GUIDE, QUARTER, Backup, Database, Recovery, backup_minute, create_logins, facts, generation, initialize,
                           new_cluster, restore_in_two, rights, same_rights, shell, two_lists)

SMALL = "dba"
MEMBER = "proof-member"
KEPT = ("state", "vault", "config", "data", "engine-used")

DUMP = 'pg_dump -Fc -d managed -f "$COPY/managed.dump"\n'
LOGINS = 'pg_dumpall --roles-only -f "$COPY/roles.sql"\n'
LOGINS_SMALL = 'pg_dumpall --roles-only --no-role-passwords -f "$COPY/roles.sql"\n'
FILES = 'tar --numeric-owner -cpf "$COPY/engine.tar" -C "$ENGINE" state vault config data engine-used\n'
# Asked by the guide's thread. When a new pool begins to count, and whether somebody was answered before that.
COUNTS_FROM = """psql -X -v ON_ERROR_STOP=1 -d managed <<'SQL'
SELECT to_timestamp(first_bucket / 1000) AS counts_from FROM public.gateway_usage_progress;
SQL
"""
TOO_EARLY = """psql -X -v ON_ERROR_STOP=1 -d managed <<'SQL'
SELECT count(*) AS answered_too_early FROM public.ledger_attempts WHERE bucket < (SELECT first_bucket FROM public.gateway_usage_progress);
SQL
"""
# The other case without a second pool: one booking lies a quarter too early, is counted, and everything is rolled back.
MADE_UP_EARLY = """psql -X -v ON_ERROR_STOP=1 -d managed <<'SQL'
BEGIN;
UPDATE public.ledger_attempts SET bucket = (SELECT first_bucket FROM public.gateway_usage_progress) - 900000
  WHERE delivery = (SELECT delivery FROM public.ledger_attempts LIMIT 1);
SELECT count(*) AS answered_too_early FROM public.ledger_attempts WHERE bucket < (SELECT first_bucket FROM public.gateway_usage_progress);
ROLLBACK;
SQL
"""
CUSTODY = 'cp -p "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml" "$CUSTODIAN/"\n'

# The new cluster has its own first login. Everything else comes from the copy, with its passwords.
LOGINS_BACK = """grep -vE '^(CREATE|ALTER) ROLE postgres[ ;]' "$COPY/roles.sql" > "$COPY/pool-roles.sql"
psql -X -v ON_ERROR_STOP=1 -d postgres -f "$COPY/pool-roles.sql"
"""
DATABASE_BACK = 'pg_restore --exit-on-error --create -d postgres "$COPY/managed.dump"\n'
# Only a superuser may repeat attributes such as NOSUPERUSER, even to say no. The names and LOGIN or NOLOGIN are enough.
LOGINS_BACK_SMALL = r"""sed -nE 's/^ALTER ROLE (pool_[a-z]+) WITH .* (LOGIN|NOLOGIN) .*/CREATE ROLE \1 \2;/p' "$COPY/roles.sql" > "$COPY/pool-roles.sql"
psql -X -v ON_ERROR_STOP=1 -d postgres -f "$COPY/pool-roles.sql"
"""
PASSWORDS_FILE = r"""python3 -IBS - "$INPUTS" "$OWNER_FILE" "$READER_FILE" > "$COPY/passwords.sql" <<'PY'
import json, sys
from pathlib import Path
from urllib.parse import unquote, urlsplit
inputs, *more = map(Path, sys.argv[1:])
urls = [path.read_text().strip() for path in (*sorted(inputs.glob("*.dsn")), *more)]
urls.append(json.loads((inputs / "access.json").read_text())["databaseUrl"])
for url in urls:
    part = urlsplit(url)
    word = unquote(part.password).replace("'", "''")
    print(f"ALTER ROLE {part.username} PASSWORD '{word}';")
PY
"""
PASSWORDS_BACK = """psql -X -v ON_ERROR_STOP=1 -d postgres -f "$COPY/passwords.sql"
rm "$COPY/passwords.sql"
"""
FILES_BACK = """install -d -m 700 "$ENGINE"
tar --numeric-owner -xpf "$COPY/engine.tar" -C "$ENGINE"
cp -p "$CUSTODIAN/secrets.key" "$CUSTODIAN/tailscale.yaml" "$ENGINE/"
"""


class Hands:
    """Two people: whoever runs the database, and root on the pool's host. Both type into Bash."""

    def __init__(self, host, recovery):
        # Outside the pool's own directories, which nobody but root may even pass through.
        self.folder, self.host = Path(tempfile.mkdtemp(prefix="managed-copies-")), host
        self.folder.chmod(0o711)
        self.custodian = self.folder / "custodian"
        self.custodian.mkdir(mode=0o700)
        self.env = {"ENGINE": str(host / "engine"), "INPUTS": str(host / "inputs"), "CUSTODIAN": str(self.custodian),
                    "OWNER_FILE": str(host / "provision/owner.dsn"), "READER_FILE": str(recovery.private / "reader.dsn")}
        self.copy = None

    def copy_to(self, name):
        """A private directory for one copy. The database lead's own programs write there."""
        self.copy = self.folder / name
        self.copy.mkdir(mode=0o700)
        run("chown", "postgres:postgres", self.copy)

    def secrets(self):
        texts = [path.read_text() for path in (*(self.host / "inputs").glob("*.dsn"), self.host / "provision/owner.dsn",
                                               Path(self.env["READER_FILE"])) if path.exists()]
        texts.append(json.loads((self.host / "inputs/access.json").read_bytes())["databaseUrl"])
        return {match[1] for text in texts if (match := re.search(r"://[^:]+:([^@]+)@", text))}

    def told(self, title, who, text, result, accept):
        """The command as typed, its exit code and its last two lines. A line that could hold a secret is left out and said."""
        lines = [line for line in (result.stdout + result.stderr).splitlines() if line.strip()][-2:]
        known = self.secrets()
        assert not any(word in text for word in known), "A command holds a password"
        shown = [line if not any(word in line for word in known) and not re.search(r"[0-9a-fA-F]{32}|SCRAM-SHA|PASSWORD '", line)
                 else "(a line that is not shown)" for line in lines]
        print(f"COMMAND {title} | typed by {who}")
        for line in text.splitlines():
            print("  $", line)
        print("  exit", result.returncode, "| last lines:", shown or "nothing", flush=True)
        assert result.returncode in accept, f"{title} ended with {result.returncode}"

    def lead(self, title, text, cluster, *, accept=(0,), more=None):
        """The database lead, with the administrator's login in the usual PG variables."""
        env = {"COPY": str(self.copy), "PATH": f"{database.PG_BIN}:{os.defpath}", "PGHOST": str(cluster.sockets), "PGPORT": str(cluster.port),
               "PGUSER": cluster.administrator, **(more or {})}
        result = subprocess.run(["runuser", "-u", "postgres", "--", "env", "-i", *(f"{k}={v}" for k, v in env.items()),
                                 "bash", "-eo", "pipefail", "-c", "umask 077\n" + text], cwd=self.copy, stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=300)
        who = "the superuser" if cluster.administrator == "postgres" else "the administrator without superuser"
        self.told(title, who, text, result, accept)

    def root(self, title, text):
        result = subprocess.run(["bash", "-eo", "pipefail", "-c", "umask 077\n" + text], cwd=self.folder, stdin=subprocess.DEVNULL,
                                env={"PATH": os.environ["PATH"], "COPY": str(self.copy), **self.env}, capture_output=True, text=True, timeout=300)
        self.told(title, "root on the pool's host", text, result, (0,))


def listing(engine):
    """Owner, group, mode and content of everything under the five names."""
    found = {}
    for name in KEPT:
        for path in (engine / name, *sorted((engine / name).rglob("*"))):
            info = path.lstat()
            if stat.S_ISSOCK(info.st_mode):
                continue
            content = hashlib.sha256(path.read_bytes()).hexdigest() if stat.S_ISREG(info.st_mode) else os.readlink(path) if path.is_symlink() else ""
            found[str(path.relative_to(engine))] = (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode), content)
    return found


def lose_files(host, number):
    """ENGINE is gone. The copy has to do."""
    (host / "engine").rename(host / f"engine-lost-{number}")
    assert not (host / "engine").exists()


def files_back(hands, host, before):
    hands.root("the files come back", FILES_BACK)
    now = listing(host / "engine")
    owners = sorted({f"{uid}:{gid}" for uid, gid, _, _ in now.values()})
    print("Files and folders under the five names", len(now), "the same owners, modes and contents:", now == before, "| owners", owners,
          "| modes", sorted({f"{mode:o}" for _, _, mode, _ in now.values()}))
    assert now == before, "The files did not come back as they were"


def answered(key):
    """The first reading of the accounts can still be on its way after a start."""
    end = time.monotonic() + 90
    while (status := turn(key)) != 200 and time.monotonic() < end:
        time.sleep(3)
    return status


def serves(name, host, cluster, release, images, task, supervise, key, backup):
    """A start with the copied files, then a member with the key from before the copy, and one who signs in anew."""
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
        project, token = wait_ready(child, task, log)
        assert "New engine directory" not in log.read_text() and token > backup.generation
        open_front(project, child, token)
        db = Database(cluster, release)
        assert facts(db, backup.fence) == backup.facts, "History changed"
        old, status = models(key), answered(key)
        print(f"Start after {name}: generation", token, "after", backup.generation, "| key from before the copy", old, "its request", status)
        assert (old, status) == (200, 200), "The key from before the copy does not serve"
        inside_calls.exercise(host, cluster)
        sampling.observations(observe.processes(project)["pools"]["Id"], "complete")
        print(f"SERVES after {name}: both accounts read, a member signed in and got an answer")


def check_and_init(recovery, db, release, backup, host, folder, name):
    answer = recovery.check(db, release, backup)
    print(f"Check after {name}: managed evidence_{answer}")
    assert answer == "matches"
    folder.mkdir(mode=0o700)
    for path in (host / "provision/owner.dsn", host / "inputs/watch-alias.key"):
        run("cp", "-p", path, folder / path.name)
    initialize(release, folder, database.POOL)
    print("init complete, as the setup page asks after a restore")


def exercise(work, base, tasks, install, node_trust, supervise):
    try:
        copy_and_back(work, base, tasks, install, node_trust, supervise)
    finally:
        for folder in Path(tempfile.gettempdir()).glob("managed-copies-*"):
            shutil.rmtree(folder, ignore_errors=True)


def copy_and_back(work, base, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(base, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    host = base / "first"
    host.mkdir(mode=0o700)
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures = []
    recovery = Recovery(base / "provisioning-host", database.POOL)
    hands = Hands(host, recovery)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        db = Database(cluster, release)
        recovery.create_reader(db)
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            hands.copy_to("look")
            hands.lead("when the new pool begins to count, right after its very first start", COUNTS_FROM, cluster, accept=range(4))
            print("  it is now", time.strftime("%H:%M:%S", time.gmtime()), "UTC")
            sampling.bootstrap(host, release, project, task, writer)
            check(project, images, directory_only=True)
        person = Person(Address(host), base, MEMBER)
        task = tasks / "before-the-copy"
        with supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
            project, token = wait_ready(child, task, log)
            open_front(project, child, token)
            # A new pool begins to count at the next full quarter of an hour. A request before that is booked in a quarter that is not
            # counted, and `capture` then holds with coverage_gap for as long as that booking is kept (packages/pool-restore/src/
            # telemetry.ts, seals). So the first request waits for that quarter, as it does at a site, where a setup takes longer.
            first = int(db.ask(GUIDE["first-bucket"]))
            print("The pool counts from", time.strftime("%H:%M:%S", time.gmtime(first / 1000)), "UTC", flush=True)
            while time.time() * 1000 < first + 10_000:
                assert child.poll() is None, "The pool stopped"
                time.sleep(3)
            (host / "engine/state/serve-turns").touch()
            assert person.login()
            key = person.key(static=True)
            assert key and answered(key) == 200
            print("Before the copy: a member has a long key and got an answer")
            backup_minute(db, child)
        # The pool stands. The guide's evidence first, then the copy.
        backup = Backup(base / "backup")
        backup.fence = int(shell("time", "date +%s000", cwd=release).stdout)
        assert backup.fence % QUARTER >= 60_000, "The stop crossed into the next quarter"
        recovery.policy(db)
        backup.latest = recovery.capture(db, release, backup.evidence, backup.fence)
        for name in ("policy.json", "fence.json"):
            run("cp", "-p", recovery.private / name, backup.third / name)
        backup.facts, backup.generation, before = facts(db, backup.fence), generation(db), rights(db)
        hands.lead("whether somebody was answered too early", TOO_EARLY, cluster, accept=range(4))
        hands.lead("the same with one booking moved a quarter back, then rolled back", MADE_UP_EARLY, cluster, accept=range(4))
        hands.lead("whether somebody was answered too early, once more", TOO_EARLY, cluster, accept=range(4))
        print("Pool stopped and evidence captured. Copied", {name: int(row.split("|")[0]) for name, row in backup.facts.items()})

        with case(failures, "the superuser's copy"):
            hands.copy_to("superuser")
            hands.lead("the database", DUMP, cluster)
            hands.lead("the logins", LOGINS, cluster)
        files = listing(host / "engine")
        with case(failures, "the files' copy"):
            hands.root("the files", FILES)
            hands.root("what the vault custodian keeps", CUSTODY)
            left = sorted({path.name for path in (host / "engine").iterdir()} - {*KEPT, "secrets.key", "tailscale.yaml"})
            print("In ENGINE and in neither copy", left)
        if failures:
            finish(failures)
        # The same files for both ways back.
        archive = base / "engine.tar"
        shutil.copyfile(hands.copy / "engine.tar", archive)
        for name in ("managed.dump", "roles.sql"):
            shutil.copyfile(hands.copy / name, backup.files / name)
        cluster.stop()
        print("The first cluster is gone")

        with case(failures, "back with a superuser", release=release), new_cluster(ca, "postgres", cluster.port) as empty:
            db = Database(empty, release)
            assert not db.exists()
            hands.lead("the logins come back", LOGINS_BACK, empty)
            hands.lead("the database comes back", DATABASE_BACK, empty)
            changed = sorted(set(rights(db)) ^ set(before))
            print("Owners and rights as before the copy:", not changed, *changed[:6], sep=" | ")
            lose_files(host, 1)
            files_back(hands, host, files)
            check_and_init(recovery, db, release, backup, host, base / "lead-superuser", "the superuser's way")
            serves("the superuser's way", host, empty, release, images, tasks / "back-superuser", supervise, key, backup)

        with case(failures, "the copy without a superuser"), new_cluster(ca, SMALL, cluster.port) as small:
            db = Database(small, release)
            create_logins(cluster.passwords, recovery.reader, db, release)
            restore_in_two(backup, db, release)
            own = rights(db)
            print("Set up by the small administrator, owners and rights as with a superuser:", own == before)
            hands.copy_to("small")
            hands.lead("whether somebody was answered too early, without a superuser", TOO_EARLY, small, accept=range(4))
            hands.lead("the database", DUMP, small)
            hands.lead("the logins with their passwords, which only a superuser can read", LOGINS, small, accept=(1,))
            hands.lead("the logins", LOGINS_SMALL, small)
            text = (hands.copy / "roles.sql").read_text()
            assert "PASSWORD" not in text and "CREATE ROLE pool_restore" in text
        with case(failures, "back without a superuser", release=release), new_cluster(ca, SMALL, cluster.port) as empty:
            assert "the copy without a superuser" not in failures, "There is no copy to bring back"
            shutil.copyfile(archive, hands.copy / "engine.tar")
            db = Database(empty, release)
            assert not db.exists()
            hands.lead("the logins come back without passwords", LOGINS_BACK_SMALL, empty)
            hands.lead("the setup page's grant", 'psql -X -v ON_ERROR_STOP=1 -d postgres <<\'SQL\'\n' + database.administrator_grant(release) + "\nSQL\n", empty)
            hands.root("the passwords from the pool's own files", PASSWORDS_FILE)
            run("chown", "postgres:postgres", hands.copy / "passwords.sql")
            print("  (handed to the database lead over a protected channel)")
            hands.lead("the passwords are set anew", PASSWORDS_BACK, empty)
            assert not (hands.copy / "passwords.sql").exists()
            hands.lead("the database comes back, the archive's own block", two_lists(release), empty,
                       more={"DUMP": str(hands.copy / "managed.dump"), "TARGET": str(empty.sockets), "PRIVATE": str(hands.copy)})
            same_rights(db, own)
            if (host / "engine").exists():
                lose_files(host, 2)
            files_back(hands, host, files)
            check_and_init(recovery, db, release, backup, host, base / "lead-small", "the way without a superuser")
            serves("the way without a superuser", host, empty, release, images, tasks / "back-small", supervise, key, backup)
    finish(failures)
