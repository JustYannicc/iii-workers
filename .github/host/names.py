"""The pool behind a firewall that follows names, with everything else closed: start, serve, alarm, a service that moves, a name
server that dies, a cold start of the whole host in the order of its units, and IPv6."""
from contextlib import contextmanager
import os
import re
import secrets
import signal
import subprocess
import sys
import time

import console_browser
import database
import follow
import guide
import inside_calls
import judge
import lab
import locked
import observe
import sampling
from build import run
from cases import case, finish
from pool import reader, shell, test_message
from without import Look, down, serving

HOUR = 3600
# Tailscale's program knows its relays by address and never asks for their names. One made-up relay, one address in the network
# the guide allows as a whole, one in the network of its log service, which the list leaves out, and one right beside the first.
RELAY, RELAY_NAME, RELAYS = f"{lab.NETWORK}47", "derp7-all.tailscale.com", "pool-relays"
# The timer says two minutes, and systemd may take one more.
ROUND = 240
ASKED_BY_THE_TIMER = {f"derp{number}-all.tailscale.com" for number in range(1, 61)}
NETWORKS, BESIDE = ("192.200.0.105", "199.165.136.100"), "192.200.1.105"
# Asks for a closed address without a pause, from before the network is there until somebody stops it.
KNOCK = """
import socket, sys, time
tried, most = 0, int(sys.argv[2]) if len(sys.argv) > 2 else None
while tried != most:
    tried += 1
    try:
        socket.create_connection((sys.argv[1], 443), 0.4).close()
        print("OPEN", flush=True)
    except OSError:
        pass
    print("tried", tried, flush=True)
    time.sleep(0.05)
"""


def reaches(where, address, port=443):
    """Whether a connection to an address, without any name, comes about."""
    ask = f"import socket; socket.create_connection(('{address}', {port}), 3)"
    command = lab.enter("poolhost", "python3", "-IBSc", ask) if where == "host" else ["docker", "exec", where, "python3", "-IBSc", ask]
    return subprocess.run(command, capture_output=True, timeout=30, check=False).returncode == 0


def asked_from():
    """Who asked the host's name server, by address."""
    return {match[1] for line in lab.lines(follow.LOG) if (match := re.search(r"query\[[A-Z]+\] \S+ from (\S+)", line))}


def lookups(pool, images):
    engine = observe.processes(pool.project)["engine"]
    own, = [row["IPAddress"] for row in engine["NetworkSettings"]["Networks"].values() if row["IPAddress"]]
    print("The host's name server was asked by the host", "127.0.0.1" in asked_from(), "and by the pool's own container", own in asked_from())
    assert {"127.0.0.1", own} <= asked_from()
    # A container that wants to ask the site's name server itself gets no answer. The same container gets one from the host.
    answers = {server: subprocess.run(["docker", "run", "--rm", "--pull", "never", "--network", "bridge", "--dns", server, "--entrypoint",
                                       "getent", images["engine"], "ahostsv4", "api.ipify.org"], capture_output=True, timeout=90,
                                      check=False).returncode == 0 for server in (follow.bridge(), lab.OTHER)}
    print("A container gets answers from the host", answers[follow.bridge()], "and from another name server", answers[lab.OTHER])
    assert answers[follow.bridge()] and not answers[lab.OTHER]
    # The site's name server allows an hour here. An answer has to be asked for again long before its address leaves the set.
    kept, = [int(line.split()[1]) for line in lab.inside("poolhost", "dig", "+noall", "+answer", "@127.0.0.1", "api.ipify.org").splitlines()]
    print("An answer may be kept for seconds", kept, "while its address stays for", follow.members(follow.SET)[lab.address("ipify")])
    assert 0 < kept <= follow.LONGEST


