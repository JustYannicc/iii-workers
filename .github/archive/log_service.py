"""Whether anything on the pool's host, or in one of its containers, asks for the log service of the office route's program.

Its name is log.tailscale.com and its real network 199.165.136.0/24. Here the name leads to an address of its own where nobody
answers. A recorder on the host sees every packet that leaves a container and every question on the host itself, whatever port or
bridge it takes. For the starts that count, each container is recorded from the inside too, where a question to Docker's own name
server or a wish told to the route's proxy would stay invisible from outside. That one begins up to half a second after its
container does, the host's recorder well before it.
"""
import ipaddress
import json
import os
import re
import subprocess
import time

from lab import DNS, EXITS, HOST, LOGS, run
from timeline import fields

NAME, NETWORK, THERE = "log.tailscale.com", ipaddress.ip_network("199.165.136.0/24"), "199.165.136.100"
WIRE = b"".join(bytes([len(part)]) + part.encode() for part in NAME.split("."))
WANTED = (f"ip.addr == {NETWORK} || ip.addr == {LOGS} || frame contains {':'.join(f'{one:02x}' for one in WIRE)} "
          f'|| frame contains "{NAME}"')
OUTSIDE = ("port", "53", "or", "net", str(NETWORK), "or", "host", LOGS)
# The two ports of the engine carry the workers' own calls, which are many and name no host to connect to.
INSIDE = ("udp", "or", "(", "tcp", "and", "not", "port", "39869", "and", "not", "port", "39874", ")")
ASK = f"""
import socket, threading
def quietly(do):
    try: do()
    except OSError as error: print(type(error).__name__)
quietly(lambda: print("found", socket.getaddrinfo("{NAME}", 443)[0][4][0]))
for there in ("{LOGS}", "{THERE}"):
    quietly(lambda: socket.create_connection((there, 443), 2).close())
with socket.create_server(("127.0.0.1", 0)) as server:
    with socket.create_connection(server.getsockname()) as one:
        one.sendall(b"CONNECT {NAME}:443 HTTP/1.1\\r\\n\\r\\n")
        server.accept()[0].recv(99)
"""


def told(at, source, target, udp, tcp):
    """What one packet is: a question for the name, a packet for the service, or its name told to somebody else. None for an answer."""
    def theirs(address):
        return address == LOGS or bool(address) and ipaddress.ip_address(address) in NETWORK

    if theirs(source):
        return None
    if theirs(target):
        return "packet"
    data = bytes.fromhex((udp or tcp).replace(":", ""))
    if WIRE in data:
        # The first bit of the third byte says answer. Over TCP two bytes of length come first.
        flags = data[2 if udp else 4]
        return None if flags & 0x80 else "question"
    return "named" if NAME.encode() in data else None


