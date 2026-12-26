"""A firewall that follows names: the host's own name server puts every address it hands out for a listed name into a set, and
the rules allow the set. Written as a site would have it: two files of rules, one of names, two units and one line for Docker.
"""
import json
import os
from pathlib import Path
import subprocess
import time

import lab

RULES, RULES_SIX = Path("/etc/pool-firewall.rules"), Path("/etc/pool-firewall.rules6")
NAMES, HOST = Path("/etc/pool-names.conf"), Path("/etc/systemd/resolved.conf.d/pool-names.conf")
UNITS = Path("/etc/systemd/system")
LOG = lab.LAB / "pool-names.log"
SET = "pool-names"
# An address leaves the set this long after the last answer that named it. Whoever keeps an answer may keep it only for
# a fifth of that, so nobody uses an address that has already left.
KEPT, LONGEST = 300, 60
LISTED = ("1password.com", "login.example.org", "api.ipify.org", "registry.example.org", "slack.com", "hooks.example.org",
          "beat.example.org")

FIREWALL_UNIT = """[Unit]
Description=Let the pool's host reach only the listed names
DefaultDependencies=no
After=local-fs.target systemd-modules-load.service
Before=network-pre.target docker.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/ipset -exist create pool-names hash:ip timeout 300
ExecStart=/usr/sbin/iptables-restore --wait --noflush /etc/pool-firewall.rules
ExecStart=/usr/sbin/ip6tables-restore --wait --noflush /etc/pool-firewall.rules6

[Install]
WantedBy=multi-user.target
"""
NAMES_UNIT = """[Unit]
Description=The name server that fills the pool's address sets
Requires=pool-firewall.service
After=pool-firewall.service network.target
Before=docker.service
StartLimitIntervalSec=0

[Service]
Type=forking
PIDFile=/run/pool-names.pid
ExecStart=/usr/sbin/dnsmasq --conf-file=/etc/pool-names.conf --pid-file=/run/pool-names.pid
Restart=always
RestartSec=1

[Install]
WantedBy=multi-user.target
"""
# Without the empty line, servers named elsewhere would be asked as well.
RESOLVED = "[Resolve]\nDNS=\nDNS=127.0.0.1\nDomains=~.\n"
DOCKER_UNIT = """[Unit]
Requires=pool-firewall.service
Wants=pool-names.service
After=pool-firewall.service pool-names.service
"""


def rules(*, logged=True):
    """For iptables-restore, which puts all of it in place at once. Nothing is open for a moment in between."""
    def noted(where, prefix):
        return [f"{where} -j LOG --log-uid --log-prefix \"LAB {prefix} \""] if logged else []

    lines = ["*filter", ":POOL-LIST - [0:0]", ":DOCKER-USER - [0:0]", "-F OUTPUT",
             "-A POOL-LIST -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"]
    for where, entry in ((f"-A POOL-LIST -p tcp --dport 443 -m set --match-set {SET} dst", "names"),
                         (f"-A POOL-LIST -d {lab.address('database')} -p tcp --dport 5432", "database")):
        lines += [*noted(where, "ok " + entry), where + " -j ACCEPT"]
    lines += [*noted("-A POOL-LIST", "no"), "-A POOL-LIST -j DROP"]
    # Only the host itself may ask the site's name server and time server. A container has to ask the host.
    lines += [f"-A OUTPUT -o {name} -j ACCEPT" for name in ("lo", "docker0", "br-+")]
    for protocol, port, entry in (("udp", 53, "dns"), ("tcp", 53, "dns-tcp"), ("udp", 123, "time")):
        where = f"-A OUTPUT -d {lab.OTHER} -p {protocol} --dport {port}"
        lines += [*noted(where + " -m conntrack --ctstate NEW", "ok " + entry), where + " -j ACCEPT"]
    lines += ["-A OUTPUT -j POOL-LIST"]
    lines += [f"-A DOCKER-USER -o {name} -j RETURN" for name in ("docker0", "br-+")]
    return "\n".join([*lines, "-A DOCKER-USER -j POOL-LIST", "COMMIT", ""])


def rules_six(*, logged=True):
    """IPv6 is refused as a whole. ICMPv6 stays, because IPv6 on the host's own link needs it."""
    note = ["-A POOL-LIST -j LOG --log-uid --log-prefix \"LAB six \""] if logged else []
    return "\n".join([
        "*filter", ":POOL-LIST - [0:0]", ":DOCKER-USER - [0:0]", "-F OUTPUT",
        "-A POOL-LIST -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT", "-A POOL-LIST -p ipv6-icmp -j ACCEPT",
        *note, "-A POOL-LIST -j REJECT", "-A OUTPUT -o lo -j ACCEPT", "-A OUTPUT -j POOL-LIST",
        "-A DOCKER-USER -o docker0 -j RETURN", "-A DOCKER-USER -o br-+ -j RETURN", "-A DOCKER-USER -j POOL-LIST", "COMMIT", ""])


