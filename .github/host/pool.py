"""Run the pool the way a person on the host does: the printed blocks, one terminal that holds it, one beside it."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import time

import cases
import first_start
import host_observer
import judge
import guide
import lab
import outside
from managed import reader_rules

# The guide keeps its files in the home of root, who runs all of this.
HOME = Path.home()
ENV, IDS = HOME / "pool.env", HOME / "pool-ids"
TASKS = Path("/run/managed-tasks")
CONTROL = first_start.CONTROL
# The launcher speaks in fixed sentences. Anything else stays out of a public log.
SAID = re.compile(r"(Managed |Waiting for something outside|New engine|Private inputs|Sampling |Preflight |Cannot connect|The database host|Docker cannot|"
                  r"Admission is closed|A serving check|Not registered|Every serving|Readiness grace|Slack has|Task cleanup|Gateway front|Front history|Unexpected socket|Socket volume|Port [0-9]|Check the release|Engine trace|Pools watchdog|Supply |The console|Error response)")


def shell(text, *, name="block", timeout=60, stdin=None, folder=None):
    """One block in Bash, as root, from a file, so that no process list shows the block's own words."""
    path = HOME / f"{name}.sh"
    path.write_text(text)
    return subprocess.run(["bash", path], capture_output=True, text=True, timeout=timeout, input=stdin, cwd=folder, check=False)


def spoken(text):
    lines = text.splitlines()
    known = [line for line in lines if SAID.match(line)]
    return known + ([f"({len(lines) - len(known)} other lines)"] if len(known) < len(lines) else [])


class Pool:
    def __init__(self, host, release):
        self.host, self.release, self.number = host, release, 0
        self.child = self.log = self.task = self.project = self.token = None
        self.options = guide.OPTIONS
        self.told = 0

    def environment(self):
        values = {"RELEASE": self.release, "INPUTS": self.host / "inputs", "ENGINE": self.host / "engine",
                  "LIMITS": self.host / "limits.json", "TASK": self.task, "KEYS": HOME / "pool-keys", "POOL_NAME": "proof",
                  "ORIGIN": "https://console.example.com", "OPTIONS": f'"{self.options}"'}
        assert tuple(values) == guide.ENV_NAMES
        ENV.write_text("".join(f"{name}={value}\n" for name, value in values.items()))
        IDS.write_text(guide.IDS)

    def begin(self, mode):
        """Terminal A."""
        self.number += 1
        self.task = TASKS / str(self.number)
        self.environment()
        assert "--snapshot-only" in guide.START
        script, self.log = HOME / "start.sh", HOME / f"start-{self.number}.log"
        script.write_text(guide.START.replace("--snapshot-only", mode))
        self.told = 0
        with self.log.open("xb") as output:
            self.child = subprocess.Popen(["bash", script], stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                                          start_new_session=True)
        self.begun = time.monotonic()

    def start(self, mode="--sampling-inputs", *, front=True, **ports):
        self.begin(mode)
        before = self.token or 0
        self.project, self.token = cases.wait_ready(self.child, self.task, self.log)
        assert self.token > before, "The generation did not rise"
        if front:
            self.open()
        print("Start", self.number, "ready after seconds", round(time.monotonic() - self.begun))
        return self.project, self.token

    def open(self):
        try:
            cases.open_front(self.project, self.child, self.token, console=True, provisioning=True)
        except Exception:
            # Fixed words of the supervisor's own record: why Gateway closed.
            path = host_observer.OPERATOR / "front.json"
            history = json.loads(path.read_bytes())["history"][-8:] if path.is_file() else []
            print("Gateway's last phases and reasons", [(row["phase"], row.get("reason")) for row in history])
            raise

    def news(self):
        """What the launcher said since the last look."""
        lines = self.log.read_text().splitlines()
        fresh, self.told = lines[self.told:], len(lines)
        return spoken("\n".join(fresh))

    def ids(self):
        """Terminal B. Every line has exactly one value."""
        result = shell(f". {IDS}\n", name="ids")
        rows = dict(line.split(maxsplit=1) for line in result.stdout.splitlines() if len(line.split()) == 2)
        assert result.returncode == 0 and set(rows) == {"project", "task", "engine", "supervisor"}, "The helper did not show four values"
        return rows

    def live(self):
        """The directory in use now, also after a replacement."""
        ordinal = json.loads(CONTROL.read_bytes())["launchOrdinal"]
        return self.task.with_name(f"{self.task.name}.restart-{ordinal}") if ordinal else self.task

    def stop(self):
        ids = self.ids()
        assert shell(f'. {IDS}\nkill -TERM "$SUPERVISOR_PID"\n', name="stop").returncode == 0
        assert self.child.wait(timeout=300) == 0, "The planned stop did not end with 0"
        assert self.state() == "stopped" and ids["project"]
        self.forget()
        print("Planned stop ended with 0 and the record says stopped")

    def forget(self):
        for path in (self.task, *TASKS.glob(f"{self.number}.restart-*")):
            if path.exists():
                lab.run("rm", "-r", path)

    def state(self):
        return json.loads(CONTROL.read_bytes())["state"]

    @staticmethod
    def parts_in_order():
        """The guide's block stops the parts in the order of the release it belongs to. From #1761 on Gateway comes after Pools."""
        order = re.search(r"for SERVICE in [a-z ]+", (Path(__file__).resolve().parents[2] / "supervisor.md").read_text())[0]
        block, found = re.subn(r"for SERVICE in [a-z ]+", order, guide.CRASH_2)
        assert found == 1 and sorted(order.split()) == sorted(re.search(r"for SERVICE in [a-z ]+", guide.CRASH_2)[0].split())
        print("The parts are stopped in the order", order.removeprefix("for SERVICE in "))
        return block

    def by_hand(self):
        """The guide's steps after a crash, in one session, stopping at the first error."""
        if self.child.poll() is None:
            self.child.wait(timeout=10)
        # The first step only looks. Its last line may report an alarm, which is the point of it.
        block = (guide.CRASH_1 + 'echo "report exit $?"\nset -eo pipefail\n' + self.parts_in_order() + guide.CRASH_3)
        result = shell(block, name="crash", timeout=560)
        report = re.search(r"report exit ([0-9]+)", result.stdout)
        print("The host's report before the clean-up ended with", report and report[1])
        said = [line for line in ("no supervisor", "no docker command", "Manual reconciliation acknowledged. No task was started.")
                if line in result.stdout]
        print("After a crash, by hand: exit", result.returncode, "said", said)
        assert result.returncode == 0 and len(said) == 3
        self.forget()

    def end(self):
        """Without the helper: it needs a running engine."""
        shell("pkill -TERM -f 'managed/installed.py (start|upgrade)'\n", name="end")
        self.child.wait(timeout=300)

    def settle(self):
        """Nothing of a pool is left, and the host's record allows an ordinary start."""
        if self.child is not None and self.child.poll() is None:
            self.end()
        if CONTROL.is_file() and self.state() != "stopped":
            cases.clean(self.release)

    @contextmanager
    def step(self, failures, name):
        """A check that stands alone. After a failure its pool goes, so the next check starts from nothing."""
        with cases.case(failures, name):
            yield
        if name in failures:
            self.ended()
            with cases.case(failures, "clean-up after: " + name):
                lab.Firewall.reset()
                self.settle()

    def ended(self):
        """If the pool ended, what it said last and what the host's record names. All of it fixed words."""
        if self.child is None or self.child.poll() is None:
            return
        lines = self.log.read_text().splitlines()
        print("THE POOL ENDED with", self.child.returncode, "seconds after its start", round(time.monotonic() - self.begun))
        print("  terminal A, the last lines it may show", spoken("\n".join(lines[-12:])))
        print("  control.json", self.state())
        path = host_observer.OPERATOR / "host.json"
        if path.is_file():
            for row in json.loads(path.read_bytes())["history"][-10:]:
                print("  host record", *(f"{key}={row.get(key)}" for key in ("at", "state", "cause", "stage", "service", "exitCode")))

    def recover(self):
        """Whatever state a check left behind, the next one gets an ordinary pool that serves."""
        if self.child is not None and self.child.poll() is None and (self.live() / "ready").exists():
            return
        self.settle()
        self.start()


