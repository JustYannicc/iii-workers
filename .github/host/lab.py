"""Two made-up machines on one network, inside one disposable hosted machine: the pool's host and everything else.

The pool's host is a network namespace that Docker, the supervisor and the outside reader run in, so its firewall can
be closed completely while the hosted machine's own agent keeps its connection.
"""
from collections import Counter
from contextlib import contextmanager
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
from threading import Lock
import time

HERE = Path(__file__).resolve().parent
LAB = Path("/opt/pool-lab")
NETWORK, HOST, OTHER, ROUTER = "198.51.100.", "198.51.100.1", "198.51.100.2", "198.51.100.254"
# The host's resolver asks from an address of its own, so its questions and those of the containers stay apart.
RESOLVER = "198.51.100.3"
NAMESPACES = {"poolhost": HOST, "lab": OTHER}
# The list a site opens, each entry behind an address of its own.
ENTRIES = {
    "database": ("db.example.org", 10, "tcp", 5432),
    "1password": ("made-up.1password.com", 11, "tcp", 443),
    "sign-in": ("login.example.org", 12, "tcp", 443),
    "ipify": ("api.ipify.org", 13, "tcp", 443),
    "registry": ("registry.example.org", 14, "tcp", 443),
    "slack": ("slack.com", 15, "tcp", 443),
    "webhook": ("hooks.example.org", 16, "tcp", 443),
    "heartbeat": ("beat.example.org", 17, "tcp", 443),
    "dns": (None, 2, "udp", 53),
    "dns-tcp": (None, 2, "tcp", 53),
    "time": (None, 2, "udp", 123),
}
NAMES = {row[0] for row in ENTRIES.values() if row[0]}
SIX = "2001:db8:77::"
# The public address the guide's own check asks for. Here the second machine answers for it.
PUBLIC_SIX = "2606:4700:4700::1111"
# Where some of them move to while the pool runs.
MOVED = {"ipify": 43, "webhook": 46}
# Reached only through an office, never straight from the host.
# The second machine answers for them too, so nothing here can ever reach the real ones.
PROVIDERS = {"platform.claude.com": 21, "api.anthropic.com": 22, "auth.openai.com": 23, "chatgpt.com": 24}
# Where the network program would send its own logs. The guide's list leaves it out.
LOG_SERVICE, LOG_NETWORK = "log.tailscale.com", ipaddress.ip_network("199.165.136.0/24")
KERNEL = LAB / "kernel.log"
LINE = re.compile(r"LAB (?P<verdict>ok|no|cut|six) (?P<entry>[0-9a-z-]*) ?IN=(?P<inside>\S*) OUT=(?P<outside>\S*) .*?"
                  r"SRC=(?P<source>\S+) DST=(?P<target>\S+) .*?PROTO=(?P<protocol>\S+)(?: SPT=(?P<from>\d+) DPT=(?P<port>\d+))?"
                  r"(?:.*? UID=(?P<uid>\d+))?")


RESOLVE = ("dnsmasq", "--conf-file=/dev/null", "--no-resolv", "--no-hosts", "--bind-interfaces", "--cache-size=0", "--log-queries",
           "--user=root", "--keep-in-foreground")


def address(entry):
    return NETWORK + str(ENTRIES[entry][1])


def run(*args, **options):
    result = subprocess.run([str(arg) for arg in args], capture_output=True, text=True, check=False, **options)
    if result.returncode:
        # Commands of the lab only. None of them handles a secret.
        print("Lab command failed:", *[str(arg) for arg in args][:9], result.stderr.strip()[-300:], flush=True)
        result.check_returncode()
    return result.stdout.strip()


def enter(name, *command):
    return ["nsenter", f"--net=/run/netns/{name}", *map(str, command)]


def inside(name, *command, **options):
    return run(*enter(name, *command), **options)


def background(name, *command):
    return subprocess.Popen(enter(name, *command), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True)


