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
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from lab import DNS, HOST, NOWHERE, PROVIDER, PROVIDERS, Lab, Recorder, run  # noqa: E402
from services import Control, Exit, Site  # noqa: E402

VAULT = "lab-vault"
HEADSCALE = ("https://github.com/juanfont/headscale/releases/download/v0.29.9/headscale_0.29.9_linux_arm64",
             "06a6bd3a64847786bac16c1ee27a9fbd77e9bdeae2341c53b076e32acf30cea9")
REGISTRY = "registry@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a"
failures = []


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
        self.lab.names()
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

    def appendix(self):
        self.as_user("bash", HERE / "appendix.sh", env={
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
        self.as_user(sys.executable, "-IBS", HERE / "swap_root.py", self.owner / "downloads/tailscale-worker", swapped,
                     self.owner / "address-authority")
        self.authority = self.owner / "address-authority"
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
        run("curl", "-fsSL", "--proto", "=https", "-o", binary, HEADSCALE[0])
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == HEADSCALE[1]
        binary.chmod(0o755)
        self.uplink = json.loads(run("ip", "-j", "route", "show", "default"))[0]["dev"]
        self.lab.seal(self.uplink)
        self.control = Control(self.lab, binary, self.ca)
        self.exits = [Exit(self.lab, name, self.owner / "base", self.ca) for name in ("office-primary", "office-backup")]
        for one in self.exits:
            one.join(self.control)
        result("made-up-network", nodes=[node.get("given_name") for node in self.control.nodes()],
               routes=self.control.call("nodes", "list-routes"))


class Pool:
    """The lab archive's pool: the real worker, real tailscaled, real pool, made-up vault and provider."""

    def __init__(self, machine):
        import check, database, fixtures, inside, inside_calls, observe, routes, sampling  # noqa: E401
        self.kit = {name: value for name, value in locals().items() if name not in ("self", "machine")}
        self.machine = machine
        self.host = machine.work / "host"
        self.host.mkdir(mode=0o700)
        self.tasks = Path("/dev/shm/lab-tasks")
        self.tasks.mkdir(mode=0o700)
        self.release = machine.unpack(machine.owner / "release-lab.tar.gz", "unpacked-lab")
        self.images = json.loads((self.release / "release.json").read_bytes())["images"]
        (self.host / "limits.json").write_text(json.dumps(
            {name: {"cpus": 2, "memoryMiB": 2048} for name in self.images}))
        self.number, self.recorders = 0, []

    def configure(self):
        """The rehearsal's made-up inputs, with the guide's own office route in place of its stand-in."""
        self.kit["fixtures"].prepare(self.host, self.machine.ca)
        engine, inputs = self.host / "engine", self.host / "inputs"
        shutil.copyfile(HERE / "sections/tailscale.yaml", engine / "tailscale.yaml")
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
                         self.machine.authority)

    @contextmanager
    def running(self, mode="--sampling-inputs", front=True, expected=0):
        check = self.kit["check"]
        self.number += 1
        task = self.tasks / f"run-{self.number}"
        start = time.time()
        try:
            with check.supervise(self.host, self.release, task, mode, supervised_front=front,
                                 expected_result=expected, diagnose=expected == 0) as (child, log):
                self.child, self.log = child, log
                threading.Thread(target=self.watch, args=(child,), daemon=True).start()
                self.project, self.token = check.wait_ready(child, task, log, supervised_front=front)
                result("start", run=self.number, seconds=round(time.time() - start), generation=self.token)
                yield task
        finally:
            retire(self)

    def watch(self, child):
        """Record each engine's network from its first moment, replacements included."""
        known = set()
        while child.poll() is None:
            ids = run("docker", "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.service=engine",
                      check=False).split()
            for ident in set(ids) - known:
                row = json.loads(run("docker", "inspect", ident, check=False) or "[]")
                networks = [net for net in row[0]["NetworkSettings"]["Networks"].values() if net["IPAddress"]] if row else []
                if networks:
                    known.add(ident)
                    self.recorders.append(Recorder(self.machine.lab, "br-" + networks[0]["NetworkID"][:12],
                                                   networks[0]["IPAddress"]))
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

    def turn(self, key, timeout=20):
        import http.client
        calls, start = self.kit["inside_calls"], time.time()
        headers = {"Content-Type": "application/json", "Authorization": "Bearer " + key}
        try:
            status, _, body = calls.request(calls.MODEL, calls.TURN, headers, timeout=timeout)
            answered = status == 200 and json.loads(body).get("status") == "completed"
        except (OSError, http.client.HTTPException, ValueError) as error:
            status, answered = type(error).__name__, False
        return {"at": start, "seconds": round(time.time() - start, 1), "status": status, "answered": answered}

    def left_through(self, since):
        return sorted({row["from"] for row in self.site.rows("provider", since)})

    def no_way_past(self, name, since=0.0):
        """No packet and no name lookup for a provider left the engine's network by itself."""
        found = [row for one in self.recorders for row in one.past_the_exits(since)]
        direct = [row for row in self.site.rows("provider", since) if row["from"] not in ("203.0.113.10", "198.51.100.20")]
        asked = []
        for line in (self.machine.lab.work / "dns.log").read_text(errors="replace").splitlines():
            query = re.search(r"([0-9.]+)/[0-9]+ query\[\w+\] (\S+) from", line)
            if query and any(query[2] == host or query[2].endswith("." + host) for host in PROVIDERS):
                asked.append({"name": query[2], "from": query[1]})
        outside = [row for row in asked if row["from"] not in ("203.0.113.10", "198.51.100.20")]
        result(name + "-past-the-exits", packets=found[:10], packet_count=len(found), direct=direct[:10],
               lookups_outside_an_exit=outside[:10], lookups=len(asked), blocked_uplink_packets=self.machine.lab.escapes())
        assert not found and not direct and not outside, "Something went past the exits"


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


def seen(rows, since):
    """What a member saw after a moment: how long nothing worked, and which answers they got instead."""
    later = [row for row in rows if row["at"] >= since]
    bad = [row for row in later if not row["answered"]]
    back = next((row for row in later if bad and row["at"] > bad[-1]["at"] and row["answered"]), None)
    kinds = {}
    for row in bad:
        kinds[str(row["status"])] = kinds.get(str(row["status"]), 0) + 1
    return {"asked": len(later), "failed": len(bad), "answers_instead": kinds,
            "first_failure_after": round(bad[0]["at"] - since, 1) if bad else None,
            "working_again_after": round(back["at"] - since, 1) if back else None}


def story(pool, since):
    control = json.loads(Path("/var/lib/managed-pool/control.json").read_bytes())
    lines = [line for line in pool.log.read_text().splitlines() if "project" not in line]
    return {"supervisor_running": pool.child.poll() is None, "state": control["state"],
            "replacements": control.get("launchOrdinal"), "supervisor_said": lines[-8:]}


def key_for(pool):
    return pool.kit["inside_calls"].signed_in_key(pool.host)


def exits(machine, pool):
    """The whole route on the lab archive."""
    lab, (first, second) = machine.lab, machine.exits
    with case("first start with the real worker"), pool.running("--snapshot-only", front=False) as task:
        verify = pool.ask("tailscale::egress::verify", {"route": "office"})
        result("verify", **verify)
        assert verify["ok"] and verify["address_seen"] == "203.0.113.10" and verify["direct_address"] == HOST
        pool.rights()
        container = pool.kit["observe"].processes(pool.project)["pools"]["Id"]
        pool.kit["sampling"].bootstrap(pool.host, pool.release, pool.project, task, container)
        pool.directory(pool.project, pool.images, directory_only=True)
        pool.no_way_past("first-start")

    with case("traffic leaves through the first exit"), pool.running():
        pool.kit["inside"].private_only(pool.project, pool.child, pool.token)
        pool.switch("serve-turns", True)
        pool.key, since = key_for(pool), time.time()
        turn = pool.turn(pool.key)
        result("first-exit", turn=turn, left_through=pool.left_through(since))
        assert turn["answered"] and pool.left_through(since) == ["203.0.113.10"]
        pool.no_way_past("first-exit", since)

        with case("the address page fails for 10 seconds"), steady(pool, pool.key) as rows:
            time.sleep(5)
            since = time.time()
            pool.switch("address-page-down", True)
            time.sleep(10)
            pool.switch("address-page-down", False)
            time.sleep(60)
            result("address-page-10s", **seen(rows, since), **story(pool, since))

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
            result("exit-change", running_answer=running, **seen(rows, since), **story(pool, since),
                   left_through=pool.left_through(since))
            assert set(pool.left_through(since)) <= {"203.0.113.10", "198.51.100.20"}
            pool.no_way_past("exit-change", since)

    with case("both exits die"):
        since = time.time()
        if first.name not in lab.children:
            first.up()
            time.sleep(10)
        # The pool may end here by design, so its exit code is part of the finding.
        try:
            with pool.running(expected=1):
                until(lambda: pool.turn(pool.key)["answered"], 90, "The pool never served before the test")
                since = time.time()
                lab.cut(first.name)
                second.die()
                with steady(pool, pool.key) as rows:
                    time.sleep(150)
                answered = [row for row in rows if row["at"] > since + 20 and row["answered"]]
                result("both-exits-gone", **seen(rows, since), **story(pool, since),
                       left_through=pool.left_through(since + 20))
                lab.cut(first.name, down=False)
                second.up()
                back = [pool.turn(pool.key) for _ in range(60) if not time.sleep(2)]
                result("both-exits-back", **seen(back, 0), **story(pool, since))
                assert not answered, "A request was answered with both exits gone"
                if pool.child.poll() is None:
                    raise StillRunning
        except StillRunning:
            print("The pool outlived both exits", flush=True)
        except AssertionError as error:
            # Without a text it is the rehearsal's own check of the exit code: the pool was stopped, not ended.
            if str(error) or pool.child.returncode != 0:
                raise
        finally:
            pool.no_way_past("both-exits-gone", since)

    with case("the address page fails for good"):
        try:
            with pool.running(expected=1):
                until(lambda: pool.turn(pool.key)["answered"], 90, "The pool never served before the test")
                since = time.time()
                pool.switch("address-page-down", True)
                with steady(pool, pool.key) as rows:
                    time.sleep(240)
                result("address-page-gone", **seen(rows, since), **story(pool, since))
                pool.switch("address-page-down", False)
                back = [pool.turn(pool.key) for _ in range(60) if not time.sleep(2)]
                result("address-page-back", **seen(back, 0), **story(pool, since))
                if pool.child.poll() is None:
                    raise StillRunning
        except StillRunning:
            print("The pool outlived the address page", flush=True)
        except AssertionError as error:
            # Without a text it is the rehearsal's own check of the exit code: the pool was stopped, not ended.
            if str(error) or pool.child.returncode != 0:
                raise
        finally:
            pool.switch("address-page-down", False)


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

    def ask(function, data=None):
        try:
            done = subprocess.run(["docker", "exec", "pool-vault-setup", "iii", "--no-update-check", "call", function,
                                   "--json", json.dumps(data or {}), "--engine", "ws://127.0.0.1:39869",
                                   "--no-follow"], capture_output=True, text=True, timeout=90)
        except subprocess.TimeoutExpired:
            return {"failed": "no answer in 90 seconds"}
        return json.loads(done.stdout) if done.returncode == 0 else {"failed": done.stderr.strip()[-200:]}

    def clear():
        run("docker", "rm", "--force", "pool-vault-setup", check=False)

    # Well formed and made up. Its sign-in address is 1Password's own name, which leads nowhere here.
    token = "ops_" + base64.b64encode(json.dumps({
        "signInAddress": "my.1password.com", "userAuth": {"method": "SRPg-4096", "alg": "PBES2g-HS256",
                                                          "iterations": 650000, "salt": "bWFkZS11cC1zYWx0LTE"},
        "email": "lab@example.com", "srpX": "ab" * 32,
        "muk": {"alg": "A256GCM", "ext": True, "k": "bWFkZS11cC1tYWRlLXVwLW1hZGUtdXAtbWFkZS11cDE",
                "key_ops": ["encrypt", "decrypt"], "kty": "oct", "kid": "mp"},
        "secretKey": "A3-LABLAB-LABLAB-LABLA-LABLA-LABLA-LABLA", "throttleSecret": {"seed": "ab" * 32, "uuid": "LAB"},
        "deviceUuid": "labmadeupdeviceuuidlabmade"}).encode()).decode()
    for name, bootstrap in (("a token that is no token", "not-a-token"), ("1Password cannot be reached", token)):
        with case("real 1Password worker: " + name):
            try:
                setup(bootstrap, joined=False)
                start = time.time()
                answer = until(lambda: (lambda a: a if "reason" in a else None)(ask("onepassword::status")), 180,
                               "The real 1Password worker never answered", every=2)
                wrote = ask("secrets::set", {"name": "pool.claude-a", "value": "empty", "consumers": ["pools"]})
                trip = ask("onepassword::round-trip")
                again = ask("onepassword::status", {"fresh": True})
                result("onepassword", state=name, answered_after=round(time.time() - start), status=answer, fresh=again,
                       store=wrote, round_trip=trip)
                assert answer["reachable"] is False and answer["reason"] not in ("ok", "")
            finally:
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
s = socket.create_connection(("127.0.0.1", 19080), 5)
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
        with pool.kit["database"].provision(pool.host, pool.release, machine.ca) as (dsn, _), \
                pool.kit["routes"].issuer(pool.host, machine.ca, dsn) as directory:
            pool.directory = directory
            pool.configure()
            pool.switch = pool.site.switch
            exits(machine, pool)
            with case("the archive with both real workers"):
                real_parts(machine, pool)
            pool.no_way_past("whole-run")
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