def closed_by_address(pool):
    engine = pool.ids()["engine"]
    assert all(reaches(where, lab.address("ipify")) for where in ("host", engine)), "This check cannot say open"
    found = [(where, name) for name, last in lab.PROVIDERS.items() for where in ("host", engine)
             if reaches(where, f"{lab.NETWORK}{last}")]
    print("Providers reached by their address:", [(where if where == "host" else "container", name) for where, name in found] or "none")
    assert not found


def went(traffic, verdict, target):
    """Who made new connections to an address, by the firewall's own notes: the host, a container or both."""
    return {"the host" if row["source"].startswith(lab.NETWORK) else "a container" for row in traffic.packets()
            if row["verdict"] == verdict and row["target"] == target}


def moves(pool, cluster, mail, traffic):
    """The address page and the webhook move. Nobody touches the host. What was allowed before has to go."""
    old = {entry: lab.address(entry) for entry in lab.MOVED}
    new = {entry: f"{lab.NETWORK}{last}" for entry, last in lab.MOVED.items()}
    print("Before the move the set holds", {address: left for address, left in follow.members(follow.SET).items()})
    look = Look(pool, mail, inside_calls.signed_in_key(pool.host))
    # What the terminal said before this step is not part of it.
    pool.news()
    engine, refused, seen = pool.ids()["engine"], [], {}

    def host_has():
        """What the host's programs get for the webhook's name."""
        found = subprocess.run(lab.enter("poolhost", "getent", "ahostsv4", lab.ENTRIES["webhook"][0]), capture_output=True, text=True,
                               check=False).stdout.split()
        return found[0] if found else None

    assert host_has() == old["webhook"]
    # The webhook moves behind an alias as well, as a service does that goes to another company's network.
    lab.answer_names(moved={lab.ENTRIES[entry][0]: last for entry, last in lab.MOVED.items()}, keep=HOUR, alias=lab.ENTRIES["webhook"][0])
    print("The webhook's name is now an alias:", lab.inside("poolhost", "dig", "+short", "@" + lab.OTHER, lab.ENTRIES["webhook"][0]).split())
    moved_at = time.monotonic()

    def watch(now):
        refused.append(not serving(now))
        if "a container" in went(traffic, "ok", new["ipify"]):
            seen.setdefault("a container", round(time.monotonic() - moved_at))
        if host_has() == new["webhook"]:
            seen.setdefault("the host", round(time.monotonic() - moved_at))
        # A whole minute, so that refused requests would show.
        return len(seen) == 2 and time.monotonic() - moved_at > 60

    assert look.through(150, until=watch), "A new address was never used"
    print("Seconds until a container connected to its new address and the host got the new one by name", seen, "requests meanwhile", len(refused),
          "refused", sum(refused), "closings", look.reopened)
    judge.none_refused(sum(refused), len(refused), look.reopened)
    assert test_message(mail, "after the webhook moved")
    lab.wait(lambda: "the host" in went(traffic, "ok", new["webhook"]), 10, "The message did not go to the new address")
    still = [(entry, where == "host") for entry, address in old.items() for where in ("host", engine) if reaches(where, address)]
    print("Old addresses still open", round(time.monotonic() - moved_at), "seconds after the move", still)
    # So the same question can say open, and what it says at the end counts.
    gone = follow.settled(lambda: not set(old.values()) & set(follow.members(follow.SET)), follow.KEPT + follow.LONGEST + 30)
    print("Old addresses left the set after seconds", None if gone is None else round(time.monotonic() - moved_at))
    judge.moved(len(still), gone)
    assert not any(reaches(where, address) for address in old.values() for where in ("host", engine))
    assert pool.child.poll() is None and int((pool.live() / "ready").read_text()) == pool.token
    locked.turn_again(pool, cluster)
    print("The old addresses are closed again, and the same pool serves")