def certificate(path, *names):
    """One certificate of the made-up authority."""
    ca = LAB / "ca"
    ext = path.with_suffix(".ext")
    ext.write_text("subjectAltName=" + ",".join("DNS:" + name for name in names) + "\nextendedKeyUsage=serverAuth\n")
    run("openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
        "-subj", "/CN=MadeUpService", "-keyout", path.with_suffix(".key"), "-out", path.with_suffix(".csr"))
    run("openssl", "x509", "-req", "-sha256", "-in", path.with_suffix(".csr"), "-CA", ca / "ca.crt", "-CAkey", ca / "ca.key",
        "-CAcreateserial", "-days", "2", "-extfile", ext, "-out", path.with_suffix(".crt"))


def wire():
    for name in NAMESPACES:
        run("ip", "netns", "add", name)
    run("ip", "link", "add", "lan0", "type", "bridge")
    run("ip", "address", "add", ROUTER + "/24", "dev", "lan0")
    run("ip", "link", "set", "lan0", "up")
    for number, (name, own) in enumerate(NAMESPACES.items()):
        run("ip", "link", "add", f"lan-{number}", "type", "veth", "peer", "name", "up0", "netns", name)
        run("ip", "link", "set", f"lan-{number}", "master", "lan0", "up")
        inside(name, "ip", "link", "set", "lo", "up")
        inside(name, "ip", "address", "add", own + "/24", "dev", "up0")
        inside(name, "ip", "link", "set", "up0", "up")
        inside(name, "ip", "route", "add", "default", "via", ROUTER)
    for last in (*PROVIDERS.values(), *MOVED.values()):
        inside("lab", "ip", "address", "add", f"{NETWORK}{last}/24", "dev", "up0")
    inside("poolhost", "ip", "address", "add", RESOLVER + "/24", "dev", "up0")
    for _, last, _, _ in ENTRIES.values():
        if last != 2:
            inside("lab", "ip", "address", "add", f"{NETWORK}{last}/24", "dev", "up0")
    # The way to the internet, for building and so that a blocked attempt is blocked by the firewall and nothing else.
    run("sysctl", "-w", "net.ipv4.ip_forward=1")
    run("iptables", "-t", "nat", "-I", "POSTROUTING", "-s", NETWORK + "0/24", "!", "-d", NETWORK + "0/24", "-j", "MASQUERADE")
    run("iptables", "-I", "FORWARD", "-i", "lan0", "-j", "ACCEPT")
    run("iptables", "-I", "FORWARD", "-o", "lan0", "-j", "ACCEPT")


def hosted_resolvers():
    """The hosted machine's own name servers, read before the lab changes who answers here."""
    kept = LAB / "hosted-resolvers"
    if not kept.exists():
        kept.write_text("\n".join(line.split()[1] for line in Path("/run/systemd/resolve/resolv.conf").read_text().splitlines()
                                  if line.startswith("nameserver") and ":" not in line))
    return kept.read_text().split()


# Many services' names only lead on to another name, which is on nobody's list.
ALIAS = "edge.cdn.example.net"


# What one job's name server knows besides.
MORE_NAMES = []


def answer_names(*, six=False, moved=None, keep=0, alias=None):
    """The second machine's name server. A moved name gets another address. An answer may be kept for so many seconds. With six every made-up name also has an IPv6 address, where nobody answers. The name given as alias leads to its address by way of another name."""
    upstream = hosted_resolvers()
    assert upstream, "The hosted machine names no resolver"
    pid = LAB / "names.pid"
    if pid.exists():
        os.kill(int(pid.read_text()), signal.SIGTERM)
        wait(lambda: not pid.exists(), 10, "The name server did not end")
    background("lab", *RESOLVE, f"--pid-file={pid}", "--listen-address=" + OTHER, *("--server=" + ip for ip in upstream),
               f"--log-facility={LAB}/names.log",
               *(f"--address=/{name}/{NETWORK}{(moved or {}).get(name, last)}" for name, last, _, _ in ENTRIES.values() if name and name != alias),
               *(option for name, last, _, _ in ENTRIES.values() if alias and name == alias for option in (
                   f"--cname={name},{ALIAS}", f"--host-record={ALIAS},{NETWORK}{(moved or {}).get(name, last)}", f"--local=/{ALIAS}/{name}/")),
               *(f"--address=/{name}/{NETWORK}{(moved or {}).get(name, last)}" for name, last in PROVIDERS.items()),
               *MORE_NAMES,
               # A real answer may be kept for long.
               f"--local-ttl={keep}",
               # A name with an IPv4 address only would be passed on for its IPv6 address, and the real one would come back.
               *(() if six else ("--filter-AAAA",)),
               *(f"--address=/{name}/{SIX}{last}" for name, last, _, _ in ENTRIES.values() if name and six),
               *(f"--address=/{name}/{SIX}{last}" for name, last in PROVIDERS.items() if six))
    wait(pid.exists, 10, "The name server did not start")


