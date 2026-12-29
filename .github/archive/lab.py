"""A made-up internet on one disposable machine: a control server, two exits, an address page and a provider.

The host only routes. Every address is from a documentation range, so nothing here can be mistaken for a real one.

    engine container -> docker bridge -> host (seen outside as 192.0.2.1) -> namespaces
      site   192.0.2.10 control server   192.0.2.20 address page   192.0.2.30 provider   192.0.2.99 nothing   192.0.2.98 the log service, nothing either
      exit1  203.0.113.10
      office2 198.51.100.20, a router    exit2 behind it, shown outside with port 52011 in place of 41641
"""
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

HOST, DNS = "192.0.2.1", "192.0.2.53"
CONTROL, ADDRESS, PROVIDER, NOWHERE, LOGS = "192.0.2.10", "192.0.2.20", "192.0.2.30", "192.0.2.99", "192.0.2.98"
EXITS = {"office-primary": ("exit1", "203.0.113.10"), "office-backup": ("exit2", "198.51.100.20")}
PROVIDERS = ("api.anthropic.com", "platform.claude.com", "chatgpt.com", "auth.openai.com")
# An exit behind its office's router: the router's namespace and the port it shows for the exit's 41641.
WIREGUARD = 41641
# An address no office is known by.
UNLISTED = "203.0.113.77"
ROUTERS = {"exit2": ("office2", 52011)}
NAMES = {
    "controlplane.tailscale.com": CONTROL,
    "api.ipify.org": ADDRESS,
    # The address a site could run itself, for the run that names it in check_url.
    "address.site.example": ADDRESS,
    **{name: PROVIDER for name in PROVIDERS},
    # The program's own log service has an address of its own, so that a try can be told from any other.
    "log.tailscale.com": LOGS,
    # Anything else of these owners goes nowhere, and the recorder shows that it was tried.
    "tailscale.com": NOWHERE, "tailscale.io": NOWHERE, "1password.com": NOWHERE,
    "anthropic.com": NOWHERE, "claude.com": NOWHERE, "openai.com": NOWHERE,
}


def run(*args, check=True, **kwargs):
    done = subprocess.run([str(arg) for arg in args], capture_output=True, text=True, check=False, **kwargs)
    if check and done.returncode:
        raise RuntimeError(f"{args[0]} {args[1] if len(args) > 1 else ''} failed: {done.stderr.strip()[-300:]}")
    return done.stdout.strip()


def inside(namespace, *args, **kwargs):
    return run("ip", "netns", "exec", namespace, *args, **kwargs)