def shared(pool):
    """One address, two names: the listed heartbeat and a provider. Rules know only addresses."""
    where = lab.ENTRIES["heartbeat"][1]
    lab.answer_names(moved={"chatgpt.com": where}, keep=HOUR)
    fetched = lab.fetch("heartbeat")
    assert fetched == "200", "The listed name itself does not answer"
    locked.made_up_only(pool.ids()["engine"])
    locked.providers_check("with a provider's name on the address of a listed one", ("chatgpt.com",))
    lab.answer_names(keep=HOUR)
    locked.providers_check("with that taken back")


@contextmanager
def answering(*addresses):
    """The second machine answers at them. Nothing here reaches Tailscale's real ones."""
    servers, routed = [], [address for address in (*addresses, *follow.OFFICES) if not address.startswith(lab.NETWORK)]
    try:
        for address in addresses:
            lab.inside("lab", "ip", "address", "add", address + "/32", "dev", "up0")
            servers += [lab.background("lab", "python3", "-IBSm", "http.server", "--directory", "/mnt", "--bind", address, port)
                        for port in (443, 80)]
        for address in routed:
            lab.inside("poolhost", "ip", "route", "replace", address + "/32", "via", lab.OTHER)
        time.sleep(2)
        yield
    finally:
        for server in servers:
            server.terminate()
        for name, words in (*(("poolhost", ("route", "del", address + "/32")) for address in routed),
                            *(("lab", ("address", "del", address + "/32", "dev", "up0")) for address in addresses)):
            subprocess.run(lab.enter(name, "ip", *words), capture_output=True, check=False)


def relay_open(engine, when):
    """The relay by its address, from the host and from a container. A provider stays closed whatever the relay does."""
    provider = f"{lab.NETWORK}{lab.PROVIDERS['chatgpt.com']}"
    found = [reaches(where, RELAY) for where in ("host", engine)]
    straight = [reaches(where, provider) for where in ("host", engine)]
    print("The relay by its address", when, "open", found, "a provider open", straight)
    return found, straight


def send(where, address, port):
    """One UDP packet. Only the firewall's notes tell what became of it."""
    code = f"import socket; socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('{address}', {port}))"
    command = lab.enter("poolhost", "python3", "-IBSc", code) if where == "host" else ["docker", "exec", where, "python3", "-IBSc", code]
    # The host's own send can fail at once when a rule drops it.
    subprocess.run(command, capture_output=True, timeout=30, check=False)


