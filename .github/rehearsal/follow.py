"""A firewall that follows names, set up with the guide's own blocks: the host's name server puts every address it hands out for a
listed name into a set, and the rules allow the set. This lab adds only lines that write to the log.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import time

import guide
import lab

RULES, RULES_SIX = Path("/etc/pool-firewall.rules"), Path("/etc/pool-firewall.rules6")
NAMES, HOST = Path("/etc/pool-names.conf"), Path("/etc/systemd/resolved.conf.d/pool-names.conf")
UNITS = Path("/etc/systemd/system")
DAEMON = Path("/etc/docker/daemon.json")
LOG = lab.LAB / "pool-names.log"
SET = "pool-names"
# An address leaves the set this long after the last answer that named it. Whoever keeps an answer may keep it only for
# a fifth of that, so nobody uses an address that has already left.
KEPT, LONGEST = 300, 60
LISTED = ("1password.com", "1passwordservices.com", "login.example.org", "api.ipify.org", "registry.example.org", "slack.com",
          "hooks.example.org", "beat.example.org")
# For the early check only. The job itself takes the guide's file.
RESOLVED = "[Resolve]\nDNS=\nDNS=127.0.0.1\nDomains=~.\n"
# Nothing answers there. The rules for the offices are for UDP, and an answer is not what they are tried for.
OFFICES = ("203.0.113.10", "203.0.113.11")


def filled():
    """The guide's block with this site's values in its first five lines."""
    text = guide.FIREWALL_WRITE
    for name, value in {"NAMES": " ".join(LISTED), "NAME_SERVERS": lab.OTHER, "TIME_SERVERS": lab.OTHER, "DATABASE": lab.address("database"),
                        "OFFICES": " ".join(OFFICES)}.items():
        text, found = re.subn(rf'(?m)^{name}=".*"$', f'{name}="{value}"', text)
        assert found == 1, name
    return text


def noted(text):
    """The guide's rules, each with a line before it that writes a new connection to the log. They allow and close the same."""
    entries = {f"-d {lab.address('database')} ": "database", "--match-set pool-names ": "names", "--match-set pool-relays ": "relays",
               "-d 192.200.0.0/24 ": "tailscale", "-d 199.165.136.0/24 ": "tailscale", "-p udp --dport 3478 ": "stun",
               **{f"-d {office} ": "office" for office in OFFICES}, "--dport 53 ": "dns", "--dport 123 ": "time"}
    lines, logged = [], 0
    for line in text.splitlines():
        rule, _, verdict = line.rpartition(" -j ")
        entry = next((entry for part, entry in entries.items() if part in rule + " "), None)
        if entry and verdict == "ACCEPT":
            prefix = "ok " + ("dns-tcp" if entry == "dns" and "-p tcp" in rule else entry)
        else:
            prefix = {"DROP": "no", "REJECT": "six"}.get(verdict.partition(" ")[0])
        if prefix:
            new = " -m conntrack --ctstate NEW" if verdict == "ACCEPT" else ""
            lines.append(f'{rule}{new} -j LOG --log-uid --log-prefix "LAB {prefix} "')
            logged += 1
        lines.append(line)
    return "\n".join([*lines, ""]), logged


def bridge():
    row, = json.loads(lab.inside("poolhost", "ip", "-json", "-4", "address", "show", "docker0"))
    return row["addr_info"][0]["local"]


def in_the_lab(*units):
    """Only this lab needs it: the pool's host is a network of its own on this machine."""
    for unit in units:
        folder = UNITS / f"{unit}.service.d"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "lab.conf").write_text("[Service]\nNetworkNamespacePath=/run/netns/poolhost\n")
    # A unit that isn't there yet finds these lines only after this.
    lab.run("systemctl", "daemon-reload")