class Lab:
    def __init__(self, work):
        self.work = Path(work)
        self.children = {}

    def start(self, name, *args, namespace=None, env=None):
        log = (self.work / (name + ".log")).open("ab")
        prefix = ["ip", "netns", "exec", namespace] if namespace else []
        self.children[name] = subprocess.Popen([*prefix, *map(str, args)], stdout=log, stderr=log,
                                               stdin=subprocess.DEVNULL, env={**os.environ, **(env or {})})
        return self.children[name]

    def stop(self, name, how=signal.SIGTERM):
        child = self.children.pop(name)
        if child.poll() is None:
            child.send_signal(how)
        child.wait(timeout=30)

    def network(self):
        """One cable from the host to each namespace. The host keeps no address of an exit or a service."""
        run("ip", "link", "add", "lab-dns", "type", "dummy")
        run("ip", "address", "add", DNS + "/32", "dev", "lab-dns")
        run("ip", "link", "set", "lab-dns", "up")
        cables = {"site": (CONTROL, ADDRESS, PROVIDER, NOWHERE, LOGS), **{ns: (ip,) for ns, ip in EXITS.values()}}
        for namespace, addresses in cables.items():
            cable, machine = "lab-" + namespace, namespace
            if machine in ROUTERS:
                namespace = ROUTERS[machine][0]
            run("ip", "netns", "add", namespace)
            run("ip", "link", "add", cable, "type", "veth", "peer", "name", "up0", "netns", namespace)
            # The address the outside sees when the pool's host sends something itself.
            run("ip", "address", "add", HOST + "/32", "dev", cable)
            run("ip", "link", "set", cable, "up")
            inside(namespace, "ip", "link", "set", "lo", "up")
            for address in addresses:
                inside(namespace, "ip", "address", "add", address + "/32", "dev", "up0")
                run("ip", "route", "add", address + "/32", "dev", cable, "src", HOST)
            inside(namespace, "ip", "link", "set", "up0", "up")
            inside(namespace, "ip", "route", "add", HOST + "/32", "dev", "up0")
            inside(namespace, "ip", "route", "add", "default", "via", HOST, "dev", "up0", "src", addresses[0])
            if machine in ROUTERS:
                self.router(machine, namespace, ROUTERS[machine][1], addresses[0])
            etc = Path("/etc/netns") / machine
            etc.mkdir(parents=True, exist_ok=True)
            (etc / "resolv.conf").write_text(f"nameserver {DNS}\n")
        run("sysctl", "-qw", "net.ipv4.ip_forward=1")

    def router(self, machine, router, port, public):
        """An ordinary office router: one public address, another port outside, and nothing comes in unasked."""
        inner, gateway = "192.0.2.130", "192.0.2.129"
        run("ip", "netns", "add", machine)
        inside(machine, "ip", "link", "set", "lo", "up")
        inside(router, "ip", "link", "add", "down0", "type", "veth", "peer", "name", "up0", "netns", machine)
        inside(router, "ip", "address", "add", gateway + "/30", "dev", "down0")
        inside(router, "ip", "link", "set", "down0", "up")
        inside(machine, "ip", "address", "add", inner + "/30", "dev", "up0")
        inside(machine, "ip", "link", "set", "up0", "up")
        inside(machine, "ip", "route", "add", "default", "via", gateway)
        inside(router, "sysctl", "-qw", "net.ipv4.ip_forward=1")
        nat = ("iptables", "-t", "nat", "-A", "POSTROUTING", "-o", "up0")
        inside(router, *nat, "-p", "udp", "--sport", WIREGUARD, "-j", "SNAT", "--to-source", f"{public}:{port}")
        inside(router, *nat, "-j", "SNAT", "--to-source", public)
        # Dropped on both ways. A packet the router answers itself would take the port the exit needs a moment later.
        for chain in ("FORWARD", "INPUT"):
            inside(router, "iptables", "-A", chain, "-i", "up0", "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP")

    def names(self, mode):
        """The made-up name server. Open only while images are built: afterwards it asks nobody.

        It has no IPv6 address for any name. Without `--local` it would pass such a question on to the real internet,
        and a slow answer there would look like a stall of the pool.
        """
        rules = [f"--address=/{name}/{address}" for name, address in NAMES.items()]
        if mode == "slow for IPv6":
            if "slow-dns" not in self.children:
                self.start("slow-dns", sys.executable, Path(__file__).with_name("slow_dns.py"))
            rules.append("--server=127.0.0.1#5354")
        else:
            rules += [f"--local=/{name}/" for name in NAMES]
            rules.append({"building": "--server=127.0.0.53", "sealed": "--address=/#/"}[mode])
        self.mode = mode
        self.log_starts = (self.work / "dns.log").stat().st_size if (self.work / "dns.log").exists() else 0
        self.start("dns", "dnsmasq", "--no-daemon", "--no-hosts", "--no-resolv",
                   "--bind-interfaces", "--listen-address=" + DNS, "--log-queries=extra", "--log-facility=-", *rules)
        for _ in range(50):
            if run("dig", "+short", "+time=1", "+tries=1", "@" + DNS, "api.ipify.org", check=False) == ADDRESS:
                return
            time.sleep(0.2)
        raise TimeoutError("The made-up name server never answered")

    def seal(self, uplink):
        """From here on no container reaches the real internet. A try is counted, not only refused.

        Only after Docker's last restart, which writes its own rules again. Lab traffic may pass the host.
        """
        # Into the lab always, out of it only as an answer: no office reaches a private address of the pool's host.
        run("iptables", "-I", "DOCKER-USER", "-i", "lab-+", "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP")
        run("iptables", "-I", "DOCKER-USER", "-i", "lab-+", "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED",
            "-j", "ACCEPT")
        run("iptables", "-I", "DOCKER-USER", "-o", "lab-+", "-j", "ACCEPT")
        run("iptables", "-I", "DOCKER-USER", "-o", uplink, "-j", "DROP")
        # Above it, so that each blocked packet's sender can be named at the end.
        run("iptables", "-I", "DOCKER-USER", "-o", uplink, "-j", "LOG", "--log-prefix", "lab-blocked ")
        self.uplink = uplink
        # Who is on Docker's own network now. A pool's containers never are.
        self.neighbours = {}
        for ident in run("docker", "ps", "--quiet").splitlines():
            row = json.loads(run("docker", "inspect", ident))[0]
            address = (row["NetworkSettings"]["Networks"].get("bridge") or {}).get("IPAddress")
            if address:
                self.neighbours[address] = row["Name"].lstrip("/")
        self.name_server("sealed")
        assert not run("dig", "+short", "+time=2", "+tries=1", "@" + DNS, "api.ipify.org", "AAAA")
        assert not run("dig", "+short", "+time=2", "+tries=1", "@" + DNS, "example.com")

    def name_server(self, mode):
        """Change how the made-up name server behaves. What it did as a sealed one is checked first."""
        self.kept_to_itself()
        self.stop("dns")
        self.names(mode)

    def kept_to_itself(self):
        with (self.work / "dns.log").open("rb") as log:
            log.seek(self.log_starts)
            assert self.mode != "sealed" or b" forwarded " not in log.read(), "The name server asked somebody"

    def record(self, interface, *what, inside_of=None, name="calls"):
        """Inside of a process's network when one is given, for what never leaves a container."""
        name = f"{name}-{inside_of}" if inside_of else interface
        file = self.work / f"{name}.pcap"
        enter = ["nsenter", "--target", inside_of, "--net"] if inside_of else []
        self.start("record-" + name, *enter, "tcpdump", "-i", interface, "-n", "-U", "-w", file, *what)
        for _ in range(50):
            if file.exists() and file.stat().st_size >= 24:
                return file
            time.sleep(0.1)
        raise TimeoutError("The recorder never started")

    def tracked(self, engine=None):
        """The kernel's own count of packets its connection tracking threw away, since the start, for each network."""
        places = {"host": [], **{name: ["ip", "netns", "exec", namespace] for name, (namespace, _) in EXITS.items()}}
        if engine:
            places["engine"] = ["nsenter", "--target", engine, "--net"]
        view = {}
        for place, enter in places.items():
            lines = run(*enter, "cat", "/proc/net/stat/nf_conntrack", check=False).splitlines()
            names = lines[0].split() if lines else []
            view[place] = {name: sum(int(line.split()[names.index(name)], 16) for line in lines[1:])
                           for name in ("clashres", "insert_failed", "drop", "early_drop") if name in names} or None
        return view

    def exits_said(self):
        """What the exits' own programs wrote about lookups. Made-up names and nodes only."""
        said = {}
        for name in EXITS:
            file = self.work / (name + ".log")
            lines = file.read_text(errors="replace").splitlines() if file.exists() else []
            found = [line[:220] for line in lines if re.search(r"handleDNS|dns fwd|forwarder|SERVFAIL|dns udp", line, re.I)]
            said[name] = {"count": len(found), "last": found[-12:]}
        return said

    def closed(self, direct=True):
        """The guide's list of what the host may reach, and nothing else, for the host and for its containers.

        Without `direct` the rule for UDP to the offices is missing. Set before a start: a new container has no
        old connections. Names need no rule here, because the name server is on this machine.
        """
        self.open()
        run("iptables", "-N", "LAB-OUT")
        allowed = [("-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED"),
                   ("-p", "tcp", "-d", CONTROL, "-m", "multiport", "--dports", "80,443"),
                   ("-p", "tcp", "-d", ADDRESS, "--dport", "443"),
                   ("-p", "udp", "--dport", "3478")]
        if direct:
            allowed += [("-p", "udp", "-d", address) for _, address in EXITS.values()]
        for rule in allowed:
            run("iptables", "-A", "LAB-OUT", *rule, "-j", "RETURN")
        run("iptables", "-A", "LAB-OUT", "-j", "DROP")
        # Only what the pool's host sends. The exits' own traffic also crosses this machine, but not at a site.
        run("iptables", "-I", "DOCKER-USER", "-i", "br-+", "-o", "lab-+", "-j", "LAB-OUT")
        run("iptables", "-I", "OUTPUT", "-o", "lab-+", "-j", "LAB-OUT")

    def open(self):
        run("iptables", "-D", "DOCKER-USER", "-i", "br-+", "-o", "lab-+", "-j", "LAB-OUT", check=False)
        run("iptables", "-D", "OUTPUT", "-o", "lab-+", "-j", "LAB-OUT", check=False)
        run("iptables", "-F", "LAB-OUT", check=False)
        run("iptables", "-X", "LAB-OUT", check=False)

    def rules(self):
        """How many packets each rule of the closed host met."""
        return [" ".join(line.split()) for line in run("iptables", "-L", "LAB-OUT", "-nvx").splitlines()[2:]]

    def escapes(self):
        for line in run("iptables", "-L", "DOCKER-USER", "-nvx").splitlines():
            row = line.split()
            if len(row) > 6 and row[2] == "DROP" and row[6] == self.uplink:
                return int(row[0])
        raise RuntimeError("The closed way out is missing its counter")

    def blocked(self):
        """Who sent the packets that `escapes` counts, and where to. A bridge is a container's, `lab-` an office's or a service's."""
        found = {}
        for line in run("dmesg").splitlines():
            if "lab-blocked " in line:
                row = dict(part.split("=", 1) for part in line.split() if "=" in part)
                source = self.neighbours.get(row["SRC"], row["SRC"]) if row["IN"] == "docker0" else row["SRC"]
                key = f"{row['IN'] or 'host'} {source} to {row['DST']} {row['PROTO'].lower()}/{row.get('DPT') or '-'}"
                found[key] = found.get(key, 0) + 1
        return found

    def resolver(self, name, works=True):
        """Give an exit its name server, or one that answers nobody. Written in place, so the running exit sees it."""
        (Path("/etc/netns") / EXITS[name][0] / "resolv.conf").write_text(f"nameserver {DNS if works else NOWHERE}\n")

    def distance(self, name, milliseconds, internet=10):
        """Put an office this far from the pool's host, there and back, and the made-up internet a little way off.

        Only what the pool itself sends to the office waits. The office's own way to the internet stays as it was.
        """
        cable = "lab-" + EXITS[name][0]
        for one in (cable, "lab-site"):
            run("tc", "qdisc", "delete", "dev", one, "root", check=False)
        if milliseconds:
            run("tc", "qdisc", "add", "dev", cable, "root", "handle", "1:", "prio", "bands", "4", "priomap", *["0"] * 16)
            run("tc", "qdisc", "add", "dev", cable, "parent", "1:4", "netem", "delay", f"{milliseconds}ms", "limit", "20000")
            run("tc", "filter", "add", "dev", cable, "parent", "1:0", "protocol", "ip", "prio", "1", "u32",
                "match", "ip", "src", HOST + "/32", "flowid", "1:4")
            run("tc", "qdisc", "add", "dev", "lab-site", "root", "netem", "delay", f"{internet}ms", "limit", "20000")
        text = run("ping", "-c", "4", "-i", "0.3", "-I", HOST, EXITS[name][1])
        measured = float(text.rsplit("=", 1)[1].split("/")[1])
        assert milliseconds <= measured + 0.5 and measured < milliseconds + 15, "The office is not where it should be"
        return round(measured, 1)

    def other_address(self, name, on):
        """An office goes out through another public address, for example a second line, while Tailscale stays up."""
        namespace, _ = EXITS[name]
        rule = ("POSTROUTING", "-o", "up0", "-p", "tcp", "--dport", "443", "-m", "iprange", "--dst-range",
                f"{ADDRESS}-{PROVIDER}", "-j", "SNAT", "--to-source", UNLISTED)
        if on:
            inside(namespace, "ip", "address", "replace", UNLISTED + "/32", "dev", "up0")
            run("ip", "route", "replace", UNLISTED + "/32", "dev", "lab-" + namespace, "src", HOST)
            inside(namespace, "iptables", "-t", "nat", "-I", *rule)
        else:
            inside(namespace, "iptables", "-t", "nat", "-D", *rule, check=False)

    def cut(self, name, down=True):
        """Pull an exit's cable, as opposed to stopping its program."""
        run("ip", "link", "set", "lab-" + EXITS[name][0], "down" if down else "up")
        if not down:
            namespace, address = EXITS[name]
            run("ip", "route", "replace", address + "/32", "dev", "lab-" + namespace, "src", HOST)

    def close(self):
        for name in list(self.children):
            try:
                self.stop(name)
            except subprocess.TimeoutExpired:
                pass
        for namespace in ("site", *(ns for ns, _ in EXITS.values()), *(router for router, _ in ROUTERS.values())):
            run("ip", "netns", "delete", namespace, check=False)
        run("ip", "link", "delete", "lab-dns", check=False)