def names():
    """The second machine answers names. The host's own resolver only passes them on, as Ubuntu's does."""
    answer_names()
    background("poolhost", *RESOLVE, f"--pid-file={LAB}/host-names.pid", "--listen-address=127.0.0.53", f"--server={OTHER}@{RESOLVER}", f"--log-facility={LAB}/host-names.log")


def docker_inside():
    settings = Path("/etc/docker/daemon.json")
    value = json.loads(settings.read_text()) if settings.exists() else {}
    settings.parent.mkdir(exist_ok=True)
    settings.write_text(json.dumps({**value, "dns": [OTHER]}))
    trust = Path("/etc/docker/certs.d") / ENTRIES["registry"][0]
    trust.mkdir(parents=True)
    shutil.copyfile(LAB / "ca/ca.crt", trust / "ca.crt")
    run("systemctl", "stop", "docker.socket", "docker.service", "containerd.service")
    drop_in("docker", "containerd")
    run("systemctl", "start", "containerd.service", "docker.socket", "docker.service")


def move_resolver(settings, text):
    """Ubuntu's own resolver moves to the made-up host. A site has it there already and needs only the settings."""
    upstream = hosted_resolvers()
    folder = Path("/etc/systemd/system/systemd-resolved.service.d")
    folder.mkdir(parents=True, exist_ok=True)
    # It takes the hosted machine's own name servers from here by the number of the interface, and that number is another one's here.
    (folder / "lab.conf").write_text("[Service]\nNetworkNamespacePath=/run/netns/poolhost\nTemporaryFileSystem=/run/systemd/netif:ro\n")
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(text)
    # It reads them as a user of its own, and this job creates files for root alone.
    settings.parent.chmod(0o755)
    settings.chmod(0o644)
    run("systemctl", "daemon-reload")
    run("systemctl", "stop", "systemd-resolved.service")
    subprocess.run(["pkill", "-f", "listen-address=127.0.0.53"], check=False)
    time.sleep(1)
    # The hosted machine's agent keeps a resolver at the address it knows, in the machine's own network.
    subprocess.Popen(["nsenter", "--net=/proc/1/ns/net", "dnsmasq", "--conf-file=/dev/null", "--no-resolv", "--no-hosts",
                      "--bind-interfaces", "--user=root", "--keep-in-foreground", "--pid-file=", "--listen-address=127.0.0.53",
                      *("--server=" + ip for ip in upstream)],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    run("systemctl", "start", "systemd-resolved.service")


def host_resolver():
    """Ubuntu's own resolver answers the containers too, so a name in the host's own list counts for them."""
    row, = json.loads(inside("poolhost", "ip", "-json", "-4", "address", "show", "docker0"))
    bridge = row["addr_info"][0]["local"]
    move_resolver(Path("/etc/systemd/resolved.conf.d/zz-containers.conf"),
                  f"[Resolve]\nDNS=\nDNS={OTHER}\nDomains=~.\nDNSStubListenerExtra={bridge}\n")
    daemon = Path("/etc/docker/daemon.json")
    daemon.write_text(json.dumps({**json.loads(daemon.read_text()), "dns": [bridge]}))
    run("systemctl", "restart", "docker.service")
    wait(lambda: fetch("ipify") == "200", 30, "The host's own resolver does not answer the host")
    print("The host's own resolver answers the host and, at Docker's bridge, the containers")


@contextmanager
def fixed_names(*entries):
    """The names stand in the host's own list with their addresses."""
    hosts = Path("/etc/hosts")
    original = hosts.read_text()
    hosts.write_text(original.rstrip("\n") + "\n" + "".join(f"{address(entry)} {ENTRIES[entry][0]}\n" for entry in entries))
    try:
        yield
    finally:
        hosts.write_text(original)


def container_knows(image, entry):
    """Whether a container on a network of its own, as the pool's, finds the name."""
    run("docker", "network", "create", "probe")
    try:
        return subprocess.run(["docker", "run", "--rm", "--pull", "never", "--network", "probe", "--entrypoint", "getent", image,
                               "hosts", ENTRIES[entry][0]], capture_output=True, timeout=60, check=False).returncode == 0
    finally:
        run("docker", "network", "rm", "probe")


def drop_in(*units):
    for unit in units:
        folder = Path(f"/etc/systemd/system/{unit}.service.d")
        folder.mkdir(parents=True, exist_ok=True)
        # Without the second line the unit would get mounts of its own, and Docker's would stay invisible to containerd.
        (folder / "lab.conf").write_text("[Service]\nNetworkNamespacePath=/run/netns/poolhost\nPrivateMounts=no\n")
    run("systemctl", "daemon-reload")


def up(user):
    """As root, before anything uses Docker."""
    LAB.mkdir(mode=0o755)
    ca = LAB / "ca"
    ca.mkdir(mode=0o755)
    run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
        "-subj", "/CN=DisposableCA", "-keyout", ca / "ca.key", "-out", ca / "ca.crt")
    shutil.chown(ca / "ca.key", user)
    # What the outside reader trusts. Node looks at neither this nor the system's list.
    shutil.copyfile(ca / "ca.crt", "/usr/local/share/ca-certificates/pool-lab.crt")
    run("update-ca-certificates")
    certificate(LAB / "services", *NAMES)
    wire()
    names()
    shutil.copyfile(HERE / "services.mjs", LAB / "services.mjs")
    background("lab", shutil.which("node"), LAB / "services.mjs", LAB / "services.crt", LAB / "services.key",
               LAB / "services.log", *(f"{entry}={address(entry)}" for entry in
                                       ("1password", "ipify", "slack", "webhook", "heartbeat")),
               *(f"{entry}={NETWORK}{last}" for entry, last in MOVED.items()),
               *(f"provider={NETWORK}{last}" for last in PROVIDERS.values()))
    docker_inside()
    run("modprobe", "nf_log_syslog")
    run("sysctl", "-w", "net.netfilter.nf_log_all_netns=1")
    with KERNEL.open("w") as output:
        subprocess.Popen(["journalctl", "--dmesg", "--follow", "--output", "cat", "--lines", "0"], stdin=subprocess.DEVNULL,
                         stdout=output, stderr=subprocess.DEVNULL, start_new_session=True)
    print("Two machines are up:", ", ".join(f"{name} {own}" for name, own in NAMESPACES.items()))