class LogService:
    def __init__(self, lab):
        self.lab, self.began, self.unread = lab, time.time(), None
        self.known, self.met, self.inside, self.controls = set(), [], {}, []
        self.file = self.record("host", [], OUTSIDE)

    def record(self, name, enter, what):
        file = self.lab.work / f"log-service-{name}.pcap"
        self.lab.start("record-log-service-" + name, *enter, "tcpdump", "-i", "any", "-n", "-U", "-s", "600", "-w", file, *what)
        for _ in range(50):
            if file.exists() and file.stat().st_size >= 24:
                return file
            time.sleep(0.1)
        raise TimeoutError("The recorder never started")

    def look(self, every=False, older=False):
        """Learn which container has which address, and record each from the inside if asked to."""
        try:
            ids = run("docker", "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.project", check=False).split()
            for ident in set(ids) - self.known:
                self.meet(ident, every, older)
        except Exception as error:  # noqa: BLE001
            self.unread = type(error).__name__

    def meet(self, ident, every, older, service=None):
        rows = json.loads(run("docker", "inspect", ident, check=False) or "[]")
        if not rows or not rows[0]["State"]["Pid"]:
            return
        row, mode = rows[0], rows[0]["HostConfig"]["NetworkMode"]
        addresses = [one["IPAddress"] for one in row["NetworkSettings"]["Networks"].values() if one["IPAddress"]]
        if not addresses and mode != "none" and not mode.startswith("container:"):
            return
        self.known.add(ident)
        service = service or row["Config"]["Labels"].get("com.docker.compose.service", "?")
        # Docker gives an address out again, so each has a time. Its container was up a moment before this look.
        self.met += [{"address": address, "at": time.time() - 3, "service": service, "older": older} for address in addresses]
        if every:
            pid = str(row["State"]["Pid"])
            place = os.readlink(f"/proc/{pid}/ns/net")
            if place not in self.inside:
                self.inside[place] = {"name": ident[:12], "services": [], "older": older}
                self.inside[place]["file"] = self.record(ident[:12], ["nsenter", "--target", pid, "--net"], INSIDE)
            self.inside[place]["services"].append(service)

    def leave(self):
        """The containers are gone. What was recorded stays."""
        for one in self.inside.values():
            name = "record-log-service-" + one["name"]
            if name in self.lab.children:
                self.lab.stop(name)

    def who(self, address, at):
        offices = {ip for _, ip in EXITS.values()}
        if address in offices:
            return "office", None
        if address in (HOST, DNS) or address.startswith("127."):
            return "host", None
        mine = [one for one in self.met if one["address"] == address and one["at"] <= at]
        return (mine[-1]["service"], mine[-1]["older"]) if mine else ("unknown " + address, None)

    def rows(self):
        found = {}
        files = [(self.file, None), *((one["file"], one) for one in self.inside.values())]
        for file, inside in files:
            for at, source, target, udp, tcp in fields(file, "frame.time_epoch", "ip.src", "ip.dst", "udp.payload", "tcp.payload", only=WANTED):
                kind = told(float(at), source, target, udp, tcp)
                if kind:
                    who, older = ("+".join(sorted(set(inside["services"]))) + " inside", inside["older"]) if inside else self.who(source, float(at))
                    # The same packet passes several interfaces of one machine.
                    key = who, kind, target, (udp or tcp)[:12], round(float(at), 1)
                    found.setdefault(key, {"at": float(at), "who": who, "older": older, "kind": kind, "to": target})
        return sorted(found.values(), key=lambda row: row["at"])

    def found(self, since=0.0, until=float("inf"), control=False):
        """Everything in a span but what the control did on purpose. An older release is allowed to ask, and is only counted."""
        def inside(row):
            return any(start <= row["at"] <= end for start, end in self.controls)

        view = {"host": [], "pools": [], "other": [], "older_release": {}, "offices": 0}
        rows = self.rows()
        # A container's packet passes the machine's own card a second time, there with the machine's address. The older release's
        # packets were counted for the host that way on 29 December. A packet of the newer one is still seen at its container.
        older = [row for row in rows if row["older"]]
        rows = [row for row in rows if not (row["who"] == "host" and any(
            (row["kind"], row["to"]) == (one["kind"], one["to"]) and 0 <= row["at"] - one["at"] < 0.1 for one in older))]
        for row in rows:
            if not since <= row["at"] <= until or inside(row) != control:
                continue
            line = f"{row['who']} {row['kind']} to {row['to']}"
            if row["who"] == "office":
                view["offices"] += 1
            elif row["older"]:
                view["older_release"][line] = view["older_release"].get(line, 0) + 1
            else:
                view["host" if row["who"] == "host" else "other" if row["older"] is None else "pools"].append([round(row["at"] - self.began, 1), line])
        return {"unread": self.unread, "containers_met": len(self.known), "watched_inside": sorted({s for one in self.inside.values() for s in one["services"]}), **view,
                **{name: {"count": len(view[name]), "first": view[name][:12]} if view[name] else [] for name in ("host", "pools", "other")}}

    def control(self, image):
        """Somebody asks on purpose, in a container and on the host. Whoever sees nothing here proves nothing elsewhere."""
        start, name = time.time(), "lab-log-control"
        run("docker", "run", "--detach", "--rm", "--init", "--pull", "never", "--name", name, "--entrypoint", "sleep", image, "120")
        try:
            address = json.loads(run("docker", "inspect", name))[0]["NetworkSettings"]["Networks"]["bridge"]["IPAddress"]
            self.lab.neighbours[address] = name
            self.meet(run("docker", "inspect", "--format", "{{.Id}}", name), True, False, "control")
            said = run("docker", "exec", name, "python3", "-IBSc", ASK, check=False).splitlines()
            run("dig", "+short", "+time=1", "+tries=1", "@" + DNS, NAME, check=False)
            time.sleep(2)
        finally:
            subprocess.run(["docker", "rm", "--force", name], capture_output=True, check=False)
            self.leave()
        end = time.time()
        seen = sorted({f"{row['who']} {row['kind']} to {row['to']}" for row in self.rows() if start <= row["at"] <= end})
        self.controls.append((start - 1, end))
        return seen, said


# What the control has to find, each seen from outside and, for the container, from the inside as well.
EXPECTED = (re.compile(r"host question to "), re.compile(r"control question to "), re.compile(r"control inside question to "),
            *(re.compile(rf"{who} packet to {re.escape(there)}$") for who in ("control", "control inside") for there in (LOGS, THERE)),
            re.compile(r"control inside named to 127\."))


def complete(seen):
    return [one.pattern for one in EXPECTED if not any(one.match(line) for line in seen)]
