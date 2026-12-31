"""Build the archive for a made-up site from Appendix A, install it, and try to get past its exits.

One disposable GitHub-hosted ARM64 machine, as root. Nothing here is a real account, key, vault or provider, and no
image or archive leaves the machine. Results are printed as `RESULT <name> <json>`, one line each.
"""
import base64
import hashlib
import hmac
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import types
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from lab import DNS, EXITS, HOST, NOWHERE, PROVIDER, PROVIDERS, UNLISTED, Lab, Recorder, run  # noqa: E402
from services import Control, Exit, Site  # noqa: E402
from timeline import Wires, hops, port_connections  # noqa: E402
from verdict import moved, named, often, seen, waits  # noqa: E402
from log_service import LogService  # noqa: E402
import captures  # noqa: E402
import cli_says  # noqa: E402
import locked  # noqa: E402
import verdict  # noqa: E402

locked.lab = sys.modules[__name__]

VAULT = "lab-vault"
# Another name makes the whole run use a site's own address page, from the first start on.
PAGE = os.environ.get("LAB_PAGE") or "api.ipify.org"
# Cases an earlier run already answered, by name and separated by a semicolon.
# The commit under test keeps the route's proof, so its promises are held against it.
KEPT = os.environ.get("LAB_PROOF") == "kept"
# One half of the whole, each with an archive of its own: "requests" or "outages". Empty runs both.
PART = os.environ.get("LAB_PART") or ""
assert PART in ("", "requests", "outages", "connections", "office-lock", "upgrade"), PART
SKIP = set(filter(None, os.environ.get("LAB_SKIP", "").split(";")))
HEADSCALE = ("https://github.com/juanfont/headscale/releases/download/v0.29.9/headscale_0.29.9_linux_arm64",
             "06a6bd3a64847786bac16c1ee27a9fbd77e9bdeae2341c53b076e32acf30cea9")
REGISTRY = "registry@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a"
# The worker's first commit that asks for a second connection comes after this one.
REPAIRED = "273bfc052768c9721b105ce431c0c188b3ad20ba" not in (HERE / "appendix/04.sh").read_text()
PAGES = ("address.site.example", "api.ipify.org")
OFFICES = ("203.0.113.10", "198.51.100.20")
failures = []
# The entries hold counts and times of made-up requests, no name and no key. The youngest row is the last one written.
BOOKED = """
SELECT json_build_object('active', jsonb_array_length(body::jsonb->'active'), 'settled', body::jsonb->'settled',
  'attempts', (SELECT json_agg(newest) FROM (
    SELECT turn->>'status' AS status, turn->'final' AS final, turn->'input' AS input, turn->'output' AS output
    FROM (SELECT turn, age(xmin) AS age FROM public.gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week'
          UNION ALL SELECT turn, age(xmin) FROM public.ledger_attempts) attempts
    ORDER BY age LIMIT 3) newest))
FROM public.gateway_route_state WHERE pool='proof';
"""


def result(name, **values):
    print("RESULT", name, json.dumps(values, sort_keys=True, default=str), flush=True)


@contextmanager
def case(name):
    """One finding must not hide the next. Only a name, a type and a place are printed for a failure."""
    print("== Case:", name, flush=True)
    start = time.monotonic()
    try:
        yield
        result(name, passed=True, seconds=round(time.monotonic() - start))
    except Exception as error:  # noqa: BLE001
        failures.append(name)
        places = []
        trace = error.__traceback__
        while trace:
            places.append(f"{Path(trace.tb_frame.f_code.co_filename).name}:{trace.tb_lineno}")
            trace = trace.tb_next
        result(name, passed=False, seconds=round(time.monotonic() - start), error=type(error).__name__,
               why=str(error)[:300], at=places[-4:])


def until(check, seconds, what, every=0.5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(every)
    raise TimeoutError(what)


class Machine:
    def __init__(self, work, user):
        self.work, self.user = work, user
        self.lab = Lab(work)
        self.report = work / "report"
        self.report.mkdir()
        self.owner = Path("/srv/release-owner")
        self.source = self.owner / "source"
        self.ca = work / "ca"

    def as_user(self, *args, env=None, **kwargs):
        named = {"PATH": os.environ["PATH"], "HOME": f"/home/{self.user}", **(env or {})}
        return subprocess.run(["sudo", "-n", "-u", self.user, "env", "-i", *(f"{k}={v}" for k, v in named.items()),
                               *map(str, args)], check=True, **kwargs)

    def prepare(self):
        self.lab.network()
        self.lab.names("building")
        gateway = json.loads(run("ip", "-j", "-4", "address", "show", "docker0"))[0]["addr_info"][0]["local"]
        self.registry = gateway + ":5057"
        # What a site has and this machine lacks: a name server and a registry of its own. The registry speaks
        # plain http here, so Docker and Buildx are told. No printed command changes.
        Path("/etc/docker/daemon.json").write_text(json.dumps(
            {"dns": [DNS], "insecure-registries": [self.registry]}))
        run("systemctl", "restart", "docker")
        config = Path(f"/home/{self.user}/.docker/buildx")
        self.as_user("mkdir", "-p", config)
        (config / "buildkitd.default.toml").write_text(f'[registry."{self.registry}"]\n  http = true\n')
        (config / "buildkitd.default.toml").chmod(0o644)
        run("docker", "run", "--detach", "--name", "lab-registry", "--publish", self.registry + ":5000", REGISTRY)
        self.ca.mkdir(mode=0o755)
        run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
            "-days", "2", "-subj", "/CN=DisposableCA", "-keyout", self.ca / "ca.key", "-out", self.ca / "ca.crt")
        (self.ca / "ca.crt").chmod(0o644)
        run("chown", self.user, "/srv", self.report)

    def older(self):
        """The release installed today, built the same way and first. Only its archive and its images are kept."""
        new = self.owner, self.source, self.report
        self.owner, self.report = Path("/srv/older-owner"), self.work / "report-older"
        self.source = self.owner / "source"
        self.report.mkdir()
        run("chown", self.user, self.report)
        try:
            self.appendix(blocks="appendix-older")
            tests = self.source / "examples/pool-runtime/managed/tests/release_linux"
            paths = [str(tests), str(tests.parents[2])]
            sys.path[:0] = paths
            self.second_archive()
            kept = self.work / "older.tar.gz"
            shutil.copyfile(self.owner / "release-lab.tar.gz", kept)
            self.as_user("cp", "-R", self.authority, "/srv/address-authority")
        finally:
            for path in paths:
                sys.path.remove(path)
            # The newer release brings modules of the same names.
            for name, module in list(sys.modules.items()):
                if str(getattr(module, "__file__", None) or "").startswith(str(self.owner)):
                    del sys.modules[name]
            os.chdir("/")
            self.as_user("docker", "buildx", "rm", "pool-release", capture_output=True)
            shutil.rmtree(self.owner)
            # The newer release's build writes its own.
            (self.work / "tailscale").unlink(missing_ok=True)
            self.owner, self.source, self.report = new
        return kept

    def appendix(self, blocks="appendix"):
        self.as_user("bash", HERE / "appendix.sh", env={
            "LAB_BLOCKS": blocks,
            "LAB_OWNER": self.owner, "LAB_REPOSITORY": self.registry + "/pool", "LAB_VAULT": VAULT,
            "LAB_CA": self.ca / "ca.crt", "LAB_REPORT": self.report})
        summary = dict(line.split(" ", 1) for line in (self.report / "summary").read_text().splitlines())
        steps = [line.split("\t") for line in (self.report / "steps.tsv").read_text().splitlines()]
        result("appendix-a", **summary, steps={row[0]: {"seconds": row[1], "disk_mib": row[2]} for row in steps})
        result("stage-files", files=(self.report / "stage-files").read_text().split())
        for step, line in ((7, "Stage SHA256"), (8, "Release SHA256"), (9, "justyannicc-pools-0.1.0.tgz")):
            rows = [row for row in (self.report / f"step-{step}.log").read_text().splitlines() if line in row]
            result(f"appendix-step-{step}", lines=rows[-1:])
        return summary

    def second_archive(self):
        """The same stage with two files changed: the worker with one swapped authority, and the made-up vault."""
        import fixtures
        os.chdir(self.source)
        swapped = self.owner / "downloads/tailscale-worker-swapped"
        self.authority = self.owner / "address-authority"
        if Path("/srv/address-authority").exists():
            self.as_user("cp", "-R", "/srv/address-authority", self.authority)
        self.as_user(sys.executable, "-IBS", HERE / "swap_root.py", self.owner / "downloads/tailscale-worker", swapped,
                     self.authority)
        backend = fixtures.build(self.work)
        run("chown", "-R", self.user, self.source / "workers" / backend)
        digest = hashlib.sha256(swapped.read_bytes()).hexdigest()
        runtime = (self.report / "runtime").read_text().strip()
        builder = self.source / "examples/pool-runtime/managed/release.py"
        stage, archive = self.owner / "stage-lab", self.owner / "release-lab.tar.gz"
        done = self.as_user(
            sys.executable, "-IBS", builder, "stage", "--output", stage, "--runtime", runtime,
            "--iii", self.owner / "downloads/iii", "--slack", self.owner / "downloads/slack",
            "--console", self.owner / "downloads/console.tar.gz", "--tailscale", swapped,
            "--tailscale-sha256", digest, "--archives", self.owner / "archives", "--receipts", self.owner / "receipts",
            "--proxy", self.owner / "proxy", "--backend", backend, cwd=self.source, capture_output=True, text=True)
        checksum = done.stdout.split()[-1]
        self.as_user(sys.executable, "-IBS", builder, "publish", "--stage", stage, "--sha256", checksum,
                     "--repository", self.registry + "/pool", "--output", archive, cwd=self.source,
                     env={"DOCKER_CONFIG": f"/home/{self.user}/.docker"}, capture_output=True)
        differing = subprocess.run(["diff", "-rq", self.owner / "stage", stage], capture_output=True, text=True).stdout
        result("lab-archive", differs=[line.replace(str(self.owner), "") for line in differing.splitlines()])

    def unpack(self, archive, name):
        """The guide's unpack block, section 2, with its two values."""
        release = self.work / name
        block = (HERE / "sections/unpack.sh").read_text()
        env = {**os.environ, "RELEASE": str(release), "ARCHIVE": str(archive),
               "RELEASE_SHA256": hashlib.sha256(archive.read_bytes()).hexdigest()}
        subprocess.run(["bash", "-euo", "pipefail", "-c", block], check=True, env=env, capture_output=True)
        subprocess.run([sys.executable, "-IBS", "managed/installed.py", "pull"], cwd=release, check=True,
                       capture_output=True)
        return release

    def open_network(self):
        binary = self.work / "headscale"
        run("curl", "-fsSL", "--retry", "2", "--retry-all-errors", "--proto", "=https", "-o", binary, HEADSCALE[0])
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == HEADSCALE[1]
        binary.chmod(0o755)
        self.uplink = json.loads(run("ip", "-j", "route", "show", "default"))[0]["dev"]
        self.lab.seal(self.uplink)
        self.control = Control(self.lab, binary, self.ca)
        self.wires = Wires(self.lab)
        self.log = LogService(self.lab)
        self.exits = [Exit(self.lab, name, self.owner / "base", self.ca) for name in ("office-primary", "office-backup")]
        for one in self.exits:
            one.join(self.control)
        result("made-up-network", nodes=[node.get("given_name") for node in self.control.nodes()],
               routes=self.control.call("nodes", "list-routes"))


