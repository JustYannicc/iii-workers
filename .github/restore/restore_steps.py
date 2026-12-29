"""The guide's backup and restore, with its own commands. What had to differ on this machine is printed as Adapted."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import time

import database
import host_observer
from build import run

HERE = Path(__file__).resolve().parent
GUIDE = json.loads((HERE / "guide.json").read_bytes())["blocks"]
QUARTER = 900_000
CONTROL = Path("/var/lib/managed-pool")
# The guide's table "What belongs to it", split the way it says.
ENGINE_BACKUP = ("state", "vault", "config", "data", "engine-used", "tailscale.yaml")
ENGINE_CUSTODIAN = ("secrets.key",)
INPUT_BACKUP = ("accounts.json", "egress.json", "watch.json", "expected-inventory.json")
INPUT_CUSTODIAN = ("routing.key", "vault.key", "watch-alias.key", "access.json")
STORE = "state/store"
_adapted = set()


def adapted(what):
    if what not in _adapted:
        _adapted.add(what)
        print("Adapted:", what)


def replaced(text, *changes):
    for old, new in changes:
        assert text.count(old) == 1, "The guide's block no longer holds what this machine has to change"
        text = text.replace(old, new)
    return text


def shell(name, text, *, cwd, env=None, accept=(0,)):
    """One of the guide's blocks in Bash. Its output is never printed, only fixed words from it."""
    result = subprocess.run(["bash", "-eo", "pipefail", "-c", text], cwd=cwd, env={**os.environ, **(env or {})},
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300)
    if result.returncode not in accept:
        print("Block", name, "ended with", result.returncode)
        for line in result.stderr.splitlines():
            if re.fullmatch(r"hold [a-z_]{1,60}|isolation (before|after)( [a-z_]+=[0-9]+)+|reader failed=[a-z_,]{1,200}", line):
                print("  ", line)
        raise AssertionError
    return result