def tailscale_lines(pool, cluster, traffic):
    """The guide's rules for Tailscale, without Tailscale's program: who gets where, from the host and from a container."""
    engine = pool.ids()["engine"]
    both = ("host", engine)

    def left():
        return follow.members(RELAYS).get(RELAY, 0)

    with answering(RELAY, *NETWORKS, BESIDE):
        judge.relay(*relay_open(engine, "with its name looked up"), wanted=True)
        for _ in range(2):
            lab.inside("poolhost", "ipset", "flush", RELAYS)
            emptied = time.monotonic()
            before = relay_open(engine, "before its name is looked up")
            # The timer may have filled the set in this very moment. Then once more.
            if not left():
                break
        judge.relay(*before, wanted=False)
        assert not left()
        assert follow.settled(left, ROUND) is not None, "The timer did not look the relays up"
        print("The timer looked it up after seconds", round(time.monotonic() - emptied), "and it stays for", left())
        judge.relay(*relay_open(engine, "after the timer"), wanted=True)
        # The next round starts its time anew.
        lowest = left()
        time.sleep(5)
        assert left() < lowest
        lowest = left()
        assert follow.settled(lambda: left() > lowest, ROUND) is not None, "The timer's next round did not renew the relay"
        print("The next round after seconds", round(time.monotonic() - emptied), "and it stays for", left())
        judge.relay(*relay_open(engine, "after the next round"), wanted=True)
        networks = {(address, port): [reaches(where, address, port) for where in both]
                    for address in (RELAY, *NETWORKS, BESIDE) for port in (443, 80)}
        rule = ("POOL-LIST", "-d", BESIDE, "-j", "ACCEPT")
        lab.inside("poolhost", "iptables", "--wait", "-I", *rule)
        control = [reaches(where, BESIDE, port) for where in both for port in (443, 80)]
        lab.inside("poolhost", "iptables", "--wait", "-D", *rule)
        rule = ("POOL-LIST", "-d", NETWORKS[1], "-j", "ACCEPT")
        lab.inside("poolhost", "iptables", "--wait", "-I", *rule)
        control += [reaches(where, NETWORKS[1], port) for where in both for port in (443, 80)]
        lab.inside("poolhost", "iptables", "--wait", "-D", *rule)
        print("Tailscale's networks", networks, "the closed ones with a rule of their own", control)
        # Somebody answers at all of them, so whatever is closed is closed by the rules.
        closed = {(address, port) for address in (NETWORKS[1], BESIDE) for port in (443, 80)}
        assert all(control) and all(found == [target not in closed] * 2 for target, found in networks.items())
        wanted = {("ok", follow.OFFICES[0], 41641), ("ok", follow.OFFICES[1], 5000), ("ok", BESIDE, 3478), ("no", BESIDE, 3479)}
        for _, address, port in wanted:
            for where in both:
                send(where, address, port)

        def seen():
            return {(row["verdict"], row["target"], int(row["port"]), "host" if row["source"].startswith(lab.NETWORK) else "container")
                    for row in traffic.packets() if row["protocol"] == "UDP" and row["target"] in (BESIDE, *follow.OFFICES)}

        expected = {(*one, where) for one in wanted for where in ("host", "container")}
        follow.settled(lambda: seen() >= expected, 10)
        print("UDP: to the offices, to 3478 anywhere and to another port", sorted(seen()))
        assert seen() == expected
    locked.turn_again(pool, cluster)


def crash(pool, cluster, mail):
    """The name server is killed. Its unit starts it again."""
    look = Look(pool, mail, inside_calls.signed_in_key(pool.host))
    pool.news()
    before = follow.Following.process("pool-names")
    lab.run("systemctl", "kill", "--signal", "KILL", "pool-names.service")
    back = follow.settled(lambda: follow.Following.up("pool-names") and follow.Following.process("pool-names") not in (0, before), 20)
    refused = []
    look.through(45, until=lambda now: refused.append(not serving(now)))
    print("Name server killed. Back by itself after seconds", back, "requests", len(refused), "refused", sum(refused), "closings", look.reopened)
    judge.survived_the_crash(back)
    judge.none_refused(sum(refused), len(refused), look.reopened)
    assert pool.child.poll() is None and int((pool.live() / "ready").read_text()) == pool.token
    locked.turn_again(pool, cluster)


def stopped(pool, cluster, mail):
    """The name server stays away. Written down, not judged. Then the way back."""
    look, before = Look(pool, mail, inside_calls.signed_in_key(pool.host)), len(mail.texts())
    lab.run("systemctl", "stop", "pool-names.service")
    ended = look.through(120, until=down)
    print("Name server stopped for good. The pool", "stopped and needs a person" if ended else "was still there after 120 seconds")
    look.through(40)
    lab.run("systemctl", "start", "pool-names.service")
    if ended:
        # The outside reader tries again every minute. Its message must not fall into the next step.
        late = follow.settled(lambda: len(mail.texts()) > before, 130)
        print("Messages about it", mail.kinds()[before:], "the first one seconds after the name server was back", late)
        pool.by_hand()
        pool.start()
    locked.turn_again(pool, cluster, 120)
    print("Serves again after the name server was started" + (" and the guide's steps by hand" if ended else ""))