class Pool:
    """The lab archive's pool: the real worker, real tailscaled, real pool, made-up vault and provider."""

    def __init__(self, machine):
        import check, database, fixtures, inside, inside_calls, observe, replacements, routes, sampling  # noqa: E401
        import gateway_wire

        def said(*args, **more):
            """The release's own helper only says that a command ended otherwise. This says why."""
            result = subprocess.run(*args, **more)
            if result.returncode and args[0][0] == "node":
                print("CLI exit", result.returncode, "| it said:", cli_says.words(result), flush=True)
            return result

        gateway_wire.subprocess = types.SimpleNamespace(run=said)
        self.kit = {name: value for name, value in locals().items() if name not in ("self", "machine")}
        self.machine = machine
        self.host = machine.work / "host"
        self.host.mkdir(mode=0o700)
        self.tasks = Path("/dev/shm/lab-tasks")
        self.tasks.mkdir(mode=0o700)
        self.release = self.newer = machine.unpack(machine.owner / "release-lab.tar.gz", "unpacked-lab")
        if PART == "upgrade":
            # What is installed first is the older one.
            self.release = machine.unpack(machine.work / "older.tar.gz", "unpacked-older")
        self.images = json.loads((self.release / "release.json").read_bytes())["images"]
        (self.host / "limits.json").write_text(json.dumps(
            {name: {"cpus": 2, "memoryMiB": 2048} for name in self.images}))
        self.number, self.recorders = 0, []
        self.key, self.signed_in, self.lost_sign_ins = None, float("-inf"), 0
        self.hung, self.d281, self.turned = [], [], []
        # Whether each container of a pool is watched from the inside too.
        self.every = False
        self.judged_from, self.names_from = 0.0, 0

    def configure(self):
        """The rehearsal's made-up inputs, with the guide's own office route in place of its stand-in."""
        self.kit["fixtures"].prepare(self.host, self.machine.ca)
        engine, inputs = self.host / "engine", self.host / "inputs"
        shutil.copyfile(HERE / "sections/tailscale.yaml", engine / "tailscale.yaml")
        if PAGE != "api.ipify.org":
            text = (engine / "tailscale.yaml").read_text()
            assert text.count("egress:\n") == 1
            (engine / "tailscale.yaml").write_text(text.replace("egress:\n", f"egress:\n  check_url: https://{PAGE}\n"))
        egress = json.loads((HERE / "sections/egress.json").read_text())
        egress["hosts"] = ["chatgpt.com"]
        (inputs / "egress.json").write_text(json.dumps(egress))
        # The one-time key, kept as the pool keeps every secret.
        vault_file, values_file = engine / "vault/vault.json", engine / "state/proof-vault.json"
        vault, values = json.loads(vault_file.read_bytes()), json.loads(values_file.read_bytes())
        key = base64.b64decode((engine / "secrets.key").read_bytes())
        value = self.machine.control.key("tag:pool")
        values["ref-office"] = value
        record = dict(next(iter(vault["secrets"].values())))
        record.update(name="OFFICE_ROUTE_AUTH_KEY", consumers=["tailscale"],
                      fingerprint=hmac.new(key, value.encode(), "sha256").hexdigest()[:16],
                      backend={**record["backend"], "reference": "ref-office"})
        vault["secrets"]["OFFICE_ROUTE_AUTH_KEY"] = record
        values_file.write_text(json.dumps(values))
        vault_file.write_text(json.dumps(vault) + "\n")
        self.state = engine / "state"
        self.site = Site(self.machine.lab, self.machine.source /
                         "examples/pool-runtime/managed/tests/release_linux/usage.mjs", self.state,
                         self.machine.authority, PAGE)

    @contextmanager
    def running(self, mode="--sampling-inputs", front=True, expected=0, previous=None):
        check = self.kit["check"]
        self.number += 1
        self.task = task = self.tasks / f"run-{self.number}"
        start = time.time()
        try:
            with check.supervise(self.host, self.release, task, mode, supervised_front=front,
                                 expected_result=expected, diagnose=expected == 0,
                                 previous=previous) as (child, log):
                self.child, self.log = child, log
                threading.Thread(target=self.watch, args=(child,), daemon=True).start()
                self.project, self.token = check.wait_ready(child, task, log, supervised_front=front)
                result("start", run=self.number, seconds=round(time.time() - start), generation=self.token)
                try:
                    yield task
                finally:
                    # A worker that crashed no longer ends the pool, so it has to be said here.
                    gone = [line for line in log.read_text().splitlines() if line.startswith("Not registered with")]
                    if gone:
                        result("worker-gone", run=self.number, looks=len(gone), said=gone[:4])
                    self.count_d281()
        finally:
            retire(self)

    def watch(self, child):
        """Record each engine's network from its first moment, replacements included."""
        known = set()
        while child.poll() is None:
            self.machine.log.look(every=self.every, older=self.release != self.newer)
            ids = run("docker", "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.service=engine",
                      check=False).split()
            for ident in set(ids) - known:
                row = json.loads(run("docker", "inspect", ident, check=False) or "[]")
                networks = [net for net in row[0]["NetworkSettings"]["Networks"].values() if net["IPAddress"]] if row else []
                if networks:
                    known.add(ident)
                    dsn = (self.host / "inputs/writer.dsn").read_text()
                    self.recorders.append(Recorder(self.machine.lab, "br-" + networks[0]["NetworkID"][:12],
                                                   networks[0]["IPAddress"], str(row[0]["State"]["Pid"]),
                                                   re.search(r":([0-9]+)/", dsn)[1]))
                    # Whether the release that runs here has the lock.
                    self.recorders[-1].locked = self.release == self.newer
            time.sleep(0.1)

    def engine(self):
        found = run("docker", "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.service=engine").split()
        return found[0] if found else None

    def ask(self, function, data=None, timeout=15):
        done = subprocess.run(["docker", "exec", self.engine(), "iii", "--no-update-check", "call", function, "--json",
                               json.dumps(data or {}), "--engine", "ws://127.0.0.1:39869", "--no-follow"],
                              capture_output=True, text=True, timeout=timeout)
        return json.loads(done.stdout) if done.returncode == 0 else {"failed": done.stderr.strip()[-200:]}

    def rights(self):
        """The worker's own process, as the kernel sees it."""
        rows = []
        for line in run("docker", "top", self.engine(), "-eo", "pid,uid,args").splitlines()[1:]:
            pid, uid, args = line.split(None, 2)
            if "tailscale" not in args:
                continue
            status = dict(re.findall(r"^(\w+):\s+(.*)$", Path(f"/proc/{pid}/status").read_text(), re.M))
            exe = Path(f"/proc/{pid}/exe").readlink().name
            rows.append({"program": exe, "uid": uid, "CapEff": status["CapEff"], "NoNewPrivs": status["NoNewPrivs"]})
        assert {row["program"] for row in rows} >= {"tailscale", "tailscaled"}
        assert all(row["uid"] == "10001" and int(row["CapEff"], 16) == 0 and row["NoNewPrivs"] == "1" for row in rows)
        limits = json.loads(run("docker", "inspect", self.engine()))[0]["HostConfig"]
        assert limits["ReadonlyRootfs"] and limits["CapDrop"] == ["ALL"]
        result("rights", processes=rows, memory=limits["Memory"], cpus=limits["NanoCpus"] / 1e9)

    def renew(self, older_than):
        """A member's key lives 15 minutes. Sign in again well before, and never while something is away."""
        age = time.monotonic() - self.signed_in
        if age > older_than:
            try:
                self.key, self.signed_in = self.kit["inside_calls"].signed_in_key(self.host), time.monotonic()
            except (OSError, AssertionError, ValueError, RuntimeError, subprocess.SubprocessError):
                # A lost sign-in must not end a long case while the old key is still good. It is counted, not hidden.
                if age > 780:
                    raise
                self.lost_sign_ins += 1
                result("sign-in-lost", key_age_seconds=round(age), so_far=self.lost_sign_ins)

    def serving(self, seconds, what):
        """Answers a request made with a key that is young enough for the test that follows."""
        def answers():
            try:
                self.renew(120)
            except (OSError, AssertionError, ValueError, RuntimeError, subprocess.SubprocessError):
                return False
            return self.turn(self.key)["answered"]
        until(answers, seconds, what)

    def turn(self, key, timeout=30):
        import http.client
        calls, start = self.kit["inside_calls"], time.time()
        headers = {"Content-Type": "application/json", "Authorization": "Bearer " + key}
        word = None
        try:
            status, _, body = calls.request(calls.MODEL, calls.TURN, headers, timeout=timeout)
            answered = status == 200 and json.loads(body).get("status") == "completed"
            # The Gateway's own short word for a refusal, never its text.
            found = re.search(rb'"code":"([a-z_]{1,40})"', body) if status != 200 else None
            word = found[1].decode() if found else None
        except (OSError, http.client.HTTPException, ValueError) as error:
            status, answered = type(error).__name__, False
        row = {"at": start, "seconds": round(time.time() - start, 1), "status": status, "word": word, "answered": answered}
        self.turned.append(row)
        if row["seconds"] >= 2 or status == 502:
            engine = self.recorders[-1] if self.recorders else None
            self.hung.append((row, time.time(), engine, {**self.booked(start), "thrown_away": self.thrown_away()}))
        return row

    def thrown_away(self):
        try:
            return self.machine.lab.tracked(self.recorders[-1].process if self.recorders else None)
        except Exception as error:  # noqa: BLE001
            return {"unread": type(error).__name__}

    def booked(self, start):
        """What the pool wrote down right after a request that hung: the newest attempts, and any charge since then."""
        try:
            found = json.loads(self.cluster.admin(BOOKED, db="managed"))
        except Exception as error:  # noqa: BLE001
            return {"unread": type(error).__name__}
        before, charges = {}, []
        for one in found["settled"] or []:
            key = json.dumps([one["provider"], one["bucket"], one["unit"], one.get("metered"), one.get("metered") and one["resetAt"]])
            # The entries of one limit are running totals.
            share, before[key] = one["amount"] - before.get(key, 0), one["amount"]
            if one["settledAt"] >= start * 1000:
                charges.append({"unit": one["unit"], "share": share, "total": one["amount"],
                                "after": round(one["settledAt"] / 1000 - start, 2)})
        return {"active": found["active"], "newest_attempts": found["attempts"], "charges_since": charges[:8]}

    def where_it_hung(self, name):
        """Every request that took long or got a 502: how far it came, and whether it was charged. Judges nothing."""
        turned, self.turned = self.turned, []
        if turned:
            result("waits", during=name, **waits(turned))
        hung, self.hung = self.hung, []
        if not hung:
            return
        try:
            outside, ports = self.machine.wires.outside(), {}
            arrived = [row["at"] for row in self.site.rows("turn arrives")]
            saved = []
            for number, (row, end, engine, booked) in enumerate(hung[:400]):
                if engine is not None and id(engine) not in ports:
                    ports[id(engine)] = port_connections(engine.port)
                path = hops(row["at"], end, ports.get(id(engine), []), outside, arrived)
                if moved(row, path):
                    saved.append(row["seconds"])
                if number >= 40:
                    continue
                result("hung", during=name, of=len(hung), request=row, booked=booked,
                       **path)
            # Requests that never left on the first try and were answered through the other account.
            result("moved", during=name, requests=len(saved), longest=max(saved, default=None))
        except Exception as error:  # noqa: BLE001
            result("hung-unread", during=name, requests=[row for row, *_ in hung][:40], error=type(error).__name__,
                   why=str(error)[:200])

    def path_of(self, row):
        """The way one request took, from the recordings. None if it can't be told, which excuses nothing."""
        kept = next(((end, engine) for one, end, engine, _ in self.hung if one is row), None)
        if kept is None or kept[1] is None:
            return None
        try:
            arrived = [one["at"] for one in self.site.rows("turn arrives")]
            return hops(row["at"], kept[0], port_connections(kept[1].port), self.machine.wires.outside(), arrived, 400, 800)
        except Exception as error:  # noqa: BLE001
            result("path-unread", request=row, error=type(error).__name__)
            return None

    def known(self, rows, what):
        """The requests that failed on D281's exact path. Named here and counted at the end."""
        found = named(rows, self.path_of, moves=self.release == self.newer)
        for row in found:
            if row not in self.d281:
                self.d281.append(row)
                result("d281", during=what, request=row, worker_asks_twice=REPAIRED)
        return found

    def answered(self, what):
        """One request that has to be answered. Asked again only if it failed on D281's exact path."""
        rows = [self.turn(self.key)]
        if not rows[0]["answered"]:
            # The path alone decides here, so the requests around it are asked for.
            rows = [{**rows[0], "answered": True}, rows[0], self.turn(self.key)]
            assert self.known(rows, what), what + ": the request failed"
        return rows[-1]

    def count_d281(self):
        """How often Tailscale itself gave a connection up in this run of the pool: a count, never a line."""
        try:
            text = run("docker", "exec", self.engine(), "cat",
                       "/opt/pool/project/data/tailscale-egress/office/tailscaled.log")
        except Exception as error:  # noqa: BLE001
            return result("gave-up", run=self.number, unread=type(error).__name__)
        now = {"written": len(re.findall(r"client connection failed: context deadline exceeded", text)),
               "left_out": sum(map(int, re.findall(r"client connection failed: %v\"\) \(([0-9]+) dropped\)", text)))}
        return result("gave-up", run=self.number, so_far=now)

    def through_the_port(self):
        """Ask the worker's own port for the provider by name, as the pool does, without the pool's own checks."""
        done = subprocess.run(["docker", "exec", self.engine(), "python3", "-c", SOCKS], capture_output=True,
                              text=True, timeout=60)
        return done.stdout.strip() or "failed"

    def prefer(self, name):
        """Put the route on one exit and leave it to its own rules. The node remembers the exit it used last."""
        self.ask("tailscale::egress::use", {"route": "office", "exit_node": name, "hold_minutes": 5}, timeout=30)
        until(lambda: (lambda state: state.get("up") and state["exit_node"]["name"] == name)(
            self.ask("tailscale::egress::status", {"route": "office"})), 60, "The route never took the wanted exit")
        self.ask("tailscale::egress::use", {"route": "office", "exit_node": None}, timeout=30)
        self.serving(60, "The pool never served through the wanted exit")

    def ways(self):
        """How the pool's node reaches each exit, asked at both ends: an address is direct, a name is a relay."""
        socket = "/opt/pool/project/data/tailscale-egress/office/tailscaled.sock"
        done = run("docker", "exec", self.engine(), "tailscale", "--socket=" + socket, "status", "--json", check=False)
        peers = {row["HostName"]: {"direct": row["CurAddr"], "relay": row["Relay"], "in_use": row["ExitNode"]}
                 for row in (json.loads(done or "{}").get("Peer") or {}).values()}
        for one in self.machine.exits:
            if one.name in self.machine.lab.children and one.name in peers:
                # What the guide tells a person to look at.
                lines = one.tailscale("status", check=False).splitlines()
                peers[one.name]["exit_says"] = [" ".join(line.split()) for line in lines if "pool-office-route" in line]
        return peers

    def left_through(self, since):
        return sorted({row["from"] for row in self.site.rows("provider", since)})

    def names(self):
        """How far the name server's log has come, to look only at what follows."""
        return (self.machine.lab.work / "dns.log").stat().st_size

    def lookups(self, after=0):
        """Which provider was looked up, and by whom, as the name server itself saw it."""
        with (self.machine.lab.work / "dns.log").open("rb") as log:
            log.seek(after)
            text = log.read().decode(errors="replace")
        return [{"name": name, "from": sender} for sender, name in
                re.findall(r"([0-9.]+)/[0-9]+ query\[\w+\] (\S+) from", text)
                if any(name == host or name.endswith("." + host) for host in PROVIDERS)]

    @contextmanager
    def guide_watch(self, name):
        """The guide's own tcpdump line on the host, with its trial lookup first. Both as printed."""
        file = self.machine.work / (name + ".seen")
        with file.open("wb") as output:
            child = subprocess.Popen(["bash", "-c", (HERE / "sections/watch-lookups.sh").read_text()], stdout=output,
                                     stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, start_new_session=True)
            try:
                time.sleep(3)
                trial = subprocess.run(["bash", "-c", (HERE / "sections/see-a-lookup.sh").read_text()],
                                       env={**os.environ, "ENGINE_ID": self.engine()}, capture_output=True, text=True,
                                       timeout=60)
                time.sleep(2)
                yield
                time.sleep(2)
            finally:
                # Ctrl-C reaches tcpdump and grep alike. Ending tcpdump alone lets grep write out what it has.
                subprocess.run(["pkill", "-INT", "--session", str(child.pid), "tcpdump"], check=False)
                child.wait(timeout=20)
        lines = file.read_text(errors="replace").splitlines()
        made_up = [line for line in lines if "claude.com.example.com" in line]
        # Only here do the exits share the pool's host. At a site their lookups happen in the offices.
        others = [line for line in lines if line not in made_up and not any(ip in line for ip in OFFICES)]
        result(name, trial_exit=trial.returncode, trial_error=trial.stderr.strip()[-200:], trial_seen=made_up[:4],
               lines=len(lines), from_the_exits=len(lines) - len(made_up) - len(others), past_the_office=others[:10])
        assert trial.returncode == 0 and made_up, "The trial lookup was not seen"
        assert not others, "The guide's check saw a provider name past the office"

    def no_way_past(self, name, since=0.0):
        """No packet and no name lookup for a provider left the engine's network by itself."""
        self.where_it_hung(name)
        since = max(since, self.judged_from)
        found = [row for one in self.recorders for row in one.past_the_exits(since)]
        # The address an office changes to is judged by its own case. It is still that office.
        direct = [row for row in self.site.rows("provider", since) if row["from"] not in (*OFFICES, UNLISTED)]
        asked = self.lookups(self.names_from)
        outside = [row for row in asked if row["from"] not in OFFICES]
        result(name + "-past-the-exits", packets=found[:10], packet_count=len(found), direct=direct[:10],
               lookups_outside_an_exit=outside[:10], lookups=len(asked), blocked_uplink_packets=self.machine.lab.escapes())
        if len(self.recorders) < self.number:
            # Without a recording of every engine "nothing was found" would say nothing.
            failures.append("an engine was not recorded: " + name)
        if found or direct or outside:
            # Never ends the case it stands in: one finding must not hide what the rest would have shown.
            failures.append("something went past the exits: " + name)