def authority(folder):
    """The builder uses the lab's authority, so that both machines trust the same one."""
    for name in ("ca.crt", "ca.key"):
        shutil.copyfile(LAB / "ca" / name, folder / name)


def registry(binary):
    """The release's images come from a registry behind its listed name, with TLS."""
    config = LAB / "registry.yml"
    config.write_text(
        f"version: 0.1\nlog:\n  level: error\nstorage:\n  filesystem:\n    rootdirectory: {LAB}/registry\nhttp:\n"
        f"  addr: {address('registry')}:443\n  tls:\n    certificate: {LAB}/services.crt\n    key: {LAB}/services.key\n")
    background("lab", "env", "OTEL_TRACES_EXPORTER=none", binary, "serve", config)
    wait(lambda: fetch("registry", "/v2/") == "200", 20, "The registry did not answer")


def fetch(entry, path="/"):
    """The status a request from the pool's host gets, or 000."""
    return subprocess.run(enter("poolhost", "curl", "--silent", "--output", "/dev/null", "--write-out", "%{http_code}",
                                "--connect-timeout", "4", "--max-time", "6", "--cacert", LAB / "ca/ca.crt",
                                f"https://{ENTRIES[entry][0]}{path}"),
                          capture_output=True, text=True, check=False).stdout