def private(path, text):
    path.unlink(missing_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        out.write(text)


class Database:
    """A cluster and its administrator, who has only the recovery folder of the release."""

    def __init__(self, cluster, release):
        self.cluster = cluster
        self.home = Path(cluster.directory) / ("dba-" + secrets.token_hex(4))
        shutil.copytree(release / "recovery/examples", self.home / "recovery/examples")
        run("chown", "-R", "postgres:postgres", self.home)

    def tool(self, *command, source=None, output=None, accept=(0,)):
        tool, *rest = command
        result = subprocess.run(
            ["runuser", "-u", "postgres", "--", database.PG_BIN / tool, "-h", self.cluster.sockets, "-p",
             str(self.cluster.port), "-U", self.cluster.administrator, *rest], stdin=source or subprocess.DEVNULL, stdout=output or subprocess.PIPE,
            stderr=subprocess.PIPE, timeout=300)
        if result.returncode not in accept:
            print(tool, "ended with", result.returncode)
            raise AssertionError
        return result

    def block(self, name, text=None, env=None):
        path = f"{database.PG_BIN}:{os.defpath}"
        shell(name, f"exec runuser -u postgres -- env PATH={path} PGHOST={self.cluster.sockets} "
              f"PGPORT={self.cluster.port} PGUSER={self.cluster.administrator} bash -eo pipefail -c \"$BLOCK\"", cwd=self.home, env={"BLOCK": text or GUIDE[name], **(env or {})})

    def ask(self, sql, db="managed"):
        return self.cluster.admin(sql, db=db).decode().strip()

    def close_reader(self):
        """The guide: always, also after an error, from another database."""
        self.ask("ALTER ROLE pool_restore NOLOGIN;", db="postgres")
        end = time.monotonic() + 10
        while self.ask("SELECT count(*) FROM pg_stat_activity WHERE usename='pool_restore';", db="postgres") != "0":
            assert time.monotonic() < end, "The reader's session stayed open"
            time.sleep(0.2)

    def exists(self):
        return self.ask("SELECT count(*) FROM pg_database WHERE datname='managed';", db="postgres") == "1"


@contextmanager
def new_cluster(ca, administrator=None, port=None):
    """An empty PostgreSQL 18 on the second place, or on the old one's address once that is gone."""
    folder = Path(tempfile.mkdtemp(prefix="managed-restore-pg-"))
    address = database.docker_ip()
    cluster = database._Cluster(folder, address, port or database._port(address), administrator)
    try:
        cluster.start(*database._server_certificate(ca, folder, address))
        yield cluster
    finally:
        try:
            cluster.stop()
        finally:
            shutil.rmtree(folder, ignore_errors=True)


class Recovery:
    """The provisioning host: the signing directory, the private directory and the record of the latest backup."""

    def __init__(self, root, pool):
        self.root, self.pool = root, pool
        self.issuer, self.private = root / "issuer", root / "private"
        for path in (root, self.issuer, self.private):
            path.mkdir(mode=0o700)
        shell("issuer", GUIDE["issuer"], cwd=root, env={"ISSUER": str(self.issuer)})
        for path in self.issuer.iterdir():
            assert path.stat().st_mode & 0o777 == 0o600, "The guide's block left a file that others can read"
        self.reader = secrets.token_hex(24)

    def create_reader(self, db):
        db.ask("CREATE ROLE pool_restore NOLOGIN;", db="postgres")
        db.ask(f"ALTER ROLE pool_restore PASSWORD '{self.reader}';", db="postgres")

    def policy(self, db, *, history_from=None):
        first = int(db.ask(GUIDE["first-bucket"]))
        text = GUIDE["policy"].strip()
        for name in ("access", "telemetry", "manifest"):
            text = replaced(text, (f"<text of {name}.hex>", (self.issuer / f"{name}.hex").read_text().strip()))
        value = json.loads(replaced(text, ('"pool":"<pool name>"', f'"pool":"{self.pool}"')))
        value["coverage"].update(firstBucket=history_from or first, restartFrom=first)
        if history_from:
            adapted("firstBucket is the start of the made-up weeks. At a site both numbers are the same")
        private(self.private / "policy.json", json.dumps(value, separators=(",", ":")))
        return first

    def _reader_file(self, db):
        private(self.private / "reader.dsn", f"postgresql://pool_restore:{self.reader}@{db.cluster.address}:"
                f"{db.cluster.port}/managed?sslmode=verify-full\n")

    def fence(self, operation, at=None):
        path = self.private / "fence.json"
        if at is None:
            at = json.loads(path.read_bytes())["fencedAtMs"]
        private(path, json.dumps({"database": "managed", "fencedAtMs": at, "isolated": True, "operation": operation},
                                 separators=(",", ":")))
        return at

    def _env(self, evidence):
        return {"PRIVATE": str(self.private), "ISSUER": str(self.issuer), "EVIDENCE": str(evidence)}

    def capture(self, db, release, evidence, at):
        self.fence("capture", at)
        self._reader_file(db)
        db.block("reader")
        try:
            result = shell("capture", GUIDE["capture"], cwd=release, env=self._env(evidence))
        finally:
            db.close_reader()
        assert (result.stdout, result.stderr) == ("captured\n", "")
        latest = (self.private / "transfer").read_text()
        (self.private / "transfer").unlink()
        return latest

    def check(self, db, release, backup, *, evidence=None, latest=None):
        """The guide's check, with the backup's own evidence, policy and time. Returns a match or the reason why not."""
        for name in ("policy.json", "fence.json"):
            run("cp", "-p", backup.third / name, self.private / name)
        evidence, latest = evidence or backup.evidence, latest or backup.latest
        self.fence("check")
        self._reader_file(db)
        private(self.private / "latest", latest)
        db.block("reader")
        # Step 7's four export lines again, then this section's block.
        exports = "".join(line + "\n" for line in GUIDE["capture"].splitlines() if line.startswith("export "))
        assert exports.count("\n") == 4
        try:
            result = shell("check", exports + GUIDE["check"], cwd=release, env=self._env(evidence), accept=(0, 1))
        finally:
            db.close_reader()
        if result.returncode == 0:
            assert (result.stdout, result.stderr) == ("managed evidence_matches\n", "")
            return "matches"
        reason = re.fullmatch(r"hold ([a-z_]+)\n((?:isolation|reader) .*\n)?", result.stderr)
        assert reason and not result.stdout, "The check failed without a reason"
        if reason[2] and re.fullmatch(r"reader failed=[a-z_,]{1,200}\n", reason[2]):
            print("  The refused reader:", reason[2].strip())
        return reason[1]


def initialize(release, files, pool):
    """The guide's init, with the old pool name and the old alias key."""
    text = replaced(GUIDE["init"], ("export POOL_NAME=<pool name>", f"export POOL_NAME={pool}"))
    assert shell("init", text, cwd=release, env={"DB_FILES": str(files)}).stdout == "init complete\n"


def milliseconds():
    return time.time_ns() // 1_000_000


def backup_minute(db, child):
    """Two to five minutes after a quarter of an hour, once the pool's own losses are settled. One full quarter needed."""
    end = time.monotonic() + 40 * 60
    while True:
        assert child.poll() is None and time.monotonic() < end, "No minute for a backup came"
        into = time.time() % 900
        if 120 <= into <= 210:
            closed, pending = db.ask("""
                SELECT next_bucket > first_bucket AND next_bucket =
                         floor(extract(epoch FROM clock_timestamp())/900)::bigint*900000,
                       EXISTS (SELECT FROM gateway_usage_ranges WHERE finalized_at IS NULL)
                FROM gateway_usage_progress;""").split("|")
            if (closed, pending) == ("t", "f"):
                print("Backup minute", time.strftime("%H:%M:%S", time.gmtime()), "UTC, every closed quarter settled")
                return
            if into > 205:
                print("Not settled in this quarter. Closed", closed, "pending", pending)
        time.sleep(3)


FACTS = {
    "usage records": ("public.ledger_attempts", "bucket < {quarter}"),
    "closed quarters": ("public.ledger_intervals", "bucket < {quarter}"),
    "readings": ("public.watch_readings", "at_ms <= {fence}"),
    "enrolment": ("pool_access.access_enrollment", "at_ms <= {fence}"),
    "access audit": ("pool_access.access_audit", "at_ms <= {fence}"),
    "account journal": ("public.pool_account_audit", "started_at <= to_timestamp({fence}/1000.0)"),
}


def facts(db, fence):
    """Count and fingerprint of everything recorded up to the backup."""
    rows = {}
    for name, (table, when) in FACTS.items():
        when = when.format(fence=fence, quarter=fence // QUARTER * QUARTER)
        rows[name] = db.ask(f"SELECT count(*), md5(coalesce(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) "
                            f"FROM {table} t WHERE {when};")
    return rows


def records(db):
    """Usage records by how their request ended, with every token they count."""
    rows = db.ask("""SELECT turn->>'status', count(*), sum((turn->>'input')::bigint + (turn->>'output')::bigint)
                     FROM ledger_attempts GROUP BY 1 ORDER BY 1;""").splitlines()
    return {status: (int(count), int(tokens)) for status, count, tokens in (row.split("|") for row in rows)}


def tables(db):
    """Every table the pool owns, by name."""
    return set(db.ask("""SELECT schemaname||'.'||tablename FROM pg_tables
                         WHERE schemaname IN ('public','pool_access','pool_watch');""").split())


def generation(db):
    return int(db.ask("SELECT generation FROM pool_leases;"))


class Backup:
    """One backup in the three places the guide names. The made-up 1Password is in none of them."""

    def __init__(self, folder):
        self.folder = folder
        self.files, self.custodian = folder / "backup", folder / "custodian"
        self.third = folder / "third-place"
        for path in (folder, self.files, self.custodian, self.third):
            path.mkdir(mode=0o700)
        self.evidence = self.third / "evidence.json"

    def make(self, host, db, recovery, release, *, history_from=None):
        started = time.monotonic()
        # The guide's step 3, in the same quarter as the stop.
        self.fence = int(shell("time", "date +%s000", cwd=release).stdout)
        assert self.fence % QUARTER >= 60_000, "The stop crossed into the next quarter"
        recovery.policy(db, history_from=history_from)
        assert db.ask(GUIDE["active"]) == "f"
        self.latest = recovery.capture(db, release, self.evidence, self.fence)
        print("Captured in seconds", round(time.monotonic() - started, 1))
        self.facts, self.generation = facts(db, self.fence), generation(db)
        self.records = records(db)
        self.rights = rights(db)
        if db.cluster.administrator == "postgres":
            with (self.files / "roles.sql").open("wb") as out:
                db.tool("pg_dumpall", "--globals-only", output=out)
        else:
            print("Without a superuser nobody can read the logins' passwords. They come from the protected channel again")
        with (self.files / "managed.dump").open("wb") as out:
            db.tool("pg_dump", "-Fc", "-d", "managed", output=out)
        engine, inputs = host / "engine", host / "inputs"
        self.marked = (engine / "engine-used").exists()
        if not self.marked:
            print("This release writes no engine-used file")
        run("tar", "--numeric-owner", "--exclude=" + STORE, "-cpf", self.files / "engine.tar", "-C", engine,
            *(name for name in ENGINE_BACKUP if self.marked or name != "engine-used"))
        for source, names, target in ((inputs, INPUT_BACKUP, self.files), (engine, ENGINE_CUSTODIAN, self.custodian),
                                      (inputs, INPUT_CUSTODIAN, self.custodian)):
            for name in names:
                run("cp", "-p", source / name, target / name)
        run("cp", "-p", host / "limits.json", self.files / "limits.json")
        for path in inputs.glob("*.dsn"):
            run("cp", "-p", path, self.custodian / path.name)
        for name in ("policy.json", "fence.json"):
            run("cp", "-p", recovery.private / name, self.third / name)
        left = sorted({*(path.name for path in engine.iterdir())} - {*ENGINE_BACKUP, *ENGINE_CUSTODIAN})
        print("In ENGINE but not in the guide's table", left)
        left = sorted({path.name for path in inputs.iterdir() if path.suffix != ".dsn"} - {*INPUT_BACKUP, *INPUT_CUSTODIAN})
        print("In INPUTS but not in the guide's table", left)
        self.size = sum(path.stat().st_size for path in self.files.iterdir())
        print("Whole backup in seconds", round(time.monotonic() - started, 1), "bytes", self.size)
        print("Backed up", {name: int(row.split("|")[0]) for name, row in self.facts.items()}, "generation", self.generation)
        return self


def rights(db):
    """Owners and rights of everything in the pool's database, down to single columns."""
    return db.ask((HERE / "rights.sql").read_text()).splitlines()


def create_logins(passwords, reader, db, release):
    """The setup page's own order for an administrator without superuser: logins, the grant, the reader. No database yet."""
    db.ask("\n".join([*(f"CREATE ROLE {role} LOGIN PASSWORD '{word}';" for role, word in passwords.items()),
                      database.administrator_grant(release),
                      f"CREATE ROLE pool_restore NOLOGIN PASSWORD '{reader}';"]) + "\n", db="postgres")


def two_lists(release):
    """The archive's own block for an administrator without superuser."""
    blocks = [block for block in re.findall(r"```sh\n(.+?)```", (release / "recovery/README.md").read_text(), re.S)
              if "first.list" in block]
    assert len(blocks) == 1, "The archive has no restore block"
    return blocks[0]


def restore_in_two(backup, db, release):
    dump = db.home / "managed.dump"
    shutil.copyfile(backup.files / "managed.dump", dump)
    run("chown", "postgres:postgres", dump)
    db.block("two lists", two_lists(release), {"DUMP": str(dump), "TARGET": str(db.cluster.sockets), "PRIVATE": str(db.home)})
    dump.unlink()


def same_rights(db, before):
    now = rights(db)
    print("Owners and rights after the restore:", len(now), "entries, the same as before:", now == before)
    assert now == before
    if db.cluster.administrator != "postgres":
        holders = db.ask("SELECT member::regrole||' admin='||admin_option||' inherit='||inherit_option||' set='||set_option "
                         "FROM pg_auth_members WHERE roleid='pool_restore'::regrole;")
        print("Who holds the reader:", holders)
        assert holders == db.cluster.administrator + " admin=true inherit=false set=false"


def restore_roles(backup, db):
    """The new cluster has its own postgres. Everything else comes from the backup, passwords too."""
    lines = (backup.files / "roles.sql").read_text().splitlines()
    kept = [line for line in lines if not re.match(r"(CREATE|ALTER) ROLE postgres\b", line)]
    assert len(lines) - len(kept) == 2
    db.ask("\n".join(kept) + "\n", db="postgres")


def restore_database(backup, db, *, options=("--create", "--exit-on-error"), dump=None, accept=(0,), target="postgres"):
    with (dump or backup.files / "managed.dump").open("rb") as source:
        return db.tool("pg_restore", *options, "-d", target, source=source, accept=accept).returncode


def moved(text, old, new):
    """Step 6: the database has a new address. The logins and passwords stay."""
    before, after = f"@{old.address}:{old.port}/", f"@{new.address}:{new.port}/"
    assert before in text
    return text.replace(before, after)


def restore_files(backup, host, store, old, new):
    """The files and the custodian's copies in new directories, with the original owners and modes."""
    engine, inputs = host / "engine", host / "inputs"
    engine.mkdir(mode=0o700)
    inputs.mkdir(mode=0o700)
    run("tar", "--numeric-owner", "-xpf", backup.files / "engine.tar", "-C", engine)
    run("cp", "-p", backup.custodian / "secrets.key", engine / "secrets.key")
    for folder, names in ((backup.files, INPUT_BACKUP), (backup.custodian, INPUT_CUSTODIAN)):
        for name in names:
            run("cp", "-p", folder / name, inputs / name)
    for path in backup.custodian.glob("*.dsn"):
        run("cp", "-p", path, inputs / path.name)
    for path in (*inputs.glob("*.dsn"), inputs / "access.json"):
        path.write_text(moved(path.read_text(), old, new))
    run("cp", "-p", backup.files / "limits.json", host / "limits.json")
    assert not (engine / STORE).exists()
    run("cp", "-a", store, engine / STORE)
    (engine / "state/credentials-used").unlink(missing_ok=True)
    # Step 7 of the guide.
    assert (engine / "engine-used").is_file() is backup.marked
    for name in ("state", "vault", "config", "data"):
        info = (engine / name).stat()
        assert (info.st_uid, info.st_mode & 0o777) == (10001, 0o700)


def owner_files(folder, provision, inputs, old, new):
    """What the database lead has: the owner's address and the alias key."""
    folder.mkdir(mode=0o700)
    private(folder / "owner.dsn", moved((provision / "owner.dsn").read_text(), old, new))
    run("cp", "-p", inputs / "watch-alias.key", folder / "watch-alias.key")
    return folder


def printed(name, host, release):
    """One of the guide's two reading blocks on the running pool, with its own helper."""
    keys = host / "keys"
    if not keys.exists():
        keys.mkdir(mode=0o700)
        private(keys / "scim-bearer", json.loads((host / "route-probe/input.json").read_bytes())["scim"])
    return shell(name, GUIDE["scim"] + GUIDE[name], cwd=release, env={"KEYS": str(keys)}).stdout.splitlines()


def outside_word(store):
    """What a person sees in 1Password, oldest item first: for each slot, whether an administrator emptied it."""
    values = json.loads((store / "proof-vault.json").read_bytes())
    items = [line.split(" ", 1) for line in (store / "titles").read_text().splitlines()]
    said = {}
    for reference, title in items:
        if reference in values:
            said.setdefault(title, []).append(bool(re.fullmatch(r"pool-v1\.empty\.[0-9a-f]{64}", values[reference])))
    return said


def old_sessions(db):
    """The guide's own query, right after the start and before anybody signs in."""
    return int(db.ask(GUIDE["old-sessions"]))


def change_policy(host):
    """The smallest change inside policy: one more request a minute for long keys."""
    path = host / "inputs/access.json"
    config = json.loads(path.read_bytes())
    before = config["policy"]["staticPerMinute"]
    config["policy"]["staticPerMinute"] = before + 1
    path.write_text(json.dumps(config, separators=(",", ":")))
    print("Policy changed: staticPerMinute", before, "to", before + 1)


def stored(engine):
    """What the pool's own list of records leads to, by name. Nothing where the store no longer has it."""
    listed = json.loads((engine / "vault/vault.json").read_bytes())["secrets"]
    values = json.loads((engine / STORE / "proof-vault.json").read_bytes())
    return {name: values.get(record["backend"]["reference"]) for name, record in listed.items()}


def empty_records(host, release, slots):
    """Section 4, steps 4, 6 and 8: the engine alone, one record after the other, clean up."""
    engine = host / "engine"
    paths = host / "pool.env"
    private(paths, f"RELEASE={release}\nENGINE={engine}\n")
    adapted("the file with the paths lies in the test's own directory")
    adapted("the engine alone gets the made-up store and provider files instead of 1Password's token")
    files = "".join(f'  --mount "type=bind,source=$ENGINE/state/{name},target=/run/pool/state/{name}{mode}" \\\n'
                    for name, mode in (("store", ""), ("usage.crt", ",readonly"), ("usage.key", ",readonly")))
    text = replaced(
        GUIDE["engine-alone"],
        ('chmod 600 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml" "$ENGINE/bootstrap"',
         'chmod 600 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml"'),
        ('chown 10001:10001 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml" "$ENGINE/bootstrap"',
         'chown 10001:10001 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml"'),
        ('  --mount "type=bind,source=$ENGINE/bootstrap,target=/private/onepassword/bootstrap,readonly" \\\n', files))
    # The guide cleans up in the same terminal, which still knows SETUP.
    setup = shell("engine-alone", text + '\nprintf "SETUP=%s\\n" "$SETUP"\n', cwd=release,
                  env={"POOL_ENV": str(paths)}).stdout
    setup = re.search(r"^SETUP=(/\S+)$", setup, re.M)[1]
    try:
        end = time.monotonic() + 180
        while subprocess.run(["docker", "exec", "pool-vault-setup", "iii", "--no-update-check", "call", "secrets::get",
                              "--json", '{"name":"pool.a1","store":"vault"}', "--engine", "ws://127.0.0.1:39869",
                              "--no-follow"], capture_output=True, timeout=30).returncode:
            assert time.monotonic() < end, "The engine alone never answered"
            time.sleep(2)
        accounts = json.loads((host / "inputs/accounts.json").read_bytes())
        assert sorted(slots) == sorted({row["account"] for row in accounts}), "Not every slot of the pool"
        for slot in slots:
            before = stored(engine)
            text = replaced(GUIDE["empty-record"], ('"name":"pool.<slot>"', f'"name":"pool.{slot}"'))
            answer = json.loads(shell("empty-record", text, cwd=release).stdout)
            assert answer["consumers"] == ["pools"] and answer["backend"] == "proof-vault"
            assert stored(engine) == {**before, f"pool.{slot}": "empty"}, "The block changed another record, or not this one"
            print("Record of", slot, "set to empty, every other record as before")
    finally:
        done = shell("engine-clean", GUIDE["engine-clean"], cwd=release, env={"SETUP": setup, "ENGINE": str(engine)})
    assert re.fullmatch(r"10001 600 [1-9][0-9]*", done.stdout.splitlines()[-1])
    # The last look before the start, with the engine gone again.
    left = {name: value == "empty" for name, value in stored(engine).items() if name.startswith("pool.")}
    print("Empty before the start, slot by slot", dict(sorted(left.items())))
    assert set(left) == {f"pool.{slot}" for slot in slots} and all(left.values()), "A slot is not empty"


def lose_machine(host, child, task, project, cluster, retire, lost):
    """The supervisor, every container, the database and the host's own record are gone at once."""
    child.kill()
    child.wait(timeout=10)
    retire(project)
    shutil.rmtree(task)
    cluster.stop()
    lost.mkdir(mode=0o700)
    shutil.move(CONTROL, lost / "managed-pool")
    # What 1Password still holds is what it held at the last moment.
    for name in ("engine", "inputs"):
        (host / name).rename(lost / name)
    assert not host_observer.OPERATOR.exists()
    print("The machine and its database are gone")
    return lost / "engine" / STORE
