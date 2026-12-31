"""What containers print, kept by the test itself, from the first byte to the last.

The pool's containers keep no log (`"logging": {"driver": "none"}`), so `docker logs` answers with one line of its own and nobody can
read anything later. Docker lets a program attach to a container that is created and not started yet, as `docker run` does. Only the
command `docker attach` refuses that, so this speaks to Docker's socket. The same file in every driver that needs it."""
from http.client import HTTPConnection
import calendar
import json
import os
from pathlib import Path
import re
import socket
import struct
import tempfile
import threading
import time
from urllib.parse import quote

SOCKET = "/var/run/docker.sock"
SERVICE = "com.docker.compose.service"


class Docker(HTTPConnection):
    def __init__(self, timeout=None):
        super().__init__("localhost", timeout=timeout)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(SOCKET)


def ask(path):
    link = Docker(20)
    try:
        link.request("GET", path)
        reply = link.getresponse()
        return json.loads(reply.read()) if reply.status == 200 else None
    finally:
        link.close()


def own_lines(text):
    """The lines a container printed. Pure, so it can be tried."""
    return [line for line in text.splitlines() if line.strip()]


def called(labels, name):
    """The service, or for a container without one the words of its name, never its numbers: those say which pool it was. Pure."""
    return labels.get(SERVICE) or "-".join(re.findall(r"[a-z]{3,}", re.sub(r"[0-9a-z]*[0-9][0-9a-z]*", "", name))) or "another"


def helper(seen):
    """What a container without a service is: its image's own name and the script it runs, nothing else of its arguments. Pure."""
    config = seen.get("Config") or {}
    image = re.split(r"[@:]", (config.get("Image") or "").rsplit("/", 1)[-1])[0]
    words = [*(config.get("Entrypoint") or []), *(config.get("Cmd") or [])]
    script = next((word.rsplit("/", 1)[-1] for word in words if re.fullmatch(r"[\w./-]+\.(?:mjs|js|py|sh)", word)), "")
    own = [word for word in (image, script) if re.fullmatch(r"[a-z][\w.-]{2,30}", word)]
    return "helper of the test: " + (" ".join(own) or "unknown")


# Two times nearer than this can't be told apart, and then it counts as too late. Docker and the test read the same clock.
CLOSE = .02


def before_start(seen, attached):
    """Whether somebody who was attached at that time (seconds since the epoch) hears a container from its first byte: it still waits for
    its start, or was clearly started after that. Pure."""
    state = seen.get("State") or {}
    if state.get("Status") == "created":
        return True
    said = re.fullmatch(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?Z", state.get("StartedAt") or "")
    return bool(said) and calendar.timegm(time.strptime(said[1], "%Y-%m-%dT%H:%M:%S")) + float(said[2] or 0) - attached > CLOSE


def lead(seen, attached):
    """Seconds from the attaching to the container's start. Below zero: it had started before. None: nobody can say. Pure."""
    said = re.fullmatch(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?Z", (seen.get("State") or {}).get("StartedAt") or "")
    return round(calendar.timegm(time.strptime(said[1], "%Y-%m-%dT%H:%M:%S")) + float(said[2] or 0) - attached, 3) if said and not said[1].startswith("0001") else None


def first():
    """A busy machine can let a reader wait longer than a container needs to start. This thread goes before ordinary ones."""
    try:
        os.sched_setscheduler(0, os.SCHED_RR, os.sched_param(1))
    except (OSError, AttributeError):
        pass


class One(threading.Thread):
    """One container. `whole`: attached before it was started, so nothing it printed is missing."""

    def __init__(self, ident, name, path, named):
        super().__init__(daemon=True)
        self.named = named
        self.container, self.service, self.path, self.whole, self.link = ident, name, path, False, None
        self.told = time.time()
        path.touch()

    def run(self):
        first()
        try:
            self.link = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.link.connect(SOCKET)
            self.link.sendall((f"POST /containers/{self.container}/attach?stream=1&stdout=1&stderr=1 HTTP/1.1\r\nHost: localhost\r\n"
                               "Connection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n").encode())
            stream = self.link.makefile("rb")
            status = int(stream.readline().split()[1])
            while stream.readline().strip():
                pass
            # From here on nothing is missed. What is asked now can be answered after the start, so the times decide.
            attached = time.time()
            if status not in (101, 200):
                return
            seen = ask(f"/containers/{self.container}/json")
            self.whole = bool(seen) and before_start(seen, attached)
            if seen and not self.whole and self.named:
                print("ATTACHED TOO LATE, or too close to say |", self.service, "| seconds from the attaching to its start", lead(seen, attached),
                      "| from hearing of it to the attaching", round(attached - self.told, 3), flush=True)
            if seen and not self.named:
                self.service = helper(seen)
            with self.path.open("ab") as file:
                while len(head := stream.read(8)) == 8:
                    file.write(stream.read(struct.unpack(">I", head[4:])[0]))
                    file.flush()
        except (OSError, ValueError, IndexError):
            # Reading was ended from here, or the container was gone at once.
            pass


class Outputs(threading.Thread):
    """Every container from its creation on, also one that takes another's place. `only`: this service alone. Ones that run already are
    read from now on, and are not whole."""

    def __init__(self, only=None):
        super().__init__(daemon=True)
        self.only, self.rows, self.lock, self.ending = only, {}, threading.Lock(), False
        self.folder = tempfile.TemporaryDirectory()
        self.link = Docker()
        self.link.request("GET", "/events?filters=" + quote(json.dumps({"type": ["container"], "event": ["create"]})))
        # Docker answers at once, and from here on tells of each new one.
        self.events = self.link.getresponse()
        for row in ask("/containers/json?all=1") or []:
            if row.get("State") in ("created", "running"):
                self.add(row["Id"], row.get("Labels") or {}, (row.get("Names") or [""])[0])
        self.start()

    def add(self, ident, labels, name):
        name, named = called(labels, name), SERVICE in labels
        with self.lock:
            if ident in self.rows or self.only not in (None, name) or self.ending:
                return
            self.rows[ident] = one = One(ident, name, Path(self.folder.name) / ident, named)
        one.start()

    def run(self):
        first()
        try:
            while line := self.events.readline():
                about = json.loads(line)["Actor"]
                self.add(about["ID"], about["Attributes"], about["Attributes"].get("name", ""))
        except (OSError, ValueError, AttributeError):
            pass

    def texts(self):
        """What each service has printed so far, all its containers together."""
        found = {}
        with self.lock:
            for one in self.rows.values():
                found[one.service] = found.get(one.service, "") + one.path.read_text("utf-8", "replace")
        return found

    def finish(self, seconds=30):
        """(everything, {service: whether all its containers were read from first to last byte}). Reading ends with the container."""
        with self.lock:
            self.ending = True
        # Only a shutdown wakes a thread that reads.
        for link in (self.link.sock,):
            try:
                link.shutdown(socket.SHUT_RDWR)
            except (OSError, AttributeError):
                pass
        end, whole = time.monotonic() + seconds, {}
        for one in self.rows.values():
            one.join(timeout=max(0, end - time.monotonic()))
            over = not one.is_alive()
            if not over:
                try:
                    one.link.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                one.join(timeout=5)
            whole[one.service] = whole.get(one.service, True) and one.whole and over
        found = self.texts()
        self.folder.cleanup()
        return found, whole