def possible():
    """Before the long build: does this kernel have such sets, does the name server fill them, does the host's resolver ask it?"""
    # As in the job itself.
    os.umask(0o077)
    print("resolvectl domain, on the hosted machine as it comes:", lab.run("resolvectl", "domain").splitlines())
    missing = subprocess.run(lab.enter("poolhost", "iptables-restore", "--wait", "--noflush"), capture_output=True, text=True, check=False,
                             input="*filter\n-A OUTPUT -m set --match-set probe dst -j ACCEPT\nCOMMIT\n")
    print("Rules that name a set which isn't there: exit", missing.returncode, missing.stderr.strip().splitlines()[:1])
    assert missing.returncode
    lab.inside("poolhost", "ipset", "create", "probe", "hash:ip", "timeout", "300")
    lab.inside("poolhost", "iptables", "--wait", "-A", "OUTPUT", "-m", "set", "--match-set", "probe", "dst", "-j", "ACCEPT")
    lab.inside("poolhost", "iptables", "--wait", "-F", "OUTPUT")
    server = lab.background("poolhost", "dnsmasq", "--conf-file=/dev/null", "--no-resolv", "--no-hosts", "--port=5353", "--bind-interfaces",
                   "--listen-address=127.0.0.1", "--cache-size=0", "--server=" + lab.OTHER, "--ipset=/api.ipify.org/probe",
                   "--keep-in-foreground", f"--pid-file={lab.LAB}/probe.pid")
    pid = lab.LAB / "probe.pid"
    lab.wait(pid.exists, 10, "The name server did not start")
    lab.inside("poolhost", "dig", "+short", "+time=3", "@127.0.0.1", "-p", "5353", "api.ipify.org")
    held = members("probe")
    lab.inside("poolhost", "ipset", "flush", "probe")
    lab.move_resolver(HOST, RESOLVED.replace("127.0.0.1", "127.0.0.1:5353"))
    lab.wait(lambda: lab.fetch("ipify") == "200", 20, "The host's resolver does not ask the new name server")
    assert set(members("probe")) == {lab.address("ipify")}, "The host's resolver got its answer elsewhere"
    server.terminate()
    server.wait(timeout=10)
    # The build in between needs names too.
    lab.move_resolver(HOST, RESOLVED.replace("127.0.0.1", lab.OTHER))
    lab.wait(lambda: lab.fetch("ipify") == "200", 20, "The host's resolver does not ask the second machine")
    lab.inside("poolhost", "ipset", "destroy", "probe")
    assert set(held) == {lab.address("ipify")}, "The name server did not fill the set"
    # The guide's safety net is a unit that exists only while it waits. Here it has to act on the made-up host.
    in_the_lab("lab-net")
    where = lab.LAB / "net-try"
    lab.run("systemd-run", "--collect", "--unit=lab-net", "--on-active=15min", "/bin/sh", "-c", f"ip -4 -brief address > {where}")
    lab.run("systemctl", "start", "lab-net.service")
    lab.wait(lambda: where.exists() and lab.HOST + "/" in where.read_text(), 10, "The safety net would act on another machine")
    lab.run("systemctl", "stop", "lab-net.timer")
    print("Sets work here, and the name server fills them")


def members(name):
    """Address and seconds left."""
    found = {}
    for line in lab.inside("poolhost", "ipset", "list", name).splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[1] == "timeout":
            found[parts[0]] = int(parts[2])
    return found


