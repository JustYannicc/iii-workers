"""A made-up internet on one disposable machine: a control server, two exits, an address page and a provider.

The host only routes. Every address is from a documentation range, so nothing here can be mistaken for a real one.

    engine container -> docker bridge -> host (seen outside as 192.0.2.1) -> namespaces
      site   192.0.2.10 control server   192.0.2.20 address page   192.0.2.30 provider   192.0.2.99 nothing
      exit1  203.0.113.10                exit2  198.51.100.20
"""
import json
import os
import signal
import subprocess
import time
from pathlib import Path

HOST, DNS = "192.0.2.1", "192.0.2.53"
CONTROL, ADDRESS, PROVIDER, NOWHERE = "192.0.2.10", "192.0.2.20", "192.0.2.30", "192.0.2.99"
EXITS = {"office-primary": ("exit1", "203.0.113.10"), "office-backup": ("exit2", "198.51.100.20")}
PROVIDERS = ("api.anthropic.com", "platform.claude.com", "chatgpt.com", "auth.openai.com")
NAMES = {
    "controlplane.tailscale.com": CONTROL,
    "api.ipify.org": ADDRESS,
    **{name: PROVIDER for name in PROVIDERS},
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
        cables = {"site": (CONTROL, ADDRESS, PROVIDER, NOWHERE), **{ns: (ip,) for ns, ip in EXITS.values()}}
        for namespace, addresses in cables.items():
            cable = "lab-" + namespace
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
            etc = Path("/etc/netns") / namespace
            etc.mkdir(parents=True, exist_ok=True)
            (etc / "resolv.conf").write_text(f"nameserver {DNS}\n")
        run("sysctl", "-qw", "net.ipv4.ip_forward=1")

    def names(self):
        rules = [f"--address=/{name}/{address}" for name, address in NAMES.items()]
        self.start("dns", "dnsmasq", "--no-daemon", "--no-hosts", "--no-resolv", "--server=127.0.0.53",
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
        for namespace in ("site", *(ns for ns, _ in EXITS.values())):
            for flag in ("-i", "-o"):
                run("iptables", "-I", "DOCKER-USER", flag, "lab-" + namespace, "-j", "ACCEPT")
        run("iptables", "-I", "DOCKER-USER", "-o", uplink, "-j", "DROP")
        self.uplink = uplink

    def escapes(self):
        for line in run("iptables", "-L", "DOCKER-USER", "-nvx").splitlines():
            row = line.split()
            if len(row) > 6 and row[2] == "DROP" and row[6] == self.uplink:
                return int(row[0])
        raise RuntimeError("The closed way out is missing its counter")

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
        for namespace in ("site", *(ns for ns, _ in EXITS.values())):
            run("ip", "netns", "delete", namespace, check=False)
        run("ip", "link", "delete", "lab-dns", check=False)


class Recorder:
    """Every packet that leaves one container's network, before the host rewrites its address.

    The worker is never asked. A name lookup for a provider counts as a way past the exits, whoever answers it.
    """

    def __init__(self, lab, interface, container_ip):
        self.lab, self.file, self.source = lab, lab.work / f"{interface}.pcap", container_ip
        lab.start("record-" + interface, "tcpdump", "-i", interface, "-n", "-U", "-w", self.file,
                  "src", "host", container_ip)
        self.name = "record-" + interface
        for _ in range(50):
            if self.file.exists() and self.file.stat().st_size >= 24:
                return
            time.sleep(0.1)
        raise TimeoutError("The recorder never started")

    def packets(self):
        """(seconds, protocol, address, port) of each packet sent so far."""
        rows = []
        text = run("tshark", "-r", self.file, "-T", "fields", "-E", "separator=|", "-e", "frame.time_epoch",
                   "-e", "ip.dst", "-e", "tcp.dstport", "-e", "udp.dstport", "-e", "dns.qry.name", check=False)
        for line in text.splitlines():
            at, address, tcp, udp, asked = line.split("|")
            rows.append({"at": float(at), "to": address, "tcp": tcp, "udp": udp, "asked": asked.lower()})
        return rows

    def past_the_exits(self, since=0.0):
        """What must never happen: a provider spoken to, or looked up, without an exit."""
        return [row for row in self.packets() if row["at"] >= since and (
            row["to"] == PROVIDER or any(row["asked"] == name or row["asked"].endswith("." + name)
                                         for name in PROVIDERS))]

    def summary(self):
        found = {}
        for row in self.packets():
            port = "tcp/" + row["tcp"] if row["tcp"] else "udp/" + row["udp"] if row["udp"] else "other"
            key = f"{row['to']} {port}" + (f" asks {row['asked']}" if row["asked"] else "")
            found[key] = found.get(key, 0) + 1
        return json.dumps(dict(sorted(found.items())), indent=1)