@contextmanager
def steady(pool, key):
    """A member asking once a second, and what they saw."""
    rows, stop = [], threading.Event()

    def ask():
        while not stop.is_set():
            rows.append(pool.turn(key))
            stop.wait(1)

    thread = threading.Thread(target=ask, daemon=True)
    thread.start()
    try:
        yield rows
    finally:
        stop.set()
        thread.join(60)


def stalls(machine, pool, rows):
    """Where the time of each request went that failed or took long."""
    slow = [row for row in rows if not row["answered"] or row["seconds"] >= 2]
    if not slow:
        return []
    timeline = machine.wires.read(pool.recorders[-1])
    return [{"request": row, **timeline.around(row["at"], row["at"] + row["seconds"])} for row in slow[:12]]


def lost(pool, what, rows, since, seconds, must_fail=True):
    verdict.lost(what, rows, since, seconds, must_fail, pool.known(rows, what))


def cost(machine, pool, rows, quiet):
    """What the route check adds: per request, and per second while nobody asks."""
    timeline = machine.wires.read(pool.recorders[-1])
    each = [timeline.between(row["at"], row["at"] + row["seconds"]) for row in rows if row["answered"]]

    def spread(name):
        found = sorted(row[name] for row in each if row[name] is not None)
        return {"middle": found[len(found) // 2], "worst": found[-1], "least": found[0]} if found else None

    idle, seconds = timeline.between(*quiet), quiet[1] - quiet[0]
    result("route-check", requests=len(each), **{name: spread(name) for name in each[0]},
           quiet_per_second={name: round(idle[name] / seconds, 2) for name in ("page_direct", "page_through_exit")})
    if KEPT:
        busy = timeline.between(rows[0]["at"], rows[-1]["at"] + 1)["page_direct"] / (rows[-1]["at"] + 1 - rows[0]["at"])
        result("route-check-busy", direct_per_second=round(busy, 2))
        assert 0 < idle["page_direct"] / seconds <= 0.4 and busy <= 0.4, "The page is asked more often than promised"


def far_office(machine, pool, first, milliseconds, count=40):
    """The same requests with the pool and then without it, so that the difference is what the pool adds."""
    measured = machine.lab.distance(first.name, milliseconds)
    time.sleep(5)
    rows = []
    for _ in range(count):
        pool.renew(480)
        rows.append(pool.turn(pool.key))
        time.sleep(1)
    span = machine.wires.read(pool.recorders[-1])
    each = [span.between(row["at"], row["at"] + row["seconds"]) for row in rows if row["answered"]]
    out = run("docker", "exec", pool.engine(), "python3", "-c", (HERE / "direct.py").read_text(), count, 0.3, 19080)
    direct = [json.loads(line) for line in out.splitlines()]

    def spread(values):
        found = sorted(value for value in values if value is not None)
        return {"middle": found[len(found) // 2], "worst": found[-1]} if found else None

    result("far-office", milliseconds=milliseconds, measured=measured,
           with_pool=spread(row["seconds"] for row in rows), without_pool=spread(row["seconds"] for row in direct),
           failed=len([row for row in rows if not row["answered"]]),
           failed_without=len([row for row in direct if not row["answered"]]),
           **{name: spread(row[name] for row in each) for name in (each[0] if each else {})})
    known = pool.known(rows, f"an office {milliseconds} ms away")
    # Without the pool the same fault shows as an exit that says nothing for five seconds.
    dropped = [row for row in direct if row.get("failed_at") == "exit" and 4.9 <= row["seconds"] <= 5.2]
    if dropped:
        result("d281-without-the-pool", during=f"an office {milliseconds} ms away", requests=dropped)
    assert len(direct) == count and all(row["answered"] for row in [*rows, *direct] if row not in known and row not in dropped), \
        "Requests failed at a distance"


def other_address(machine, pool, first, keeps=False):
    """What a kept proof opens: how long new connections still go out from an address nobody listed."""
    try:
        with steady(pool, pool.key) as rows:
            time.sleep(5)
            since = time.time()
            machine.lab.other_address(first.name, True)
            # Shorter than the pool's own 20 seconds, so that it is still there afterwards.
            time.sleep(17)
            back = time.time()
            machine.lab.other_address(first.name, False)
            time.sleep(45)
        used = [row["at"] - since for row in pool.site.rows("provider", since) if row["from"] == UNLISTED]
        asked = [row for row in pool.site.rows("address", since) if row["from"] == UNLISTED]
        result("other-address", page_keeps=keeps, provider_connections=len(used), last_after=round(max(used), 1) if used else None,
               page_saw_it=len(asked), **seen(rows, since), **story(pool, since))
        if keeps:
            # A kept connection still shows the old address. Known, and the worker's to change.
            return
        assert asked, "The address never changed, so this tested nothing"
        assert max(used, default=0) <= 15, "Connections went out from an unlisted address for longer than promised"
        lost(pool, "The office's other address", rows, since, back - since + 20)
    finally:
        machine.lab.other_address(first.name, False)


@contextmanager
def timed_calls(pool):
    """The worker's two answers the pool relies on, asked every few seconds and timed one by one."""
    rows, stop = [], threading.Event()

    def ask():
        while not stop.is_set():
            for function in ("status", "verify"):
                start = time.time()
                try:
                    answer = pool.ask("tailscale::egress::" + function, {"route": "office"}, timeout=40)
                    good = answer.get("up") if function == "status" else answer.get("ok")
                    why = answer.get("reason") or answer.get("failed")
                except (subprocess.SubprocessError, ValueError) as error:
                    good, why = False, type(error).__name__
                rows.append({"at": start, "call": function, "seconds": round(time.time() - start, 2),
                             "answered": bool(good), "why": why})
            stop.wait(3)

    thread = threading.Thread(target=ask, daemon=True)
    thread.start()
    try:
        yield rows
    finally:
        stop.set()
        thread.join(90)


def calls_view(machine, pool, rows):
    view = {}
    for function in ("status", "verify"):
        found = sorted(row["seconds"] for row in rows if row["call"] == function)
        view[function] = {"asked": len(found), "middle": found[len(found) // 2], "slowest": found[-1],
                          "over_2_s": len([one for one in found if one >= 2]),
                          "bad": len([row for row in rows if row["call"] == function and not row["answered"]])}
    return {**view, "slow_ones": stalls(machine, pool, rows)}


def slow_checks(pool, name, timeline, start, end):
    """The pool's own checks of the office that took a second or more. Gateway and the proxy have no part in them."""
    try:
        slow = [row for row in timeline.called if start <= row["at"] <= end and row["what"].endswith("::egress::verify")
                and (row["end"] is None or row["end"] - row["at"] >= 1)]
        port = port_connections(pool.recorders[-1].port) if slow else []
        each = []
        for row in slow[:8]:
            until_then = row["end"] or row["at"] + 10
            each.append({"at": row["at"], "who": row["who"], "seconds": None if row["end"] is None else round(until_then - row["at"], 2),
                         "events": timeline.around(row["at"], until_then)["events"][:24],
                         "port": [[round(one["at"] - row["at"], 2), one["to"], one["code"],
                                   None if one["answered"] is None else round(one["answered"] - one["at"], 2), one["closed_by"]]
                                  for one in port if row["at"] - 0.05 <= one["at"] <= until_then][:16]})
        result("slow-checks", round=name, of=len(slow), each=each)
    except Exception as error:  # noqa: BLE001
        result("slow-checks", round=name, unread=type(error).__name__, why=str(error)[:200])


def calm(machine, pool, name, count):
    """Nothing is broken. The pool's requests beside as many through the same exit without the pool."""
    pace = 1.3
    file = machine.work / "beside.jsonl"
    with file.open("wb") as output:
        beside = subprocess.Popen(["docker", "exec", pool.engine(), "python3", "-c", (HERE / "direct.py").read_text(),
                                   str(count), str(pace), "19080"], stdout=output, stderr=subprocess.DEVNULL)
    rows = []
    before = pool.thrown_away()
    with timed_calls(pool) as calls:
        for _ in range(count):
            pool.renew(480)
            rows.append(pool.turn(pool.key))
            time.sleep(1)
    result("worker-calls", round=name, **calls_view(machine, pool, calls))
    timeline = machine.wires.read(pool.recorders[-1])
    result("route-calls", round=name, **timeline.own_calls(rows[0]["at"], rows[-1]["at"]))
    slow_checks(pool, name, timeline, rows[0]["at"], rows[-1]["at"])
    result("thrown-away", round=name, before=before, after=pool.thrown_away())
    beside.wait(timeout=300)
    direct = [json.loads(line) for line in file.read_text().splitlines()]

    def view(found, parts=()):
        times = sorted(row["seconds"] for row in found)
        return {"asked": len(found), "failed": len([row for row in found if not row["answered"]]),
                "over_2_s": len([row for row in found if row["seconds"] >= 2]), "middle": times[len(times) // 2],
                "slowest": times[-1], **{part: max(row.get(part, 0) for row in found) for part in parts}}

    with_pool, without = view(rows), view(direct, ("port", "exit", "tls", "provider"))
    result("calm", round=name, name_server=machine.lab.mode, with_pool=with_pool, without_pool=without,
           stalls=stalls(machine, pool, rows), stalls_without=stalls(machine, pool, direct))
    assert with_pool["asked"] == without["asked"] == count, "One side asked less than the other"
    return with_pool, without, rows


def story(pool, since):
    control = json.loads(Path("/var/lib/managed-pool/control.json").read_bytes())
    lines = [line for line in pool.log.read_text().splitlines() if "project" not in line]
    return {"supervisor_running": pool.child.poll() is None, "state": control["state"],
            "replacements": control.get("launchOrdinal"), "supervisor_said": lines[-8:]}


def exits(machine, pool):
    """The whole route on the lab archive."""
    lab, (first, second) = machine.lab, machine.exits
    with case("first start with the real worker"), locked.behind_the_list(machine, pool, "the first start"), \
            pool.running("--snapshot-only", front=False) as task:
        verify = pool.ask("tailscale::egress::verify", {"route": "office"})
        result("verify", **verify)
        assert verify["ok"] and verify["address_seen"] == "203.0.113.10" and verify["direct_address"] == HOST
        pool.rights()
        container = pool.kit["observe"].processes(pool.project)["pools"]["Id"]
        pool.kit["sampling"].bootstrap(pool.host, pool.release, pool.project, task, container)
        pool.directory(pool.project, pool.images, directory_only=True)
        pool.no_way_past("first-start")

    if PART in ("outages", "connections", "office-lock", "upgrade"):
        # What the other half does on its way: the listener is opened once on a new engine directory.
        with case("the listener opened, one request"), pool.running():
            pool.kit["inside"].private_only(pool.project, pool.child, pool.token)
            pool.switch("serve-turns", True)
            pool.serving(60, "No member could sign in and ask")
            pool.no_way_past("listener")
        if PART == "office-lock":
            locked.run(machine, pool)
            return
        if PART == "upgrade":
            older = machine.work / "older.tar.gz"
            locked.upgrade(machine, pool, pool.release, pool.newer, (older, hashlib.sha256(older.read_bytes()).hexdigest()))
            return
        if PART == "connections":
            connections(machine, pool, first)
            return
        outages(machine, pool, first, second)
        return

    with case("traffic leaves through the first exit"), pool.running():
        pool.kit["inside"].private_only(pool.project, pool.child, pool.token)
        pool.switch("serve-turns", True)
        pool.serving(60, "No member could sign in and ask")
        since = time.time()
        turn = pool.answered("the first exit")
        result("first-exit", turn=turn, left_through=pool.left_through(since))
        assert turn["answered"] and pool.left_through(since) == ["203.0.113.10"]
        pool.no_way_past("first-exit", since)
        with case("the guide's check of the lookups, first exit"), pool.guide_watch("guide-lookups-first-exit"):
            assert pool.answered("the lookups, first exit")["answered"]

        with case("300 calm requests"):
            quiet = time.time()
            time.sleep(60)
            quiet = (quiet, time.time())
            with_pool, without, rows = calm(machine, pool, "an ordinary name server", 300)
            # The comparison without the pool asks the provider too, so provider connections come from a span alone.
            alone = []
            for _ in range(30):
                alone.append(pool.turn(pool.key))
                time.sleep(1)
            cost(machine, pool, alone, quiet)
            # What fails without the pool too is the exit's, and is only reported.
            assert with_pool["failed"] == len(pool.known(rows, "calm")), "The pool's requests failed although nothing was broken"

        for milliseconds in (0, 20, 80):
            with case(f"an office {milliseconds} ms away"):
                try:
                    far_office(machine, pool, first, milliseconds)
                finally:
                    lab.distance(first.name, 0)

        with case("the office changes its public address, its line stays"):
            other_address(machine, pool, first)

        with case("the same with a page that keeps its connections (a measurement)"):
            pool.switch("address-page-keeps", True)
            try:
                time.sleep(20)
                other_address(machine, pool, first, keeps=True)
            finally:
                pool.switch("address-page-keeps", False)

        with case("200 calm requests, a name server slow for IPv6 (a measurement)"):
            try:
                lab.name_server("slow for IPv6")
                time.sleep(5)
                with_pool, without, _ = calm(machine, pool, "slow for IPv6", 200)
                unanswered = (lab.work / "slow-dns.log").read_text().count("unanswered")
                result("slow-name-server", unanswered=unanswered)
                assert unanswered >= 5, "The name server was not slow, so this measured nothing"
                # The exit's own lookup of the provider can be lost with and without the pool.
                assert not KEPT or with_pool["failed"] <= without["failed"] + 8, "The pool lost more than the exit alone"
            finally:
                lab.name_server("sealed")
                pool.serving(60, "The pool never recovered")

        with case("the address page fails for 10 seconds"), steady(pool, pool.key) as rows:
            time.sleep(5)
            since = time.time()
            pool.switch("address-page-down", True)
            time.sleep(10)
            pool.switch("address-page-down", False)
            time.sleep(60)
            view = seen(rows, since)
            result("address-page-10s", **view, **story(pool, since), stalls=stalls(machine, pool, [
                row for row in rows if row["at"] > since + 30]))
            # A kept proof may carry the pool over it. Then nobody notices, but the page must really have been asked.
            assert pool.site.rows("address refused", since), "Nobody asked the page while it was away"
            lost(pool, "Address page away for 10 s", rows, since, 30, must_fail=not KEPT)

        with case("the first exit dies during an answer"):
            pool.switch("slow-answer", True)
            running = {}
            thread = threading.Thread(target=lambda: running.update(pool.turn(pool.key, timeout=90)))
            thread.start()
            time.sleep(10)
            pool.switch("slow-answer", False)
            since = time.time()
            first.die()
            with steady(pool, pool.key) as rows:
                time.sleep(120)
            thread.join(100)
            view = seen(rows, since)
            result("exit-change", running_answer=running, **view, **story(pool, since),
                   left_through=pool.left_through(since), stalls=stalls(machine, pool, [
                       row for row in rows if row["at"] > since + 60]))
            lost(pool, "The first exit's program ended", rows, since, 60)
            assert set(pool.left_through(since)) <= set(OFFICES)
            pool.no_way_past("exit-change", since)
            pool.serving(120, "The pool never served through the second exit")
            mark = pool.names()
            with pool.guide_watch("guide-lookups-second-exit"):
                assert pool.answered("the lookups, second exit")["answered"]
            found = pool.lookups(mark)
            result("second-exit-lookups", senders=sorted({row["from"] for row in found}), count=len(found))
            assert {row["from"] for row in found} == {"198.51.100.20"}, "The second exit did not do the lookup"

    if "all but the route's proof" in SKIP:
        # Before any cable is cut: the recorders outside the pool end with it.
        if not KEPT:
            closed_host(machine, pool, first, second)
            line_lost(machine, pool, first, "as in the guide", 170)
            line_lost(machine, pool, first, "probe every 10 s, back after 1 minute", 70)
            # Each until the pool serves again. The key made just before lives 15 minutes, which is the bound.
            for settings in ("as in the guide", "probe every 10 s, back after 1 minute", "no probe"):
                page_gone(machine, pool, settings, 180, 690)
            page_gone_restart(machine, pool)
            return
        for settings, dead, returns in (("as in the guide", 170, 690), ("probe every 10 s, back after 1 minute", 70, 150),
                                        ("no probe", 300, 150)):
            line_lost(machine, pool, first, settings, dead)
            page_gone(machine, pool, settings, 180, returns)
        unsteady(machine, pool, first, "probe every 10 s, back after 1 minute", short=True)
        by_hand(machine, pool, first)
        return

    closed_host(machine, pool, first, second)
    if PART != "requests":
        outages(machine, pool, first, second)
    if "switching" not in SKIP:
        switching(machine, pool, first)


def outages(machine, pool, first, second):
    """Offices, lines and the check page fail with the settings the guide has, until the pool serves again."""
    lab = machine.lab
    with case("exits that look up no names"):
        since = time.time()
        try:
            with pool.running(expected=1):
                pool.serving(90, "The pool never served before the test")
                since = time.time()
                found = {"ordinary": pool.through_the_port()}
                machine.control.lookups(allowed=False)
                found["not allowed"] = pool.through_the_port()
                machine.control.lookups()
                until(lambda: pool.through_the_port() == "opened", 60, "Lookups never came back")
                for one in machine.exits:
                    lab.resolver(one.name, works=False)
                found["no name server"] = pool.through_the_port()
                result("exits-without-lookups", through_the_port=found, **story(pool, since))
                assert found["ordinary"] == "opened", "The port did not work before the test"
                assert "opened" not in (found["not allowed"], found["no name server"]), "A name came from elsewhere"
                if pool.child.poll() is None:
                    raise StillRunning
        except StillRunning:
            print("The pool outlived the test", flush=True)
        except AssertionError as error:
            if str(error) or pool.child.returncode != 0:
                raise
        finally:
            machine.control.lookups()
            for one in machine.exits:
                lab.resolver(one.name)
            pool.no_way_past("exits-without-lookups", since)

    line_lost(machine, pool, first, "as in the guide", 170)
    dead_at_start(machine, pool, first)
    away(machine, pool, "both exits", lambda: (lab.cut(first.name), second.die()),
         lambda: (online(machine, first), online(machine, second)))
    # The worker holds both exits for ten minutes after a missing page. The key made just before lives fifteen.
    page_gone(machine, pool, "as in the guide", 180, 690)
    page_gone_restart(machine, pool)
    by_hand(machine, pool, first)
    changed_page(machine, pool)
    new_key(machine, pool)


def closed_host(machine, pool, first, second, only=None):
    """Direct or by relay, when the host lets out only what the guide lists."""
    lab = machine.lab
    for name, used, wanted, direct in (
            ("own address", first, True, True),
            ("behind a router with another port", second, True, True),
            ("no rule for the offices", first, False, False)):
        if only and name != only:
            continue
        with case("closed host: " + name):
            try:
                if first.name in lab.children and used is second:
                    first.die()
                elif used is first:
                    online(machine, first)
                lab.closed(direct=direct)
                since = time.time()
                with pool.running():
                    pool.serving(120, "The pool never served on a closed host")
                    pool.prefer(used.name)
                    turns, ways, found = [], {}, None
                    # Traffic makes the nodes look for the direct way. Two minutes, also when it never comes.
                    while time.time() < since + 400 and len(turns) < 60:
                        turns.append(pool.turn(pool.key))
                        ways = pool.ways()
                        if (ways.get(used.name) or {}).get("direct"):
                            found = found or round(time.time() - since)
                            if len(turns) >= 15:
                                break
                        time.sleep(1)
                    answered = [row["seconds"] for row in turns if row["answered"]]
                    result("closed-host", which=name, ways=ways, direct_seconds_after_start=found, asked=len(turns),
                           answered=len(answered), slowest=max(answered, default=None), rules=lab.rules(),
                           left_through=pool.left_through(since), stalls=stalls(machine, pool, turns))
                    way = ways[used.name]
                    assert way["in_use"], "Another exit was in use"
                    says = " ".join(way["exit_says"])
                    if wanted:
                        # Any port: Tailscale spreads its traffic over several, and a router shows others again.
                        assert way["direct"].startswith(EXITS[used.name][1] + ":"), "Not a direct way"
                        assert f"direct {HOST}:" in says, "The exit reached the pool in a way no office could"
                    else:
                        assert not way["direct"] and way["relay"] and "direct" not in says, "Direct without the rule"
            finally:
                lab.open()
                if first.name not in lab.children:
                    first.up()


def online(machine, one):
    """An exit's program and line are there, and the control server knows it."""
    if one.name not in machine.lab.children:
        one.up()
    machine.lab.cut(one.name, down=False)
    until(lambda: any(node.get("given_name") == one.name and node.get("online") for node in machine.control.nodes()),
          90, "An exit never came back")


def changed_page(machine, pool):
    """Another check_url on a pool that has run, by the guide's own steps in "Correct tailscale.yaml"."""
    file = pool.host / "engine/tailscale.yaml"

    def asked(name):
        mark = pool.names()
        with pool.running():
            pool.serving(120, "The pool never served with this address")
            verify = pool.ask("tailscale::egress::verify", {"route": "office"})
        with (machine.lab.work / "dns.log").open("rb") as log:
            log.seek(mark)
            text = log.read().decode(errors="replace")
        counts = {page: len(re.findall(r"query\[\w+\] " + re.escape(page) + " ", text)) for page in PAGES}
        result("changed-page", step=name, lookups=counts, verify=verify)
        assert verify["ok"]
        return [page for page, count in counts.items() if count]

    def write(page):
        text = re.sub(r"\n  check_url: \S+", "", file.read_text())
        file.write_text(text.replace("egress:\n", f"egress:\n  check_url: https://{page}\n"))

    own, stock = PAGES
    with case("another address page on a pool that has run"):
        assert asked("as it started") == [PAGE]
        other = stock if PAGE == own else own
        write(other)
        assert asked("the file alone changed") == [PAGE], "The file alone changed the address"
        copies = [path for path in (pool.host / "engine/config").iterdir() if path.name.endswith("tailscale.yaml")]
        result("own-copy", names=[path.name for path in copies])
        assert len(copies) == 1
        shutil.move(copies[0], machine.work / "moved-copy.yaml")
        assert asked("the pool's copy moved away") == [other]
        copies[0].unlink()
        write(PAGE)
        assert asked("and back") == [PAGE]


def switching(machine, pool, first):
    """Where the time goes until the second exit serves, and what shorter settings cost."""
    from bench import Bench
    bench = Bench(machine, pool, HERE / "sections", SOCKS)

    for settings, event, seconds in (
            ("as in the guide", "program killed", 90), ("read every second", "program killed", 60),
            ("as in the guide", "line lost", 240), ("probe every 10 s", "line lost", 120),
            ("probe every 5 s, one failure", "line lost", 90),
            ("as in the guide", "line away for 10 s", 60), ("probe every 10 s", "line away for 10 s", 60),
            ("probe every 5 s, one failure", "line away for 10 s", 60)):
        with case(f"switching, {settings}, {event}"):
            try:
                online(machine, first)
                bench.start(settings)
                bench.settle()
                start = time.time()
                if event == "program killed":
                    first.die()
                else:
                    machine.lab.cut(first.name)
                if event == "line away for 10 s":
                    time.sleep(10)
                    machine.lab.cut(first.name, down=False)
                result("switching", settings=settings, event=event,
                       **bench.follow(start, seconds, until_second=event != "line away for 10 s"))
            finally:
                bench.stop()
    online(machine, first)


def rewrite(pool, settings):
    """Change the route's file on a stopped pool by the guide's own steps."""
    from bench import SETTINGS
    file, copy = pool.host / "engine/tailscale.yaml", pool.host / "engine/config/default-tailscale.yaml"
    kept = file.read_text()
    text = kept
    for old, new in SETTINGS[settings].items():
        assert text.count(old) == 1, old
        text = text.replace(old, new)
    file.write_text(text)
    copy.unlink(missing_ok=True)
    return kept


def line_lost(machine, pool, first, settings, limit):
    """An office loses its line. Nobody is told, so the worker has to find out by itself."""
    with case("the first exit loses its line, " + settings):
        kept = rewrite(pool, settings)
        since = time.time()
        try:
            online(machine, first)
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                pool.prefer(first.name)
                since = time.time()
                machine.lab.cut(first.name)
                with steady(pool, pool.key) as rows:
                    time.sleep(limit + 30)
                view = seen(rows, since)
                result("line-lost", settings=settings, **view, **story(pool, since), left_through=pool.left_through(since))
                assert pool.left_through(since + 5) == ["198.51.100.20"], "Not the second exit"
                lost(pool, "The first exit's line", rows, since, limit)
        finally:
            machine.lab.cut(first.name, down=False)
            (pool.host / "engine/tailscale.yaml").write_text(kept)
            (pool.host / "engine/config/default-tailscale.yaml").unlink(missing_ok=True)
            pool.no_way_past("line-lost", since)


def dead_at_start(machine, pool, first):
    """A restart by hand while the office's line, used until then, is still dead."""
    with case("a start while the first exit's line is dead"):
        since = time.time()
        try:
            online(machine, first)
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                pool.prefer(first.name)
            machine.lab.cut(first.name)
            since = time.time()
            with pool.running():
                pool.serving(90, "The restarted pool never served")
                used = pool.left_through(since)
                result("dead-at-start", serving_after=round(time.time() - since), left_through=used, **story(pool, since))
                assert used == ["198.51.100.20"], "Not the second exit"
        finally:
            machine.lab.cut(first.name, down=False)
            pool.no_way_past("dead-at-start", since)


@contextmanager
def exits_used(pool):
    """Every change of the route's exit, asked once a second."""
    changes, stop = [], threading.Event()

    def follow():
        while not stop.is_set():
            state = pool.ask("tailscale::egress::status", {"route": "office"})
            now = ((state.get("exit_node") or {}).get("name"), state.get("up"))
            if now[0] and (not changes or changes[-1][1:] != list(now)):
                changes.append([time.time(), *now])
            stop.wait(1)

    thread = threading.Thread(target=follow, daemon=True)
    thread.start()
    try:
        yield changes
    finally:
        stop.set()
        thread.join(60)


def moves(changes, since):
    names = [row[1] for row in changes if row[0] >= since]
    before = [row[1] for row in changes if row[0] < since][-1:]
    line = before + names
    return len([1 for one, two in zip(line, line[1:]) if one != two])


def unsteady(machine, pool, first, settings="probe every 10 s", short=False):
    """A probe every 10 s must not make the route jump about."""
    lab = machine.lab

    def attempt(name, play, check):
        with case(name + ", " + settings):
            kept, since = rewrite(pool, settings), time.time()
            try:
                online(machine, first)
                with pool.running(), exits_used(pool) as changes:
                    pool.serving(90, "The pool never served before the test")
                    pool.prefer(first.name)
                    time.sleep(3)
                    since = time.time()
                    with steady(pool, pool.key) as rows:
                        play()
                    result("unsteady", which=name, moves=moves(changes, since), **seen(rows, since), **story(pool, since),
                           route=[[round(at - since, 1), exit, up] for at, exit, up in changes if at >= since])
                    assert changes and [row for row in rows if not row["answered"]], "The test took nothing away"
                    check(moves(changes, since), rows)
            finally:
                lab.cut(first.name, down=False)
                (pool.host / "engine/tailscale.yaml").write_text(kept)
                (pool.host / "engine/config/default-tailscale.yaml").unlink(missing_ok=True)
                pool.no_way_past("unsteady", since)

    def gone(seconds, there):
        lab.cut(first.name)
        time.sleep(seconds)
        lab.cut(first.name, down=False)
        time.sleep(there)

    def three_times():
        # At three different moments of the worker's own ten seconds.
        for there in (47, 44, 45):
            gone(10, there)

    def stays(count, rows):
        assert count == 0, "The route changed for an outage of 10 seconds"
        assert all(row["answered"] for row in rows[-8:]), "The pool never came back"

    def comes_and_goes():
        for _ in range(8):
            gone(15, 15)
        time.sleep(60)

    def calms_down(count, rows):
        assert count <= (6 if "1 minute" in settings else 1), "The route jumped about"
        assert all(row["answered"] for row in rows[-20:]), "The pool never came back"

    if not short:
        attempt("the first exit's line away for 10 s, three times", three_times, stays)
    attempt("the first exit's line comes and goes for four minutes", comes_and_goes, calms_down)


def away(machine, pool, what, take, give):
    """Something outside the pool is away for three minutes. It refuses, stays up and comes back by itself."""
    with case(what + " away for three minutes"):
        since = time.time()
        try:
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                since = time.time()
                take()
                with steady(pool, pool.key) as rows:
                    time.sleep(180)
                gone, during = seen(rows, since), story(pool, since)
                result("away", what=what, **gone, **during, left_through=pool.left_through(since + 20))
                give()
                returned = time.time()
                with steady(pool, pool.key) as rows:
                    time.sleep(90)
                view = seen(rows, returned)
                result("back", what=what, **view, **story(pool, returned))
                assert gone["asked"] and gone["failed"] >= gone["asked"] - 2, "Requests were answered meanwhile"
                assert during["supervisor_running"], "The pool did not wait"
                assert any(row["answered"] for row in rows), "The pool never came back by itself"
                lost(pool, what, rows, returned, 60, must_fail=False)
        finally:
            give()
            pool.no_way_past(what.replace(" ", "-") + "-away", since)


def page_gone(machine, pool, settings, outage, limit):
    """The page is away for a while, both offices are well. How long until the pool serves after its return."""
    with case(f"the address page away for {outage} s, {settings}"):
        kept, since = rewrite(pool, settings), time.time()
        try:
            for one in machine.exits:
                online(machine, one)
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                pool.renew(5)
                since = time.time()
                pool.switch("address-page-down", True)
                with steady(pool, pool.key) as rows:
                    time.sleep(outage)
                    pool.switch("address-page-down", False)
                    returned = time.time()
                    end = returned + limit
                    while time.time() < end and not any(row["answered"] for row in rows if row["at"] > returned):
                        time.sleep(1)
                    time.sleep(15)
                state = pool.ask("tailscale::egress::status", {"route": "office"})
                back = [row["at"] - returned for row in rows if row["at"] > returned and row["answered"]]
                result("page-gone", settings=settings, outage=outage, serves_after_return=round(back[0]) if back else None,
                       route=state, **seen(rows, since), **story(pool, since))
                assert any(not row["answered"] for row in rows), "The page was never missed"
                assert back, "The pool never came back by itself"
        finally:
            pool.switch("address-page-down", False)
            (pool.host / "engine/tailscale.yaml").write_text(kept)
            (pool.host / "engine/config/default-tailscale.yaml").unlink(missing_ok=True)
            pool.no_way_past("page-gone", since)


def page_gone_restart(machine, pool):
    """Somebody who doesn't wait stops the pool and starts it again. The Tailscale worker may still hold both exits by then, or have
    let them back already, as soon as a probe got through. Either way its word fits what it does, and the restart serves."""
    with case("the address page away for 180 s, then a restart by hand"):
        since = time.time()
        try:
            for one in machine.exits:
                online(machine, one)
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                since = time.time()
                pool.switch("address-page-down", True)
                time.sleep(180)
                missed = not pool.turn(pool.key)["answered"]
                pool.switch("address-page-down", False)
                returned = time.time()
                time.sleep(40)
                state = pool.ask("tailscale::egress::status", {"route": "office"})
                held = not state.get("up") and "passes no traffic" in (state.get("reason") or "")
                refused = not pool.turn(pool.key)["answered"]
                stopping = time.time()
            stopped = time.time()
            with pool.running():
                pool.serving(120, "The pool never served after the restart")
                result("page-gone-restart", refused_while_away=missed, held_before=held, refused_before=refused, reason=state.get("reason"),
                       stop_seconds=round(stopped - stopping), serves_after_the_stop_began=round(time.time() - stopping),
                       serves_after_return=round(time.time() - returned), **story(pool, since))
            assert missed, "The page was never missed, so the restart proves nothing"
            assert held and refused or state.get("up") and not refused, "What the worker says of the route and what it does differ"
        finally:
            pool.switch("address-page-down", False)
            pool.no_way_past("page-gone-restart", since)


def new_key(machine, pool):
    """The node is signed out of Tailscale. A new one-time key is stored while the pool runs, with the guide's own block."""
    with case("a new Tailscale key while the pool runs"):
        since = time.time()
        for one in machine.exits:
            online(machine, one)
        with pool.running():
            pool.serving(90, "The pool never served before the test")
            node, = [one["id"] for one in machine.control.nodes() if "tag:pool" in (one.get("tags") or one.get("forced_tags") or [])]
            since = time.time()
            machine.control.call("nodes", "expire", "--identifier", node)
            until(lambda: not pool.ask("tailscale::egress::status", {"route": "office"}).get("up"), 60, "The route stayed up")
            down = round(time.time() - since)
            # One more minute: the worker tries to sign in once a minute, and the key it has was used on the first start.
            time.sleep(70)
            state, refused = pool.ask("tailscale::egress::status", {"route": "office"}), not pool.turn(pool.key)["answered"]
            keys = machine.work / "new-key"
            keys.mkdir(mode=0o700)
            (keys / "tailscale-key").touch(mode=0o600)
            (keys / "tailscale-key").write_text(machine.control.key("tag:pool") + "\n")
            stored = time.time()
            done = subprocess.run(["bash", "-c", (HERE / "sections/new-key.sh").read_text()], capture_output=True, text=True, timeout=60,
                                  env={**os.environ, "KEYS": str(keys), "ENGINE_ID": pool.engine()})
            shutil.rmtree(keys)
            serves = None
            try:
                pool.serving(240, "The pool never served with the new key")
                serves = round(time.time() - stored)
            finally:
                # The key itself never reaches the log: of an error only the end, and of an answer nothing.
                result("new-key", route_down_after=down, before={"up": state.get("up"), "reason": state.get("reason")}, refused_before=refused,
                       block_exit=done.returncode, block_error=done.stderr.strip()[-200:] if done.returncode else "", serves_after=serves,
                       now=pool.ask("tailscale::egress::status", {"route": "office"}), **story(pool, since))
            assert done.returncode == 0, "The guide's block failed"
            assert refused and not state.get("up"), "The pool served without a signed-in node"
        pool.no_way_past("new-key", since)


def by_hand(machine, pool, first):
    """A line that comes and goes. A person moves the pool to the other office while it runs."""
    lab = machine.lab
    with case("an unsteady line, moved to the other office by hand"):
        since, stop = time.time(), threading.Event()

        def shake():
            while not stop.is_set():
                lab.cut(first.name)
                stop.wait(15)
                lab.cut(first.name, down=False)
                stop.wait(15)

        try:
            online(machine, first)
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                pool.prefer(first.name)
                since = time.time()
                shaking = threading.Thread(target=shake, daemon=True)
                shaking.start()
                with steady(pool, pool.key) as rows:
                    time.sleep(60)
                    answer = pool.ask("tailscale::egress::use", {"route": "office", "exit_node": "office-backup",
                                                                "hold_minutes": 60}, timeout=60)
                    moved = time.time()
                    time.sleep(120)
                before = [row for row in rows if row["at"] < moved]
                after = [row for row in rows if row["at"] > moved]
                good = [row["at"] - moved for row in after if row["answered"]]
                result("by-hand", before={"asked": len(before), "failed": len([r for r in before if not r["answered"]])},
                       after={"asked": len(after), "failed": len([r for r in after if not r["answered"]]),
                              "serves_after": round(good[0], 1) if good else None}, worker_said=answer,
                       left_through=pool.left_through(moved + 30), **story(pool, since))
                assert [row for row in before if not row["answered"]], "The line was never unsteady"
                assert good and good[0] < 40, "Moving by hand did not help"
                assert pool.left_through(moved + 30) == ["198.51.100.20"], "Not the other office"
        finally:
            stop.set()
            time.sleep(16)
            lab.cut(first.name, down=False)
            pool.no_way_past("by-hand", since)


def daemon_said(pool):
    """How often the route's tailscaled gave a connection up: a count and what it left out, never a line."""
    text = run("docker", "exec", pool.engine(), "cat", "/opt/pool/project/data/tailscale-egress/office/tailscaled.log", check=False)
    return {"written": len(re.findall(r"client connection failed: context deadline exceeded", text)),
            "left_out": sum(int(one) for one in re.findall(r"client connection failed: %v\"\) \(([0-9]+) dropped\)", text))}


def connections(machine, pool, first):
    """The worker's own port, with many new connections and while the office is changed. Gateway and proxy take no part."""
    def inside(script, *args):
        return ["docker", "exec", pool.engine(), "python3", "-c", (HERE / script).read_text(), *map(str, args)]

    with case("40 new connections a second for 80 s"), pool.running():
        pool.serving(90, "The pool never served before the test")
        pool.prefer(first.name)
        said, since = daemon_said(pool), time.time()
        done = json.loads(run(*inside("burst.py", 40, 80, 19080, "chatgpt.com", 443, "tls"), timeout=200))
        arrived = len(pool.site.rows("other request arrives", since))
        after = daemon_said(pool)
        result("burst", **done, arrived=arrived, daemon_gave_up={name: after[name] - said[name] for name in said}, **story(pool, since))
        pool.no_way_past("burst", since)
        # The usage readings of the pool itself arrive as well, a few a minute.
        assert 0 <= arrived - done["requests_sent"] <= 60, "Another number of requests arrived than were sent"

    with case("the office is changed while a connection waits"):
        since = time.time()
        try:
            with pool.running():
                pool.serving(90, "The pool never served before the test")
                for number in range(5):
                    online(machine, first)
                    pool.prefer(first.name)
                    machine.lab.cut(first.name)
                    child = subprocess.Popen(inside("pending.py", 19080, "chatgpt.com"), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                    assert child.stdout.readline().strip() == "waiting"
                    # The second connection starts after one second.
                    time.sleep(2)
                    moved = time.time()
                    pool.ask("tailscale::egress::use", {"route": "office", "exit_node": "office-backup", "hold_minutes": 5}, timeout=30)
                    out, error = child.communicate(timeout=30)
                    seen = json.loads(out) if out.strip() else {"failed": error.strip()[-200:]}
                    result("change-while-waiting", number=number, after_the_change=round(seen["ended"] - moved, 2) if seen.get("ended") else None, **seen)
                    machine.lab.cut(first.name, down=False)
                    if seen.get("got") not in ("", "ConnectionResetError") or min((n for at, n in seen["seen"] if at >= seen["after"] - 0.05), default=1) > 0 or seen["after"] > 4.5:
                        failures.append("a waiting connection was not cut at the change of office")
        finally:
            machine.lab.cut(first.name, down=False)
            pool.no_way_past("change-while-waiting", since)


class StillRunning(Exception):
    """Leaves a running pool to be stopped the ordinary way."""


def retire(pool):
    """Clean a blocked host the way the guide's section 12 asks a person to."""
    import first_start
    if not first_start.CONTROL.is_file():
        return
    record = json.loads(first_start.CONTROL.read_bytes())
    if record["state"] != "stopped":
        first_start.retire(record["project"])
        first_start.acknowledge(pool.release)


def real_parts(machine, pool):
    """The archive exactly as Appendix A made it: unchanged worker, real 1Password worker."""
    release = machine.unpack(machine.owner / "release.tar.gz", "unpacked-real")
    image = json.loads((release / "release.json").read_bytes())["images"]["engine"]
    engine = machine.work / "real-engine"
    env = {**os.environ, "ENGINE": str(engine), "INPUTS": str(machine.work / "real-inputs"),
           "KEYS": str(machine.work / "real-keys"), "RELEASE": str(release)}
    subprocess.run(["bash", "-euo", "pipefail", "-c", (HERE / "sections/keys.sh").read_text()], check=True, env=env,
                   capture_output=True)
    shutil.copyfile(HERE / "sections/tailscale.yaml", engine / "tailscale.yaml")

    def setup(bootstrap, joined):
        (engine / "bootstrap").write_text(bootstrap + "\n")
        script = (HERE / "sections/vault-setup.sh").read_text()
        if joined:
            # The same container with the office route's file and the state of a node that has joined.
            script = script.replace('source=$SETUP/tailscale.yaml', 'source=$ENGINE/tailscale.yaml')
            script = script.replace('--tmpfs "/opt/pool/project/data:$SCRATCH"',
                                    '--mount "type=bind,source=$ENGINE/data,target=/opt/pool/project/data"')
        subprocess.run(["bash", "-euo", "pipefail", "-c", script], check=True, env=env, cwd=release, capture_output=True)

    def ask(function, data=None, telemetry=False):
        named = ["--env", "III_TELEMETRY_ENABLED=true"] if telemetry else []
        try:
            done = subprocess.run(["docker", "exec", *named, "pool-vault-setup", "iii", "--no-update-check", "call", function,
                                   "--json", json.dumps(data or {}), "--engine", "ws://127.0.0.1:39869",
                                   "--no-follow"], capture_output=True, text=True, timeout=90)
        except subprocess.TimeoutExpired:
            return {"failed": "no answer in 90 seconds"}
        return json.loads(done.stdout) if done.returncode == 0 else {"failed": done.stderr.strip()[-200:]}

    def clear():
        run("docker", "rm", "--force", "pool-vault-setup", check=False)

    # Well formed and made up. Its sign-in address is 1Password's own name, which leads nowhere here.
    token = "ops_" + base64.urlsafe_b64encode(json.dumps({
        "signInAddress": "my.1password.com", "userAuth": {"method": "SRPg-4096", "alg": "PBES2g-HS256",
                                                          "iterations": 650000, "salt": "bWFkZS11cC1zYWx0LTE"},
        "email": "lab@example.com", "srpX": "ab" * 32,
        "muk": {"alg": "A256GCM", "ext": True, "k": "bWFkZS11cC1tYWRlLXVwLW1hZGUtdXAtbWFkZS11cDE",
                "key_ops": ["encrypt", "decrypt"], "kty": "oct", "kid": "mp"},
        "secretKey": "A3-LABLAB-LABLAB-LABLA-LABLA-LABLA-LABLA", "throttleSecret": {"seed": "ab" * 32, "uuid": "ABCDEFGHIJKLMNOPQRSTUVWXYZ"},
        "deviceUuid": "abcdefghijklmnopqrstuvwxyz"}, separators=(",", ":")).encode()).decode().rstrip("=")
    silent = ("DOCKER-USER", "-d", NOWHERE, "-j", "DROP")
    for name, bootstrap, reason in (("a token that is no token", "not-a-token", "auth_failed"),
                                    ("1Password refuses the connection", token, "unreachable"),
                                    ("a firewall swallows the connection", token, "unreachable")):
        with case("real 1Password worker: " + name):
            try:
                if name.startswith("a firewall"):
                    run("iptables", "-I", *silent)
                setup(bootstrap, joined=False)
                start, mark = time.time(), pool.names()
                answer = until(lambda: (lambda a: a if "reason" in a else None)(ask("onepassword::status")), 180,
                               "The real 1Password worker never answered", every=2)
                wrote = ask("secrets::set", {"name": "pool.claude-a", "value": "empty", "consumers": ["pools"]})
                trip = ask("onepassword::round-trip")
                # The image turns telemetry off, and then iii gives itself another name than the worker expects.
                named = ask("onepassword::round-trip", telemetry=True)
                stock = {"as the image has it": ask("onepassword::items"),
                         "telemetry on for the call": ask("onepassword::items", telemetry=True)}
                with (machine.lab.work / "dns.log").open("rb") as log:
                    log.seek(mark)
                    tried = sorted(set(re.findall(rb"query\[\w+\] (\S*1password\S*) ", log.read())))
                again = ask("onepassword::status", {"fresh": True})
                result("onepassword", state=name, answered_after=round(time.time() - start), status=answer, fresh=again,
                       store=wrote, round_trip=trip, round_trip_named=named, inventory=stock, looked_up=tried)
                assert answer["reachable"] is False and answer["reason"] == reason, "Another reason than expected"
                assert trip.get("code") == "CALLER_REFUSED" and named.get("step") not in (None, "caller")
                codes = [(answer.get("error") or {}).get("code") for answer in stock.values()]
                assert codes[0] == "CALLER_REFUSED" and codes[1] not in (None, "CALLER_REFUSED"), "The inventory's caller"
            finally:
                run("iptables", "-D", *silent, check=False)
                clear()

    with case("the unchanged worker with a joined node stays closed"):
        try:
            shutil.rmtree(engine / "data")
            shutil.copytree(pool.host / "engine/data", engine / "data")
            for path in (engine / "data", *(engine / "data").rglob("*")):
                os.chown(path, 10001, 10001, follow_symlinks=False)
            since = time.time()
            setup(token, joined=True)
            row = json.loads(run("docker", "inspect", "pool-vault-setup"))[0]
            recorder = Recorder(machine.lab, "docker0", row["NetworkSettings"]["Networks"]["bridge"]["IPAddress"])
            answer = until(lambda: (lambda a: a if (a.get("exit_node") or {}).get("in_use") else None)(
                ask("tailscale::egress::status", {"route": "office"})), 180, "The node never used an exit", every=2)
            time.sleep(45)
            answer = ask("tailscale::egress::status", {"route": "office"})
            tried = subprocess.run(["docker", "exec", "pool-vault-setup", "python3", "-c", SOCKS], capture_output=True,
                                   text=True, timeout=30)
            refused = [one for one in pool.site.rows(since=since) if one["what"].startswith("address")]
            result("unchanged-worker", image=image.split("@")[1], status=answer, through_its_port=tried.stdout.strip(),
                   address_page_saw=sorted({one["what"] + " from " + one["from"] for one in refused}),
                   sent=json.loads(recorder.summary()))
            assert not answer["up"] and "opened" not in tried.stdout and not recorder.past_the_exits(since)
        finally:
            clear()


# A plain SOCKS request for a provider through the worker's own port, from inside the engine's container.
SOCKS = """
import socket
s = socket.create_connection(("127.0.0.1", 19080), 30)
try:
    s.sendall(bytes([5, 1, 0])); assert s.recv(2) == bytes([5, 0])
    s.sendall(bytes([5, 1, 0, 3, 11]) + b"chatgpt.com" + bytes([1, 187]))
    print("opened" if s.recv(2)[1:] == bytes([0]) else "refused")
except (OSError, AssertionError) as error:
    print("refused", type(error).__name__)
"""


def main():
    if not (sys.platform == "linux" and platform.machine() == "aarch64" and os.geteuid() == 0
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"):
        sys.exit("Requires root on a disposable GitHub-hosted Linux ARM64 machine")
    os.umask(0o022)
    work = Path("/srv/lab")
    work.mkdir(mode=0o755)
    machine = Machine(work, sys.argv[1])
    try:
        machine.prepare()
        if PART == "upgrade":
            with case("the installed release's archive"):
                machine.older()
            if failures:
                return
        with case("Appendix A as printed"):
            machine.appendix()
        if failures:
            return
        tests = machine.source / "examples/pool-runtime/managed/tests/release_linux"
        sys.path.insert(0, str(tests))
        sys.path.insert(0, str(tests.parents[2]))
        os.umask(0o077)
        with case("the lab archive"):
            machine.second_archive()
        with case("the made-up network"):
            machine.open_network()
        if failures:
            return
        pool = Pool(machine)
        pool.kit["check"].node_trust(pool.host, machine.ca)
        with captures.counted(pool.kit["database"].provision)(pool.host, pool.release, machine.ca) as (dsn, cluster), \
                pool.kit["routes"].issuer(pool.host, machine.ca, dsn) as directory:
            pool.directory, pool.cluster = directory, cluster
            pool.configure()
            pool.switch = pool.site.switch
            exits(machine, pool)
            if "all but the route's proof" not in SKIP and PART not in ("outages", "connections", "office-lock", "upgrade"):
                with case("the archive with both real workers"):
                    real_parts(machine, pool)
            pool.no_way_past("whole-run")
            result("d281-count", failed_requests=len(pool.d281), worker_asks_twice=REPAIRED)
            with case("how often a request hung"):
                often(len(pool.d281), REPAIRED)
            blocked = machine.lab.blocked()
            result("blocked", senders=blocked, logged=sum(blocked.values()), counted=machine.lab.escapes())
            elsewhere = {number: found for number, one in enumerate(pool.recorders) if one.locked and (found := one.tcp_elsewhere())}
            result("tcp-elsewhere", locked_engines=sum(one.locked for one in pool.recorders), found=elsewhere)
            # The builder of the images still has a connection open when the way out closes. It is no part of a pool.
            strangers = [key for key in blocked if " tcp/" in key and not key.startswith(("lab-", "docker0 buildx_buildkit_", "docker0 lab-log-control"))]
            if elsewhere or (PART == "office-lock" and strangers):
                failures.append("a container tried to connect past the offices")
            found = machine.log.found()
            result("log-service", during="the whole run", **found)
            if found["host"] or found["pools"]:
                failures.append("something asked for the log service")
            result("exits-said", **machine.lab.exits_said())
            machine.lab.kept_to_itself()
            for number, one in enumerate(pool.recorders):
                result(f"sent-by-engine-{number}", sent=json.loads(one.summary()))
    finally:
        machine.lab.close()
        run("docker", "rm", "--force", "lab-registry", check=False)
        if (machine.owner / "base.json").exists():
            machine.as_user("docker", "buildx", "rm", "pool-release", capture_output=True)
        result("left-behind", containers=run("docker", "ps", "-aq").split(), nowhere=NOWHERE, provider=PROVIDER)
        print("Failed cases:", ", ".join(failures) or "none", flush=True)
        if failures:
            sys.exit(1)


if __name__ == "__main__":
    main()