class Following(lab.Firewall):
    """In place of the fixed addresses. The rules never change while the job runs, only the sets do."""

    def install(self):
        for family in ("iptables", "ip6tables"):
            assert lab.inside("poolhost", family, "-S", "OUTPUT") == "-P OUTPUT ACCEPT", "The guide says to stop here"
        self.before = DAEMON.read_text()
        in_the_lab("pool-firewall", "pool-names", "pool-relays", "pool-network", "firewall-undo", "systemd-timesyncd")
        assert self.block(guide.FIREWALL_SAVE, "firewall-save") == "way back saved"
        said = self.block(filled(), "firewall-write")
        assert said.splitlines()[-1] == "files written"
        text = RULES_SIX.read_text()
        assert text.count("-A POOL-LIST -j REJECT\n") == 1
        # What the guide will say once this ran.
        RULES_SIX.write_text(text.replace("-A POOL-LIST -j REJECT\n", "-A POOL-LIST -p tcp -j REJECT --reject-with tcp-reset\n-A POOL-LIST -j REJECT\n"))
        for path in (RULES, RULES_SIX):
            text, logged = noted(path.read_text())
            path.write_text(text)
            print("Rules of the guide with a line for the log", path.name, logged)
        with NAMES.open("a") as output:
            output.write(f"log-queries\nlog-facility={LOG}\n")
        # In place of what a machine does by itself: the network comes after network-pre.target.
        (UNITS / "pool-network.service").write_text(
            "[Unit]\nAfter=network-pre.target\nBefore=network.target\n[Service]\nType=oneshot\nRemainAfterExit=yes\n"
            "ExecStart=/usr/sbin/ip link set up0 up\n"
            f"ExecStart=/usr/sbin/ip route replace default via {lab.ROUTER}\n")
        (UNITS / "pool-boot.target").write_text(
            "[Unit]\nWants=systemd-resolved.service pool-firewall.service pool-network.service pool-names.service docker.service "
            "managed-pool-reader.service pool-relays.timer\n")
        said = self.block(guide.FIREWALL_ON, "firewall-on", 240).splitlines()
        print("Switching it on says:", *said, sep="\n   ")
        assert said[-1] == "switched on"
        lab.wait(lambda: lab.fetch("ipify") == "200", 40, "The host finds no listed name")
        said = [line.strip() for line in self.block(guide.FIREWALL_CHECK, "firewall-check").splitlines()]
        print("The guide's check:", *said, sep="\n   ")
        assert said[:3] == ["active"] * 3 and {"api.ipify.org OPEN", "example.com closed"} <= set(said)
        assert "Global: 127.0.0.1" in said and "Global: ~." in said and lab.address("ipify") in members(SET)
        assert not [line for line in said if line.startswith("Link") and "~" in line]
        assert {line for line in said if line.endswith((" found", " NOT FOUND"))} == {
            f"{name} {'NOT FOUND' if name == '1passwordservices.com' else 'found'}" for name in LISTED}
        # Two made-up relays have an address here.
        assert int(said[-1]) == 2
        armed = lab.run("systemctl", "show", "--property", "ActiveState", "--value", "firewall-undo.timer")
        lab.run("systemctl", "stop", "firewall-undo.timer")
        assert armed == "active" and all(self.up(unit) for unit in ("pool-firewall", "pool-names", "docker"))
        print("The firewall follows names, set up with the guide's blocks. The safety net was armed and is off")

    @staticmethod
    def block(text, name, seconds=60):
        """One block of the guide, with the rights new files get in a terminal. This job itself creates files for root alone."""
        # The early check of this machine uses this module before the pool's own ones are there.
        from pool import shell
        done = shell("umask 022\n" + text, name=name, timeout=seconds)
        if done.returncode:
            print("The guide's block", name, "ended with", done.returncode, (done.stdout + done.stderr)[-600:])
        assert done.returncode == 0
        # systemd-run speaks on the other channel.
        return (done.stderr + done.stdout if name == "firewall-on" else done.stdout).strip()

    def take_back(self):
        """What the safety net does after its 15 minutes, by the same unit."""
        self.block(guide.FIREWALL_ON.splitlines()[0].removesuffix(" &&") + "\n", "firewall-net")
        lab.run("systemctl", "start", "firewall-undo.service")
        # It stops its own timer, and systemd forgets it once it is done. What it left behind is the proof.
        lab.wait(lambda: lab.run("systemctl", "show", "--value", "firewall-undo.service", "--property", "ActiveState") in ("inactive", "failed"),
                 120, "The way back did not end")
        shown = {family: lab.inside("poolhost", family, "-S").splitlines() for family in ("iptables", "ip6tables")}
        left = [line for lines in shown.values() for line in lines if "POOL-LIST" in line or line.startswith("-A OUTPUT")]
        print("After the way back: rules left", left or "none", "daemon.json as before", DAEMON.read_text() == self.before,
              "units still up", [unit for unit in ("pool-firewall", "pool-names") if self.up(unit)], "Docker runs", self.up("docker"))
        assert not left and DAEMON.read_text() == self.before and self.up("docker")
        assert not self.up("pool-firewall") and not self.up("pool-names")
        assert not any(path.exists() for path in (UNITS / "docker.service.d/pool-firewall.conf", HOST, Path("/etc/systemd/timesyncd.conf.d/pool-time.conf")))
        assert subprocess.run(["systemctl", "is-active", "--quiet", "firewall-undo.timer"], check=False).returncode

    @staticmethod
    def process(unit):
        return int(lab.run("systemctl", "show", "--property", "MainPID", "--value", unit + ".service"))

    @staticmethod
    def up(unit):
        return subprocess.run(["systemctl", "is-active", "--quiet", unit + ".service"], check=False).returncode == 0

    def power_off(self):
        """The part of a power cut that belongs to this firewall. Sets live in memory only, like the rules."""
        lab.run("systemctl", "kill", "--signal", "KILL", "pool-names.service")
        lab.run("systemctl", "stop", "pool-relays.timer", "pool-relays.service", "pool-names.service", "pool-firewall.service", "pool-network.service", "systemd-resolved.service",
                "network-pre.target")
        for table in ("filter", "mangle", "raw", "nat"):
            for flag in ("-F", "-X"):
                lab.inside("poolhost", "ip6tables", "--wait", "-t", table, flag)
        lab.inside("poolhost", "ipset", "destroy")
        lab.inside("poolhost", "ip", "link", "set", "up0", "down")

    def standing(self):
        shown = lab.inside("poolhost", "iptables", "--wait", "-S").splitlines()
        return ("-A DOCKER-USER -j POOL-LIST" in shown and "-A OUTPUT -j POOL-LIST" in shown and "-A POOL-LIST -j DROP" in shown
                and any(line.startswith("-A FORWARD") and line.endswith("-j DOCKER-USER") for line in shown))

    def standing_quietly(self):
        try:
            return self.standing()
        except subprocess.CalledProcessError:
            return False


def settled(condition, seconds):
    """Seconds until something holds, or None."""
    began = time.monotonic()
    while time.monotonic() - began < seconds:
        if condition():
            return round(time.monotonic() - began, 1)
        time.sleep(0.5)
    return None