@contextmanager
def knocking(image):
    """On the host and in a container that Docker starts by itself, from the first moment on."""
    path = lab.LAB / "knock"
    path.mkdir(exist_ok=True)
    path.chmod(0o777)
    (path / "knock.py").write_text(KNOCK)
    (path / "knock.py").chmod(0o644)
    target = f"{lab.NETWORK}{lab.PROVIDERS['chatgpt.com']}"
    run("docker", "network", "create", "early")
    mount = ("--mount", f"type=bind,source={path},target=/knock")
    # The same knocks at an open address, once from each place, have to say so.
    lab.fetch("ipify")
    script = ("python3", "-IBSu")
    control = [lab.inside("poolhost", *script, path / "knock.py", lab.address("ipify"), 2),
               run("docker", "run", "--rm", "--pull", "never", "--network", "early", *mount, "--entrypoint", "python3", image, "-IBSu",
                   "/knock/knock.py", lab.address("ipify"), "2")]
    print("Knocks at an open address say", [text.split("\n")[0] for text in control])
    assert all(text.count("OPEN") == 2 for text in control)
    # Written by a shell of its own, so that the lines survive the container.
    run("docker", "run", "--detach", "--name", "early", "--init", "--restart", "always", "--pull", "never", "--network", "early",
        *mount, "--entrypoint", "sh", image, "-c",
        f"exec python3 -IBSu /knock/knock.py {target} >> /knock/container.log")
    try:
        with (path / "host.log").open("w") as output:
            yield path, lambda: subprocess.Popen(lab.enter("poolhost", "python3", "-IBSu", path / "knock.py", target), stdout=output,
                                                 stderr=subprocess.DEVNULL)
    finally:
        subprocess.run(["docker", "rm", "--force", "early"], capture_output=True, check=False)
        subprocess.run(["docker", "network", "rm", "early"], capture_output=True, check=False)


def cold_start(wall, pool, cluster, mail, images, traffic):
    """Everything dies. Then the units start in their own order, with somebody knocking at a closed address all the time."""
    token = pool.token
    mail.checked = len(mail.texts())
    with knocking(images["engine"]) as (path, knock):
        locked.power_cut(pool)
        wall.power_off()
        # From here on only what happens after the cut counts.
        traffic.start()
        (path / "container.log").write_text("")
        (path / "container.log").chmod(0o666)
        host = knock()
        try:
            time.sleep(40)
            print("Before the units start: rules in place", wall.standing_quietly(), "sets", lab.inside("poolhost", "ipset", "list", "-n").split())
            lab.run("systemctl", "start", "pool-boot.target")
            lab.wait(lambda: all(follow.Following.up(unit) for unit in ("pool-firewall", "pool-names", "docker", "managed-pool-reader")),
                     90, "A unit did not start")
            order = {unit: int(lab.run("systemctl", "show", "--property", "ActiveEnterTimestampMonotonic", "--value", unit + ".service"))
                     for unit in ("pool-firewall", "pool-network", "pool-names", "docker")}
            print("Order of the units", sorted(order, key=order.get))
            assert sorted(order, key=order.get)[0] == "pool-firewall" and order["pool-names"] < order["docker"]
            lab.wait(lambda: "tried" in (path / "container.log").read_text(), 60, "The early container never knocked")
            time.sleep(20)
        finally:
            host.send_signal(signal.SIGTERM)
            host.wait(timeout=10)
        for where in ("host", "container"):
            lines = (path / f"{where}.log").read_text().splitlines()
            print("Knocks at a closed address since before the start, from the", where, sum(line.startswith("tried") for line in lines),
                  "open", lines.count("OPEN"))
            judge.nothing_before_the_rules(sum(line.startswith("tried") for line in lines), lines.count("OPEN"))
    turned_away = went(traffic, "no", f"{lab.NETWORK}{lab.PROVIDERS['chatgpt.com']}")
    print("The firewall turned such knocks away from", sorted(turned_away))
    assert turned_away == {"the host", "a container"}
    assert wall.standing(), "The rules do not stand after the start"
    relays = follow.settled(lambda: RELAY in follow.members(RELAYS), ROUND)
    print("Relays known again", "never" if relays is None else f"{relays} seconds after the knocks ended")
    assert relays is not None
    mail.wait("rebooted", seconds=200)
    pool.by_hand()
    pool.start()
    assert pool.token > token
    locked.turn_again(pool, cluster, 120)
    with answering(RELAY):
        judge.relay(*relay_open(pool.ids()["engine"], "after the cold start"), wanted=True)
    locked.providers_check("after the cold start")
    print("The pool came up after the cold start")