class Recorder:
    """Every packet of one container's network, before the host rewrites its address. IPv6 too, and the answers.

    The worker is never asked. A name lookup for a provider counts as a way past the exits, whoever answers it.
    """

    def __init__(self, lab, interface, container_ip, process=None, database=None):
        self.source, self.process = container_ip, process
        self.file = lab.record(interface, "host", container_ip, "or", "ip6")
        self.database = database
        # What the engine tells its workers: each question and each answer passes here in plain text.
        self.calls = lab.record("lo", "tcp", "and", "(src port 39869 or src port 39874)", inside_of=process) if process else None
        # The route's own port. Every connection through an office starts here, asked for and answered in plain text.
        self.port = lab.record("lo", "tcp", "port", "19080", inside_of=process, name="port") if process else None

    def packets(self):
        """Each packet sent so far. Of the answers only `lookups` makes use."""
        return [row for row in self.all() if row["from"] == self.source or ":" in row["from"]]

    def all(self):
        rows = []
        text = run("tshark", "-r", self.file, "-T", "fields", "-E", "separator=|", "-e", "frame.time_epoch",
                   "-E", "occurrence=f", "-e", "ip.src", "-e", "ipv6.src", "-e", "ip.dst", "-e", "ipv6.dst",
                   "-e", "tcp.dstport", "-e", "udp.dstport", "-e", "dns.qry.name", "-e", "dns.id",
                   "-e", "dns.flags.response", check=False)
        for line in text.splitlines():
            at, source, source6, to, to6, tcp, udp, asked, ident, answer = line.split("|")
            rows.append({"at": float(at), "from": source or source6, "to": to or to6, "tcp": tcp, "udp": udp,
                         "asked": asked.lower(), "id": ident, "answer": answer in ("1", "True")})
        return rows

    def past_the_exits(self, since=0.0):
        """What must never happen: a provider spoken to, or looked up, without an exit."""
        return [row for row in self.packets() if row["at"] >= since and (
            # The pool's network has no IPv6. A packet to any address outside the link itself would be news.
            row["to"] == PROVIDER or (":" in row["to"] and not row["to"].startswith(("ff", "fe80")))
            or any(row["asked"] == name or row["asked"].endswith("." + name)
                                         for name in PROVIDERS))]

    def tcp_elsewhere(self):
        """Every TCP target of the engine but the pool's own networks, Tailscale's control server and the address page,
        which the worker asks once by itself in each `egress::verify`."""
        own = ("172.", "127.")
        return sorted({f"{row['to']}:{row['tcp']}" for row in self.packets()
                       if row["tcp"] and row["to"] not in (CONTROL, ADDRESS) and not row["to"].startswith(own)})

    def summary(self):
        found = {}
        for row in self.packets():
            port = "tcp/" + row["tcp"] if row["tcp"] else "udp/" + row["udp"] if row["udp"] else "other"
            key = f"{row['to']} {port}" + (f" asks {row['asked']}" if row["asked"] else "")
            found[key] = found.get(key, 0) + 1
        return json.dumps(dict(sorted(found.items())), indent=1)