def wait(condition, seconds, message):
    end = time.monotonic() + seconds
    while not (found := condition()):
        assert time.monotonic() < end, message
        time.sleep(0.5)
    return found


class Firewall:
    """The guide's list and nothing else, for the host itself and for what Docker forwards."""

    current = None

    def __init__(self):
        self.cut = []
        Firewall.current = self

    @staticmethod
    def reset():
        """Every entry is open again, whatever a failed check left behind."""
        Firewall.current.give()

    def rule(self, *args):
        inside("poolhost", "iptables", "--wait", *args)

    def close(self):
        """Rules as a network lead would write them. Repeating this after a restart gives the same rules."""
        for chain in ("LIST", "DOCKER-USER"):
            if subprocess.run(enter("poolhost", "iptables", "--wait", "-N", chain), capture_output=True).returncode:
                self.rule("-F", chain)
        self.rule("-F", "OUTPUT")
        log = ("-j", "LOG", "--log-uid", "--log-prefix")
        self.rule("-A", "LIST", "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "ACCEPT")
        for entry, (_, _, protocol, port) in ENTRIES.items():
            where = ("-d", address(entry), "-p", protocol, "--dport", str(port))
            self.rule("-A", "LIST", *where, *log, f"LAB ok {entry} ")
            self.rule("-A", "LIST", *where, "-j", "ACCEPT")
        self.rule("-A", "LIST", *log, "LAB no ")
        self.rule("-A", "LIST", "-j", "DROP")
        # The host's own loopback, and the way from the host into its own containers.
        for name in ("lo", "docker0", "br-+"):
            self.rule("-A", "OUTPUT", "-o", name, "-j", "ACCEPT")
        self.rule("-A", "OUTPUT", "-j", "LIST")
        # Docker calls this chain for everything it forwards. What goes into a container is Docker's own business.
        for name in ("docker0", "br-+"):
            self.rule("-A", "DOCKER-USER", "-o", name, "-j", "RETURN")
        self.rule("-A", "DOCKER-USER", "-j", "LIST")

    def close_incoming(self):
        """Nothing may start a connection to the host. No way for members or for provisioning exists in this lab."""
        new = ("-i", "up0", "-m", "conntrack", "--ctstate", "NEW")
        self.rule("-A", "INPUT", *new, "-j", "DROP")
        self.rule("-I", "DOCKER-USER", *new, "-j", "DROP")

    def take(self, entry):
        """One entry is missing. Connections that are already open die too, as they would never have existed."""
        for part in (entry, entry + "-tcp"):
            if part in ENTRIES:
                self._take(part)

    def _take(self, entry):
        _, _, protocol, port = ENTRIES[entry]
        where = ("-d", address(entry), "-p", protocol, "--dport", str(port))
        self.rule("-I", "LIST", *where, "-j", "DROP")
        self.rule("-I", "LIST", *where, "-m", "conntrack", "--ctstate", "NEW", "-j", "LOG", "--log-uid",
                  "--log-prefix", f"LAB cut {entry} ")
        self.cut.append((entry, where))

    @contextmanager
    def mistake(self, name):
        """Somebody adds a provider's address to the list."""
        where = ("-d", f"{NETWORK}{PROVIDERS[name]}", "-p", "tcp", "--dport", "443", "-j", "ACCEPT")
        self.rule("-I", "LIST", *where)
        try:
            yield
        finally:
            self.rule("-D", "LIST", *where)

    def one_bridge(self, bridge):
        """The mistake the guide warns of: the list holds for the bridge that is there today, and for no other."""
        self.rule("-D", "DOCKER-USER", "-j", "LIST")
        self.rule("-A", "DOCKER-USER", "-i", bridge, "-j", "LIST")

    def give(self):
        while self.cut:
            entry, where = self.cut.pop()
            self.rule("-D", "LIST", *where, "-m", "conntrack", "--ctstate", "NEW", "-j", "LOG", "--log-uid",
                      "--log-prefix", f"LAB cut {entry} ")
            self.rule("-D", "LIST", *where, "-j", "DROP")

    @contextmanager
    def without(self, entry):
        self.take(entry)
        try:
            yield
        finally:
            self.give()


def six_up():
    """The host gets IPv6 and a way out over it. Its firewall stays as it is: rules for IPv4. New connections are only noted."""
    for name, last in (("poolhost", 1), ("lab", 2)):
        for switch in ("all", "default", "up0"):
            inside(name, "sysctl", "-w", f"net.ipv6.conf.{switch}.disable_ipv6=0")
        inside(name, "ip", "-6", "address", "add", f"{SIX}{last}/64", "dev", "up0", "nodad")
    for _, last, _, _ in ENTRIES.values():
        if last != 2:
            inside("lab", "ip", "-6", "address", "add", f"{SIX}{last}/64", "dev", "up0", "nodad")
    inside("lab", "ip", "-6", "address", "add", PUBLIC_SIX + "/128", "dev", "up0", "nodad")
    inside("poolhost", "ip", "-6", "route", "add", "default", "via", f"{SIX}2")
    for chain in ("OUTPUT", "FORWARD"):
        for protocol in ("tcp", "udp"):
            inside("poolhost", "ip6tables", "--wait", "-I", chain, "-o", "up0", "-p", protocol, "-m", "conntrack", "--ctstate", "NEW",
                   "-j", "LOG", "--log-uid", "--log-prefix", "LAB six ")
    answer_names(six=True)


def six_rule(chain, protocol, verdict):
    """One place for these words, because a rule goes away only by exactly the words it came with."""
    # For TCP a plain REJECT costs the host's programs a second, so the guide refuses it with a reset.
    how = ("--reject-with", "tcp-reset") if (verdict, protocol) == ("REJECT", "tcp") else ()
    return chain, "-o", "up0", "-p", protocol, "-j", verdict, *how


def six_closed(verdict, instead_of=None):
    """What a site would add: nothing leaves over IPv6. DROP swallows it, REJECT refuses it. ICMPv6 stays open."""
    for chain in ("OUTPUT", "FORWARD"):
        for protocol in ("tcp", "udp"):
            inside("poolhost", "ip6tables", "--wait", "-A", *six_rule(chain, protocol, verdict))
            if instead_of:
                inside("poolhost", "ip6tables", "--wait", "-D", *six_rule(chain, protocol, instead_of))


def lines(path):
    return path.read_text(errors="replace").splitlines() if path.exists() else []


class Traffic:
    """What tried to leave the pool's host since the firewall closed, and which names were asked for."""

    def __init__(self, asked=None):
        # Whose log tells the host's own questions from the containers', and how.
        self.asked, self.own = asked or (LAB / "names.log", RESOLVER)
        self.programs, self.roles, self.lock = {}, {}, Lock()
        self.start()

    def start(self):
        # Each attempt keeps the role its address had at the time. Docker gives addresses out again.
        self.seen = []
        self.at = {path: len(lines(path)) for path in (KERNEL, self.asked)}

    def fresh(self, path):
        return lines(path)[self.at[path]:]

    def packets(self):
        return [match.groupdict() for line in self.fresh(KERNEL) if (match := LINE.search(line))]

    def look(self):
        """Name the program behind a blocked attempt while it is still trying."""
        with self.lock:
            self._look()

    def _look(self):
        waiting = {(row["source"], row["target"], row["port"]) for row in self.packets() if row["verdict"] == "no"}
        unnamed = {key for key in waiting if key not in self.programs}
        # A container can go between the two commands. The next look sees the rest.
        ids = subprocess.run(["docker", "ps", "-q"], capture_output=True, text=True, check=False).stdout.split()
        shown = subprocess.run(["docker", "inspect", *ids], capture_output=True, text=True, check=False).stdout if ids else ""
        for row in json.loads(shown or "[]"):
            role = row["Config"]["Labels"].get("com.docker.compose.service", row["Name"].strip("/"))
            for network in row["NetworkSettings"]["Networks"].values():
                if network["IPAddress"]:
                    self.roles[network["IPAddress"]] = role, row["State"]["Pid"]
        for source, target, port in unnamed:
            role, pid = self.roles.get(source, ("host", None))
            command = ["nsenter", "-t", str(pid), "-n"] if pid else enter("poolhost")
            found = subprocess.run([*command, "ss", "-Htunp"], capture_output=True, text=True, check=False).stdout
            for line in found.splitlines():
                if f"{target}:{port}" in line and (match := re.search(r'users:\(\("([^"]+)"', line)):
                    self.programs[source, target, port] = match[1]
        for row in self.packets()[len(self.seen):]:
            self.seen.append((row, self.roles.get(row["source"], ("host",))[0]))

    def lookups(self):
        """Every name asked for, split into the host's own and the containers'."""
        asked = {"host": Counter(), "containers": Counter()}
        for line in self.fresh(self.asked):
            # Python's own test listener asks for the name of the host's address. That is not the pool.
            if (match := re.search(r"query\[[A-Z]+\] (\S+) from (\S+)", line)) and not match[1].endswith(".in-addr.arpa"):
                asked["host" if match[2] == self.own else "containers"][match[1].lower()] += 1
        return asked["host"], asked["containers"]

    def owners(self):
        """Address to name, from the answers given."""
        found = {}
        for line in lines(LAB / "names.log"):
            if match := re.search(r"(?:reply|config) (\S+) is ([0-9.]+)$", line):
                found.setdefault(match[2], match[1])
        return found

    def report(self, title):
        self.look()
        names = self.owners()
        used, blocked, six = Counter(), Counter(), Counter()
        known = {int(ipaddress.ip_address(f"{SIX}{row[1]}")): entry for entry, row in ENTRIES.items() if row[0]}
        for row, role in self.seen:
            if row["verdict"] in ("ok", "cut"):
                # A set says only that it was some listed name. The address says which.
                entry = names.get(row["target"], row["target"]) if row["entry"] == "names" else row["entry"]
                used[entry, role, row["verdict"]] += 1
            elif row["verdict"] == "six":
                target = known.get(int(ipaddress.ip_address(row["target"])), row["target"])
                six[role if ":" not in row["source"] else "host or forwarded", f"user {row['uid']}", target, row["protocol"], row["port"]] += 1
            elif row["verdict"] == "no":
                program = self.programs.get((row["source"], row["target"], row["port"]), f"user {row['uid']}" if row["uid"] else "?")
                blocked[role, program, names.get(row["target"], "no name asked"), row["target"], row["protocol"], row["port"]] += 1
        print("TRAFFIC", title)
        for (entry, role, verdict), count in sorted(used.items()):
            print("  LISTED", entry, "from", role, "new connections" if verdict == "ok" else "while taken away", count)
        print("  UNUSED", sorted(set(ENTRIES) - {key[0] for key in used}))
        for key, count in sorted(blocked.items(), key=str):
            print("  BLOCKED from {} program {} to {} {} {} port {}".format(*key), "attempts", count)
        for key, count in sorted(six.items(), key=str):
            print("  IPV6 from {} {} to {} {} port {}".format(*key), "new connections", count)
        host, containers = self.lookups()
        for owner, counts in (("host", host), ("containers", containers)):
            for name, count in sorted(counts.items()):
                print("  NAME", owner, name, count, "" if name in NAMES else "NOT ON THE LIST")
        # The network program's own log service is not on the list, and the pool should never want it.
        wanted = sum(counts[LOG_SERVICE] for counts in (host, containers))
        sent = sum(ipaddress.ip_address(row["target"]) in LOG_NETWORK for row in self.packets() if ":" not in row["target"])
        print("  LOG SERVICE asked for by name", wanted, "times, packets to its network", sent)
        straight = [name for name in PROVIDERS if host[name] or containers[name]]
        print("  PROVIDERS asked for by name", straight or "none")
        return blocked, [name for name in {*host, *containers} if name not in NAMES]


def check():
    """The lab itself. Runs before the long build, so a hosted machine that cannot do this is known in a minute."""
    wall, traffic = Firewall(), None
    image = "busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028"
    curl = ("curl", "--silent", "--output", "/dev/null", "--connect-timeout", "4", "--max-time", "6")
    inside("poolhost", *curl, "https://github.com")
    assert fetch("ipify") == "200", "A made-up service does not answer behind its name"
    if subprocess.run(["docker", "pull", image], capture_output=True, check=False).returncode:
        time.sleep(15)
        run("docker", "pull", image)
    container = ("docker", "run", "--rm", image)
    run(*container, "nc", "-z", "-w", "3", ENTRIES["ipify"][0], "443")
    assert "docker0" in inside("poolhost", "ip", "-brief", "link"), "Docker does not live on the pool's host"
    wall.close()
    traffic = Traffic()
    assert fetch("ipify") == "200" and fetch("webhook") == "200"
    run(*container, "nc", "-z", "-w", "3", ENTRIES["webhook"][0], "443")
    assert subprocess.run(enter("poolhost", *curl, "https://github.com"), capture_output=True).returncode
    assert subprocess.run([*container, "nc", "-z", "-w", "3", "1.1.1.1", "443"], capture_output=True).returncode
    with wall.without("ipify"):
        assert fetch("ipify") == "000"
    assert fetch("ipify") == "200"
    time.sleep(2)
    rows = traffic.packets()
    assert any(row["verdict"] == "no" and row["target"] == "1.1.1.1" and row["outside"] == "up0" and row["inside"] for row in rows)
    assert any(row["verdict"] == "no" and not row["inside"] and row["port"] == "443" for row in rows)
    assert any(row["verdict"] == "cut" and row["entry"] == "ipify" for row in rows)
    assert "github.com" in traffic.lookups()[0] and ENTRIES["webhook"][0] in traffic.lookups()[1]
    traffic.report("of the lab's own check")
    # Open again for the build.
    for chain in ("OUTPUT", "DOCKER-USER"):
        wall.rule("-F", chain)
    run("docker", "image", "rm", "--force", image)
    print("The closed firewall blocks and records, on the host and for containers. Open again for the build.")


@contextmanager
def images(work, pins, *, offline_backend=False):
    """In place of the rehearsal's registry container: the same program on the second machine, under a listed name."""
    import build
    assert not build.run("docker", "ps", "-aq"), "expected a fresh disposable daemon"
    ident = build.run("docker", "create", build.DISTRIBUTION)
    build.run("docker", "cp", ident + ":/bin/registry", work / "registry")
    build.run("docker", "rm", "--volumes", ident)
    build.run("sudo", "-n", sys.executable, "-IBS", HERE / "lab.py", "registry", work / "registry")
    config = work / "buildkitd.toml"
    config.write_text(f'[registry."{build.REGISTRY}"]\n  ca = ["{LAB}/ca/ca.crt"]\n')
    build.run("docker", "buildx", "create", "--driver", "docker-container", "--name", "proof",
              "--driver-opt", "network=host", "--driver-opt", "image=" + build.BUILDKIT, "--buildkitd-config", config, "--use")
    try:
        build.run("docker", "buildx", "inspect", "--bootstrap")
        build.build(work, pins, offline_backend=offline_backend)
    finally:
        build.run("docker", "buildx", "rm", "proof")
    yield
    assert not build.run("docker", "ps", "-aq"), "A container was left behind"


if __name__ == "__main__":
    assert os.environ.get("RUNNER_ENVIRONMENT", "github-hosted") == "github-hosted" and os.geteuid() == 0
    action, *rest = sys.argv[1:]
    if action == "sets":
        sys.path.insert(0, str(HERE))
        import follow
        follow.possible()
    else:
        {"up": up, "check": check, "registry": registry}[action](*rest)