def six_container(image):
    """The pool's containers have no IPv6. A site's other containers may, and Docker forwards for them."""
    run("docker", "network", "create", "--ipv6", "--subnet", "2001:db8:78::/64", "six")

    def connects():
        ask = f"import socket; socket.create_connection(('{lab.PUBLIC_SIX}', 443), 5)"
        return subprocess.run(["docker", "run", "--rm", "--pull", "never", "--network", "six", "--entrypoint", "python3", image, "-IBSc", ask],
                              capture_output=True, timeout=60, check=False).returncode == 0

    rule = ("DOCKER-USER", "-j", "RETURN")
    try:
        with locked.public_six():
            closed = connects()
            lab.inside("poolhost", "ip6tables", "--wait", "-I", *rule)
            try:
                without = connects()
            finally:
                lab.inside("poolhost", "ip6tables", "--wait", "-D", *rule)
        print("A container with IPv6 gets out:", closed, "and without these rules:", without)
        assert without and not closed
    finally:
        subprocess.run(["docker", "network", "rm", "six"], capture_output=True, check=False)


def six(pool, cluster, mail, traffic):
    lab.six_up()
    # Here every made-up name has an IPv6 address too.
    pool.recover()
    locked.turn_again(pool, cluster)
    ask = f"import socket; socket.create_connection(('{lab.PUBLIC_SIX}', 443), 5)"
    with locked.public_six():
        # Somebody listens there, so a refusal is the firewall's.
        lab.inside("lab", "python3", "-IBSc", ask)
        lines = locked.six_check("with this firewall")
    judge.six_closed(lines)
    assert test_message(mail, "on a host with IPv6")
    traffic.look()
    tried = {row["target"] for row in traffic.packets() if row["verdict"] == "six"}
    print("Addresses tried over IPv6", sorted(tried))
    # The guide's own check is the only one that names an IPv6 address.
    assert all("2606" in address for address in tried)


def own_domains(text):
    """The search domains of a resolv.conf. Pure."""
    return [word.rstrip(".") for line in text.splitlines() if line.split()[:1] == ["search"] for word in line.split()[1:] if word != "."]


