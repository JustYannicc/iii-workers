"""A pool on a host that lets out the guide's list and nothing else: start, serve, be replaced, raise alarms, crash, return."""
from contextlib import contextmanager
import ipaddress
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
from threading import Event, Thread
import time
import uuid

import console_browser
import database
import everything
import fixtures
import guide
import inside_calls
import inside_provisioning
import lab
import observe
import replacements
import routes
import sampling
from build import run
from cases import case, finish, wait_ready
from pool import IDS, TASKS, Pool, reader, shell, spoken, test_message

PORTS = (18317, 18372, 18375, 3113)
# What only the pool's own services may reach, on the address Docker gives the engine.
WITHIN = (8317, 39869, 39871, 39872, 39874, 39875)
BOOT = Path("/proc/sys/kernel/random/boot_id")


@contextmanager
def watching(traffic):
    """Name the program behind every blocked attempt while it still tries."""
    done = Event()

    def loop():
        while not done.wait(1.5):
            try:
                traffic.look()
            except (OSError, ValueError, subprocess.SubprocessError):
                continue

    thread = Thread(target=loop, daemon=True)
    thread.start()
    try:
        yield
    finally:
        done.set()
        thread.join(timeout=10)


@contextmanager
def site(work, install, node_trust, host, wall, traffic):
    """Everything around the pool that the guide has a site prepare, with the firewall closed from the first step."""
    TASKS.mkdir(mode=0o700)
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    with database.provision(host, candidate.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        pool = Pool(host, candidate.directory)
        try:
            yield pool, candidate, cluster
        finally:
            if sys.exception():
                # What tried to leave is a result even when the job ends here.
                traffic.report("until the job stopped")
                pool.ended()
            lab.Firewall.reset()
            console_browser.remove()
            pool.settle()
            subprocess.run(["systemctl", "disable", "--now", "managed-pool-reader"], capture_output=True, check=False)


def first(pool):
    """The very first start, then the declaration that later starts need."""
    pool.begin("--snapshot-only")
    pool.project, pool.token = wait_ready(pool.child, pool.task, pool.log)
    lines = pool.log.read_text().splitlines()
    wanted = ["Managed task project " + pool.project, "New engine directory. Created its trace settings.",
              "Private inputs, socket declarations and audit table verified.",
              "Sampling off: snapshot-only mode. Draft and review inventory before replacement.",
              f"Managed pool ready at generation {pool.token}. Gateway supervised separately."]
    places = [lines.index(line) if line in lines else None for line in wanted]
    print("The five lines the guide expects, in order:", None not in places and places == sorted(places), places)
    sampling.bootstrap(pool.host, pool.release, pool.project, pool.task, observe.processes(pool.project)["pools"]["Id"])
    pool.open()
    # People and groups come in at the published port, as from the site's own directory.
    inside_provisioning.Connector(pool.host).populate()
    pool.ids()


def second_machine(command):
    result = subprocess.run(lab.enter("lab", "bash", "-c", command), capture_output=True, text=True, timeout=60, check=False)
    return result.stdout.split("\n")[:-1]


def on_the_host(port):
    return subprocess.run(["nc", "-z", "-w", "3", "127.0.0.1", str(port)], check=False).returncode == 0


def closed_ports(pool, when):
    """The guide's command from another machine on the same network, while everything runs."""
    assert guide.PORTS.count("<pool host>") == 1
    if not on_the_host(3113):
        shell(guide.CONSOLE, name="console", timeout=180)
    for port in PORTS[:-1]:
        lab.wait(lambda port=port: on_the_host(port), 60, f"{port} does not run on the host")
    if not on_the_host(PORTS[-1]):
        print("The console does not run on the host, so a closed port proves nothing for it")
    answer = second_machine(guide.PORTS.replace("<pool host>", lab.HOST))
    print("From the second machine,", when, answer)
    assert answer == [f"{port} closed" for port in PORTS]


def control_listener():
    """The same command does say when a port is open."""
    with subprocess.Popen(["python3", "-IBSm", "http.server", "--bind", lab.HOST, "18999"], cwd="/var/empty" if Path("/var/empty").is_dir() else "/mnt",
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as server:
        try:
            time.sleep(2)
            loop = guide.PORTS.replace("<pool host>", lab.HOST).replace("18317 18372 18375 3113", "18999")
            answer = second_machine(loop)
        finally:
            server.terminate()
    print("The same command on a port that is open", answer)
    assert answer == ["18999 IS OPEN"]


def around_the_host(pool):
    """A machine on the same network that sends traffic for the engine's own address to the pool's host."""
    engine = observe.processes(pool.project)["engine"]
    row = next(row for row in engine["NetworkSettings"]["Networks"].values() if row["IPAddress"])
    network = str(ipaddress.ip_interface(f"{row['IPAddress']}/{row['IPPrefixLen']}").network)
    lab.inside("lab", "ip", "route", "add", network, "via", lab.HOST)
    try:
        found = {port: subprocess.run(lab.enter("lab", "nc", "-z", "-w", "2", row["IPAddress"], str(port))).returncode == 0 for port in WITHIN}
    finally:
        lab.inside("lab", "ip", "route", "del", network, "via", lab.HOST)
    print("The engine's own address from the second machine, open ports", [port for port, up in found.items() if up])
    assert not any(found.values())


def replaced(pool, cluster, mail):
    replaced_quietly(pool, cluster)
    mail.wait("recovered", seconds=60)


def replaced_quietly(pool, cluster):
    """The writer loses its lease. The supervisor puts a new pool in its place by itself."""
    before = json.loads(replacements.CONTROL.read_bytes())["launchOrdinal"]
    with replacements.reject_renewal(cluster, pool.token):
        lab.wait(lambda: json.loads(replacements.CONTROL.read_bytes())["launchOrdinal"] == before + 1, 200, "No replacement began")
    ready = pool.live() / "ready"
    lab.wait(lambda: ready.is_file() and ready.read_text().strip(), 260, "The replacement did not get ready")
    pool.token = int(ready.read_text())
    pool.project = json.loads(replacements.CONTROL.read_bytes())["project"]
    print("Replaced by itself. Generation", pool.token)


def turn_again(pool, cluster, seconds=60):
    """A person signs in and gets an answer. Gateway may still be on its way after a start."""
    end = time.monotonic() + seconds
    while True:
        try:
            return inside_calls.exercise(pool.host, cluster)
        except (AssertionError, OSError, subprocess.SubprocessError):
            if time.monotonic() >= end:
                raise
            time.sleep(3)


def populated(group):
    try:
        return "populated 1" in (group / "cgroup.events").read_text()
    except OSError:
        # Gone together with its last process.
        return False


def power_cut(pool):
    """As near to a reboot as this machine allows. Nothing gets a chance to end well."""
    rows = json.loads(run("docker", "inspect", *run("docker", "ps", "-q").split()))
    # Every process of a container, however deep, is in its control group, and the kernel ends such a group at once.
    groups = [Path("/sys/fs/cgroup" + Path(f"/proc/{row['State']['Pid']}/cgroup").read_text().strip().split("::")[1]) for row in rows]
    assert groups and all((group / "cgroup.kill").exists() for group in groups)
    supervisor = int(pool.ids()["supervisor"])
    units = ("managed-pool-reader.service", "docker.service", "containerd.service")
    for pid in (supervisor, pool.child.pid):
        os.kill(pid, signal.SIGKILL)
    for unit in units:
        lab.run("systemctl", "kill", "--signal", "KILL", unit)
    lab.run("systemctl", "stop", "docker.socket", *units)
    for group in groups:
        if populated(group):
            (group / "cgroup.kill").write_text("1")
    subprocess.run(["pkill", "-KILL", "-f", "containerd-shim|docker-proxy"], check=False)
    pool.child.wait(timeout=10)
    lab.wait(lambda: not any(map(populated, groups)), 20, "A container's process survived")
    # What lives in memory only: mounts, /run, interfaces and every firewall rule.
    mounts = [line.split()[4] for line in Path("/proc/self/mountinfo").read_text().splitlines()]
    for mount in sorted((m for m in mounts if m.startswith(("/var/lib/docker/", "/run/docker", "/run/containerd"))), reverse=True):
        subprocess.run(["umount", "--lazy", mount], capture_output=True, check=False)
    for path in ("/run/docker", "/run/docker.sock", "/run/docker.pid", "/run/containerd", TASKS):
        subprocess.run(["rm", "-rf", path], check=True)
    for row in json.loads(lab.inside("poolhost", "ip", "-json", "link")):
        if row["ifname"] not in ("lo", "up0"):
            subprocess.run(lab.enter("poolhost", "ip", "link", "delete", row["ifname"]), capture_output=True, check=False)
    for table in ("filter", "nat", "mangle", "raw"):
        for flag in ("-F", "-X"):
            lab.inside("poolhost", "iptables", "--wait", "-t", table, flag)
    for chain in ("INPUT", "FORWARD", "OUTPUT"):
        lab.inside("poolhost", "iptables", "--wait", "-P", chain, "ACCEPT")
    # A new identity of this boot, which is what the outside reader goes by.
    changed = lab.LAB / "boot_id"
    changed.write_text(str(uuid.uuid4()) + "\n")
    changed.chmod(0o444)
    lab.run("mount", "--bind", changed, BOOT)
    print("Every process of the pool and of Docker was killed. Mounts, /run, interfaces and firewall rules are gone")


def comes_back(wall, traffic):
    """What a machine starts by itself: the firewall, Docker and the outside reader. Not the pool."""
    lab.run("systemctl", "start", "containerd.service", "docker.socket", "docker.service")
    left = lab.inside("poolhost", "iptables", "--wait", "-S", "DOCKER-USER").splitlines()
    print("DOCKER-USER after Docker started again holds", len([line for line in left if line.startswith("-A") and "LIST" in line]),
          "of the site's rules")
    wall.close()
    wall.close_incoming()
    traffic.start()
    lab.run("systemctl", "start", "managed-pool-reader.service")
    rows = run("docker", "ps", "-a", "--format", '{{.Label "com.docker.compose.service"}} {{.State}}').splitlines()
    print("Containers after Docker started again", sorted(rows))


def route_program(images, traffic):
    """Which names and addresses the packaged network program itself asks for. It has no account, and nothing leaves."""
    script = ("tailscaled --tun=userspace-networking --statedir=/tmp/ts --socket=/tmp/ts.sock >/dev/null 2>&1 & sleep 3; "
              "timeout 45 tailscale --socket=/tmp/ts.sock up --auth-key=made-up --timeout=40s >/dev/null 2>&1; sleep 5")
    subprocess.run(["docker", "run", "--rm", "--name", "network-program", "--pull", "never", "--read-only", "--cap-drop", "ALL",
                    "--security-opt", "no-new-privileges:true", "--user", "10001:10001",
                    "--tmpfs", "/tmp:uid=10001,gid=10001,mode=0700", "--env", "HOME=/tmp", "--entrypoint", "sh",
                    images["engine"], "-c", script], capture_output=True, timeout=120, check=False)
    traffic.report("of the packaged network program alone, without an account")


def made_up_only(engine):
    """Every name of the check leads to the second machine, on the host and in the container. Otherwise nothing is asked."""
    for name in ("api.ipify.org", *lab.PROVIDERS):
        for where, command in (("host", []), ("container", ["docker", "exec", engine])):
            found = {line.split()[0] for line in run(*command, "getent", "ahosts", name).splitlines()}
            elsewhere = [address for address in found if not address.startswith(lab.NETWORK)]
            print("The name", name, "leads on the", where, "to", "made-up machines only" if found and not elsewhere else sorted(found) or "nothing")
            assert found and not elsewhere


def expected_lines(opened=()):
    return ["api.ipify.org OPEN", *(f"{name} {'OPEN' if name in opened else 'closed'}" for name in lab.PROVIDERS)]


def providers_lines(when):
    """The guide's block: five lines from the host, five from the engine's container."""
    began = time.monotonic()
    result = shell(f". {IDS} > /dev/null\n" + guide.PROVIDERS, name="providers", timeout=150)
    lines = result.stdout.splitlines()
    print("The guide's check of the providers,", when, "seconds", round(time.monotonic() - began), "exit", result.returncode)
    for line in lines:
        print("  ", line)
    assert result.returncode == 0 and len(lines) == 10
    return lines[:5], lines[5:]


def providers_check(when, opened=()):
    assert providers_lines(when) == (expected_lines(opened), expected_lines(opened))


def bridge_of(pool):
    """The pool's own network, as Docker names its bridge."""
    network, = observe.processes(pool.project)["engine"]["NetworkSettings"]["Networks"].values()
    return "br-" + network["NetworkID"][:12]


def one_bridge(wall, pool, cluster, mail):
    first = bridge_of(pool)
    try:
        wall.one_bridge(first)
        providers_check("with rules for this one bridge, before a replacement")
        replaced(pool, cluster, mail)
        assert bridge_of(pool) != first, "The replacement kept its network"
        made_up_only(pool.ids()["engine"])
        host, container = providers_lines("with the same rules, after a replacement")
        assert host == expected_lines(), "The host's own rules changed"
        print("Providers a container now reaches directly:", [name for name in lab.PROVIDERS if f"{name} OPEN" in container])
        assert container == expected_lines(tuple(lab.PROVIDERS))
    finally:
        wall.close()
        wall.close_incoming()
    providers_check("with the guide's rules again")


def providers(wall, pool, cluster):
    made_up_only(pool.ids()["engine"])
    providers_check("with the guide's rules")
    with wall.mistake("chatgpt.com"):
        providers_check("with one provider allowed by mistake", ("chatgpt.com",))
    providers_check("with the mistake taken back")
    assert pool.child.poll() is None and int((pool.live() / "ready").read_text()) == pool.token
    turn_again(pool, cluster)
    print("The same pool serves on after the checks")


@contextmanager
def public_six():
    """Somebody answers at the public address, so that the guide's check can also say open."""
    with subprocess.Popen(lab.enter("lab", "python3", "-IBSm", "http.server", "--bind", lab.PUBLIC_SIX, "443"), cwd="/mnt",
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as server:
        try:
            time.sleep(2)
            yield
        finally:
            server.terminate()


def six_check(when, before=None):
    """The guide's block: the host first, then the container."""
    result = shell((before or f". {IDS} > /dev/null\n") + guide.IPV6, name="ipv6", timeout=60)
    lines = result.stdout.splitlines()
    print("The guide's IPv6 check,", when, lines, "exit", result.returncode)
    return lines


def six(pool, cluster, traffic, mail):
    """The list and its rules speak of IPv4. What does a host with IPv6 add?"""
    lab.six_up()
    traffic.start()
    with public_six():
        pool.start()
        turn_again(pool, cluster)
        shell(guide.CONSOLE, name="console", timeout=180)
        before = six_check("with the IPv4 rules alone")
        networks = observe.processes(pool.project)["engine"]["NetworkSettings"]["Networks"].values()
        print("The pool's containers have an IPv6 address:", any(row.get("GlobalIPv6Address") for row in networks))
        print("From the second machine over IPv6", second_machine(guide.PORTS.replace("<pool host>", lab.SIX + "1")))
        # One more minute, so that the heartbeat and a reading fall into it.
        time.sleep(70)
        beats, closed_at = mail.beats(), time.monotonic()
        lab.six_closed("DROP")
        after = six_check("with outgoing IPv6 dropped")
        dropped = test_message(mail, "with IPv6 dropped")
        # Names with both addresses are tried over IPv6 first. Dropped packets must not slow the pool to death.
        time.sleep(90)
        turn_again(pool, cluster)
        assert pool.child.poll() is None and int((pool.live() / "ready").read_text()) == pool.token
        print("The same pool still serves 90 seconds after outgoing IPv6 was closed")
        # One heartbeat is due every minute. The first after the change may have been on its way.
        # The setup's own heartbeat is one of them.
        steady = mail.beats() - beats - 1
        print("Heartbeats of the running reader while IPv6 was dropped", steady, "in seconds", round(time.monotonic() - closed_at))
        lab.six_closed("REJECT", instead_of="DROP")
        rejected = six_check("with outgoing IPv6 refused")
        beats = mail.beats()
        lab.wait(lambda: mail.beats() >= beats + 2, 200, "The outside reader stayed silent with IPv6 refused")
        print("With IPv6 refused at once the running reader's heartbeat arrives")
        refused = test_message(mail, "with IPv6 refused")
        turn_again(pool, cluster)
        assert pool.child.poll() is None and int((pool.live() / "ready").read_text()) == pool.token
        print("The same pool still serves with outgoing IPv6 refused")
    assert len(before) == len(after) == 2, "The block did not give one line for the host and one for the container"
    assert before[0] == "IPv6 IS OPEN" and all(line.startswith("IPv6 closed:") for line in (*after, *rejected))
    assert dropped and steady >= 1, "The outside reader went silent with IPv6 dropped"
    assert refused, "The outside reader went silent with IPv6 refused"
    # The guide reads the words after it: timed out means swallowed, and then the outside reader can go silent.
    assert "timed out" in after[0] and not any("timed out" in line for line in rejected)


def docker_six(image):
    """A site may have turned IPv6 on for every Docker network. The guide's rules in DOCKER-USER are for IPv4. Only written down."""
    settings = Path("/etc/docker/daemon.json")
    original = settings.read_text()
    settings.write_text(json.dumps({**json.loads(original), "default-network-opts": {"bridge": {"com.docker.network.enable_ipv6": "true"}}}))
    try:
        if subprocess.run(["systemctl", "restart", "docker.service"], check=False).returncode:
            print("This Docker does not start with that setting")
            return
        for chain in ("OUTPUT", "FORWARD"):
            lab.inside("poolhost", "ip6tables", "--wait", "-D", chain, "-o", "up0", "-p", "tcp", "-j", "REJECT")
        run("docker", "network", "create", "six")
        ident = run("docker", "run", "--rm", "--detach", "--init", "--pull", "never", "--network", "six", "--entrypoint", "sleep", image, "120")
        try:
            with public_six():
                six_check("with IPv6 turned on in Docker's own settings", f"ENGINE_ID={ident}\n")
        finally:
            run("docker", "rm", "--force", ident)
            run("docker", "network", "rm", "six")
    finally:
        settings.write_text(original)
        subprocess.run(["systemctl", "reset-failed", "docker.service"], check=False)
        lab.run("systemctl", "restart", "docker.service")


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures, found = [], []
    wall = lab.Firewall()
    wall.close()
    traffic = lab.Traffic()
    print("Firewall closed. Docker", run("docker", "version", "--format", "{{.Server.Version}}"), "kernel", os.uname().release)

    def phase(title):
        blocked, names = traffic.report(title)
        found.extend((title, "blocked", key) for key in blocked)
        found.extend((title, "name", name) for name in names)
        traffic.start()

    with watching(traffic), site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
        assert shell(f'cd "{pool.release}"\n' + guide.PULL, name="pull", timeout=300).returncode == 0
        phase("while installing: pull, database, files")
        # Everything below needs these two.
        mail = reader(pool, "private-" + secrets.token_hex(12))
        first(pool)
        pool.stop()
        phase("first start to planned stop")
        mail.names()
        with pool.step(failures, "serves behind the closed firewall"):
            pool.start()
            started = time.time_ns() // 1_000_000
            turn_again(pool, cluster)
            with case(failures, "the console starts behind the closed firewall"):
                result = shell(guide.CONSOLE, name="console", timeout=180)
                print("Console, pulled at its first start:", spoken(result.stdout + result.stderr))
                assert result.returncode == 0
            sampling.verify_history(host, pool.release, pool.task, lambda at: database.check_routes(pool.task, at), since=started)
            proxy = observe.processes(pool.project)["proxy"]
            print("The proxy that holds the sign-ins has network mode", proxy["HostConfig"]["NetworkMode"])
            with case(failures, "closed to a second machine"):
                control_listener()
                closed_ports(pool, "no rule for incoming traffic")
                around_the_host(pool)
            with case(failures, "incoming traffic closed as well"):
                wall.close_incoming()
                closed_ports(pool, "with the firewall closed for incoming traffic")
                turn_again(pool, cluster)
            phase("serving for several minutes, with console and provisioning")
            mail.names()
            with case(failures, "the providers can't be reached directly"):
                providers(wall, pool, cluster)
            traffic.report("of the guide's check of the providers, which asks for them on purpose")
            traffic.start()
            with case(failures, "replaced by itself"):
                replaced(pool, cluster, mail)
                turn_again(pool, cluster)
                closed_ports(pool, "after the replacement")
            phase("replacement and alarm")
            with case(failures, "the providers after a replacement"):
                made_up_only(pool.ids()["engine"])
                providers_check("after an automatic replacement")
            with case(failures, "rules for one bridge only miss the next network"):
                one_bridge(wall, pool, cluster, mail)
            traffic.report("of the guide's checks of the providers around two replacements")
            traffic.start()
        with case(failures, "the packaged network program's own names"):
            route_program(candidate.images, traffic)
            traffic.start()
        with pool.step(failures, "hard stop of the whole host"):
            pool.recover()
            token = pool.token
            mail.checked = len(mail.texts())
            power_cut(pool)
            # A machine takes a while to start. Back within about 15 seconds the outside reader would first say two other things.
            time.sleep(40)
            comes_back(wall, traffic)
            mail.wait("rebooted", seconds=200)
            print("The record says", pool.state(), "and the task directory exists:", pool.task.exists())
            pool.by_hand()
            pool.start()
            assert pool.token > token
            turn_again(pool, cluster, 120)
            closed_ports(pool, "after the hard stop")
            mail.wait("cleared", seconds=330)
            phase("hard stop, back by the guide's steps")
            pool.stop()
        with pool.step(failures, "Slack at its real name"):
            if pool.child.poll() is None:
                pool.stop()
            everything.prepare_slack(host)
            pool.options += " --slack"
            before = len(mail.rows("slack"))
            pool.start()
            lab.wait(lambda: "undelivered" in mail.kinds()[mail.checked:], 330, "Nobody said that Slack gets nothing")
            tried = mail.rows("slack")[before:]
            print("Slack worker reached slack.com's address, times", len(tried), "refused the made-up certificate",
                  sum("handshake" in row for row in tried))
            assert tried
            phase("Slack turned on")
            pool.stop()
        with pool.step(failures, "a host with IPv6"):
            six(pool, cluster, traffic, mail)
            phase("a host with IPv6")
            pool.stop()
        with case(failures, "Docker's own settings turn IPv6 on"):
            docker_six(candidate.images["engine"])
    print("RESULT: everything outside the guide's list")
    for row in found:
        print("  ", *row)
    if not found:
        print("   nothing")
    finish(failures)