class Mail(outside.Messages):
    """What arrived at the webhook and at the heartbeat address on the other machine."""

    def __init__(self, marker):
        self.marker, self.checked = marker, 0

    def rows(self, entry):
        return [row for line in lab.lines(lab.LAB / "services.log") if (row := json.loads(line))["entry"] == entry]

    def texts(self):
        return [row["text"] for row in self.rows("webhook") if "text" in row]

    def beats(self):
        return sum("handshake" not in row for row in self.rows("heartbeat"))

    def kinds(self):
        """Every message as the name of its sentence, never its words."""
        found = []
        for text in self.texts():
            found.append(next((name for name, sentence in reader_rules.SENTENCES.items() if sentence in text), "test or unknown"))
        return found


def test_message(mail, when):
    """The guide's setup once more, with the same two addresses: one message and one heartbeat, the way the alarms go."""
    texts, beats, began = len(mail.texts()), mail.beats(), time.monotonic()
    answers = f"https://{lab.ENTRIES['webhook'][0]}/{mail.marker}\nhttps://{lab.ENTRIES['heartbeat'][0]}/{mail.marker}\n"
    result = shell(guide.READER_SETUP, name="reader-setup", stdin=answers)
    print("The guide's test message", when, "exit", result.returncode, "seconds", round(time.monotonic() - began, 1),
          "messages", len(mail.texts()) - texts, "heartbeats", mail.beats() - beats)
    judge.message_arrived(result.returncode, len(mail.texts()) - texts, mail.beats() - beats)
    return True


def reader(pool, marker):
    """The outside reader, set up and installed with the printed blocks."""
    pool.task = TASKS / "0"
    pool.environment()
    mail = Mail(marker)
    answers = f"https://{lab.ENTRIES['webhook'][0]}/{marker}\nhttps://{lab.ENTRIES['heartbeat'][0]}/{marker}\n"
    result = shell(guide.READER_SETUP, name="reader-setup", stdin=answers)
    assert result.returncode == 0 and "Test message accepted." in result.stdout and len(mail.texts()) == 1
    lab.drop_in("managed-pool-reader")
    result = shell(f". {ENV}\n" + guide.READER_SERVICE, name="reader-service")
    assert result.returncode == 0 and result.stdout.strip() == "active"
    mail.checked = 1
    print("The outside reader reached both addresses and runs as a service")
    return mail