def nobodys(name, domains):
    """Whether the guide's timer explains this name: one that it asks for, or the same with exactly this machine's own search domain behind it,
    which the machine's resolver adds when a name isn't found. Pure."""
    return name in ASKED_BY_THE_TIMER or any(name == f"{asked}.{domain}" for asked in ASKED_BY_THE_TIMER for domain in domains)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures, found = [], []
    domains = own_domains(open("/etc/resolv.conf", encoding="utf-8").read())
    print("This machine's own search domains, by its resolv.conf", domains or "none", flush=True)
    wall = follow.Following()
    # The guide's script waits for the first relay's name. Nobody answers at that one's address.
    lab.MORE_NAMES[:] = [f"--address=/{RELAY_NAME}/{RELAY}", f"--address=/derp1-all.tailscale.com/{lab.NETWORK}48", "--local=/tailscale.com/",
                         f"--address=/1password.com/{lab.address('1password')}", "--local=/1passwordservices.com/"]
    lab.answer_names(keep=HOUR)
    wall.install()
    assert wall.standing()
    traffic = lab.Traffic((follow.LOG, "127.0.0.1"))
    print("Firewall that follows names. Docker", run("docker", "version", "--format", "{{.Server.Version}}"),
          lab.run("dnsmasq", "--version").splitlines()[0], lab.run("ipset", "--version").splitlines()[0], "kernel", os.uname().release)

    def phase(title):
        blocked, asked = traffic.report(title)
        found.extend((title, "blocked", key) for key in blocked)
        found.extend((title, "name", name) for name in asked if not nobodys(name, domains))
        traffic.start()

    try:
        with locked.watching(traffic), locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
            # What a person can look at to see that it works.
            print("ipset list pool-names, after the first pull", follow.members(follow.SET))
            phase("while installing: pull, database, files")
            mail = reader(pool, "private-" + secrets.token_hex(12))
            locked.first(pool)
            pool.stop()
            phase("first start to planned stop")
            with pool.step(failures, "starts, serves and raises its alarm"):
                pool.start()
                started = time.time_ns() // 1_000_000
                locked.turn_again(pool, cluster)
                assert shell(guide.CONSOLE, name="console", timeout=180).returncode == 0
                sampling.verify_history(host, pool.release, pool.task, lambda at: database.check_routes(pool.task, at), since=started)
                locked.replaced(pool, cluster, mail)
                locked.turn_again(pool, cluster)
                phase("serving, a replacement and its message")
                with case(failures, "every lookup goes through the host"):
                    lookups(pool, candidate.images)
                with case(failures, "what isn't listed stays closed"):
                    locked.made_up_only(pool.ids()["engine"])
                    locked.providers_check("with a firewall that follows names")
                    closed_by_address(pool)
            with pool.step(failures, "listed services move"):
                pool.recover()
                traffic.start()
                moves(pool, cluster, mail, traffic)
            lab.answer_names(keep=HOUR)
            with pool.step(failures, "a provider shares an address with a listed name"):
                pool.recover()
                shared(pool)
            lab.answer_names(keep=HOUR)
            with pool.step(failures, "the name server is killed"):
                pool.recover()
                crash(pool, cluster, mail)
            with pool.step(failures, "the name server stays away"):
                pool.recover()
                stopped(pool, cluster, mail)
            traffic.start()
            with pool.step(failures, "the lines for Tailscale"):
                pool.recover()
                tailscale_lines(pool, cluster, traffic)
            traffic.start()
            with pool.step(failures, "cold start of the whole host"):
                pool.recover()
                cold_start(wall, pool, cluster, mail, candidate.images, traffic)
            traffic.report("of the cold start, with somebody knocking on purpose")
            traffic.start()
            with pool.step(failures, "a host with IPv6"):
                six(pool, cluster, mail, traffic)
            with case(failures, "a container with IPv6"):
                six_container(candidate.images["engine"])
            phase("a host with IPv6") if "a host with IPv6" not in failures else None
            if pool.child.poll() is None:
                pool.stop()
        with case(failures, "the guide's way back"):
            provider = f"{lab.NETWORK}{lab.PROVIDERS['chatgpt.com']}"
            ask = f"import socket; socket.create_connection(('{provider}', 443), 3)"

            def open_from():
                container = subprocess.run(["docker", "run", "--rm", "--pull", "never", "--network", "bridge", "--entrypoint", "python3",
                                            candidate.images["engine"], "-IBSc", ask], capture_output=True, timeout=60, check=False)
                return [reaches("host", provider), container.returncode == 0]

            before = open_from()
            wall.take_back()
            after = open_from()
            print("An address that isn't listed, from the host and from a container: open before", before, "and after the way back", after)
            judge.way_back(before, after)
    finally:
        console_browser.remove()
        if sys.exception():
            print("The rules stand", wall.standing_quietly(), "units", {unit: follow.Following.up(unit) for unit in
                                                                         ("pool-firewall", "pool-names", "docker")})
    print("RESULT: everything outside the guide's list")
    for row in found:
        print("  ", *row)
    if not found:
        print("   nothing")
    with case(failures, "nothing outside the guide's list"):
        judge.outside_the_list(found)
    finish(failures)