def names(bridge, *, logged=True):
    """No cache: only an answer that comes from the site's name server puts an address into its set or keeps it there."""
    return "\n".join([
        "no-resolv", "no-hosts", f"server={lab.OTHER}", "bind-dynamic", "listen-address=127.0.0.1", f"listen-address={bridge}",
        "cache-size=0", f"max-ttl={LONGEST}", "filter-AAAA", *(["log-queries", f"log-facility={LOG}"] if logged else []),
        f"ipset=/{'/'.join(LISTED)}/{SET}", ""])


def bridge():
    row, = json.loads(lab.inside("poolhost", "ip", "-json", "-4", "address", "show", "docker0"))
    return row["addr_info"][0]["local"]


def possible():
    """Before the long build: does this kernel have such sets, does the name server fill them, does the host's resolver ask it?"""
    # As in the job itself.
    os.umask(0o077)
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
        # The hosted machine's own way to its resolver is another network's. Only this lab needs these lines.
        for unit in ("pool-firewall", "pool-names", "pool-network"):
            folder = UNITS / f"{unit}.service.d"
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "lab.conf").write_text("[Service]\nNetworkNamespacePath=/run/netns/poolhost\n")
        address = bridge()
        # Ubuntu's own resolver answers the host's programs and asks the new name server. It keeps no answer from this machine.
        lab.move_resolver(HOST, RESOLVED)
        RULES.write_text(rules())
        RULES_SIX.write_text(rules_six())
        NAMES.write_text(names(address))
        assert f"hash:ip timeout {KEPT}" in FIREWALL_UNIT
        (UNITS / "pool-firewall.service").write_text(FIREWALL_UNIT)
        (UNITS / "pool-names.service").write_text(NAMES_UNIT)
        folder = UNITS / "docker.service.d"
        folder.mkdir(exist_ok=True)
        (folder / "pool-firewall.conf").write_text(DOCKER_UNIT)
        # In place of what a machine does by itself: the network comes after network-pre.target.
        (UNITS / "pool-network.service").write_text(
            "[Unit]\nAfter=network-pre.target\nBefore=network.target\n[Service]\nType=oneshot\nRemainAfterExit=yes\n"
            "ExecStart=/usr/sbin/ip link set up0 up\n"
            f"ExecStart=/usr/sbin/ip route replace default via {lab.ROUTER}\n")
        (UNITS / "pool-boot.target").write_text(
            "[Unit]\nWants=systemd-resolved.service pool-firewall.service pool-network.service pool-names.service docker.service "
            "managed-pool-reader.service\n")
        daemon = Path("/etc/docker/daemon.json")
        daemon.write_text(json.dumps({**json.loads(daemon.read_text()), "dns": [address]}))
        lab.run("systemctl", "daemon-reload")
        lab.run("systemctl", "enable", "pool-firewall.service", "pool-names.service")
        lab.run("systemctl", "restart", "docker.service")
        lab.wait(lambda: lab.fetch("ipify") == "200", 40, "The host finds no listed name")
        assert all(self.up(unit) for unit in ("pool-firewall", "pool-names", "docker"))
        print("The firewall follows names. Docker started its two units first, and containers ask the host")

    @staticmethod
    def process(unit):
        return int(lab.run("systemctl", "show", "--property", "MainPID", "--value", unit + ".service"))

    @staticmethod
    def up(unit):
        return subprocess.run(["systemctl", "is-active", "--quiet", unit + ".service"], check=False).returncode == 0

    def power_off(self):
        """The part of a power cut that belongs to this firewall. Sets live in memory only, like the rules."""
        lab.run("systemctl", "kill", "--signal", "KILL", "pool-names.service")
        lab.run("systemctl", "stop", "pool-names.service", "pool-firewall.service", "pool-network.service", "systemd-resolved.service",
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


def printed(bridge_address="<address of docker0>"):
    """The files for a site, without this lab's notes."""
    return {str(RULES): rules(logged=False), str(RULES_SIX): rules_six(logged=False), str(NAMES): names(bridge_address, logged=False),
            str(UNITS / "pool-firewall.service"): FIREWALL_UNIT, str(UNITS / "pool-names.service"): NAMES_UNIT,
            str(UNITS / "docker.service.d/pool-firewall.conf"): DOCKER_UNIT, str(HOST): RESOLVED,
            "/etc/docker/daemon.json": json.dumps({"dns": [bridge_address]}) + "\n"}


def settled(condition, seconds):
    """Seconds until something holds, or None."""
    began = time.monotonic()
    while time.monotonic() - began < seconds:
        if condition():
            return round(time.monotonic() - began, 1)
        time.sleep(0.5)
    return None
