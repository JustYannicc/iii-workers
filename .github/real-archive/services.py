"""The made-up control server, exits, address page and provider, all inside the lab's namespaces."""
import json
import shutil
import signal
import time
from pathlib import Path

from lab import ADDRESS, CONTROL, EXITS, PROVIDER, WIREGUARD, inside, run

HERE = Path(__file__).resolve().parent
POLICY = {
    "tagOwners": {"tag:exit": ["pool@"], "tag:pool": ["pool@"]},
    "autoApprovers": {"exitNode": ["tag:exit"]},
    # What the guide asks of the network lead: the pool's tag may use exit nodes, and nothing else.
    "acls": [{"action": "accept", "src": ["tag:pool"], "dst": ["autogroup:internet:*"]}],
}


def leaf(folder, name, authority, *others):
    """A certificate for one made-up host, from the given throwaway authority."""
    key, request, cert, ext = (folder / f"{name}.{kind}" for kind in ("key", "csr", "crt", "ext"))
    ext.write_text(f"subjectAltName={','.join('DNS:' + one for one in (name, *others))}\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n")
    run("openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
        "-subj", "/CN=" + name, "-keyout", key, "-out", request)
    run("openssl", "x509", "-req", "-in", request, "-CA", authority / "ca.crt", "-CAkey", authority / "ca.key",
        "-CAcreateserial", "-days", "2", "-sha256", "-extfile", ext, "-out", cert)
    return cert, key


class Control:
    """Headscale under Tailscale's own name. The worker and tailscaled are told nothing about it."""

    def __init__(self, lab, binary, ca):
        self.lab, self.binary, self.ca = lab, binary, ca
        self.folder = lab.work / "control"
        self.folder.mkdir(mode=0o700)
        cert, key = leaf(self.folder, "controlplane.tailscale.com", ca)
        (self.folder / "policy.json").write_text(json.dumps(POLICY))
        self.config = self.folder / "config.yaml"
        # JSON is YAML. No other relay and no public name server is offered to any node.
        self.config.write_text(json.dumps({
            "server_url": "https://controlplane.tailscale.com", "listen_addr": CONTROL + ":443",
            "metrics_listen_addr": "127.0.0.1:9090", "grpc_listen_addr": "127.0.0.1:50443",
            "tls_cert_path": str(cert), "tls_key_path": str(key),
            "noise": {"private_key_path": str(self.folder / "noise.key")},
            # check-public: allow-next-line the ranges every Tailscale network uses, from its public documentation
            "prefixes": {"v4": "100.64.0.0/10", "v6": "fd7a:115c:a1e0::/48", "allocation": "sequential"},
            "derp": {"server": {"enabled": True, "region_id": 999, "region_code": "lab", "region_name": "Lab",
                                "verify_clients": True, "stun_listen_addr": CONTROL + ":3478",
                                "private_key_path": str(self.folder / "derp.key"),
                                "automatically_add_embedded_derp_region": True, "ipv4": CONTROL},
                     "urls": [], "paths": [], "auto_update_enabled": False},
            "disable_check_updates": True,
            "database": {"type": "sqlite", "sqlite": {"path": str(self.folder / "db.sqlite")}},
            "log": {"level": "info", "format": "text"},
            "policy": {"mode": "file", "path": str(self.folder / "policy.json")},
            "dns": {"magic_dns": True, "base_domain": "lab.test", "override_local_dns": False,
                    "nameservers": {"global": [], "split": {}}, "search_domains": [], "extra_records": []},
            "unix_socket": str(self.folder / "headscale.sock"), "unix_socket_permission": "0700",
            "logtail": {"enabled": False},
        }))
        lab.start("control", binary, "serve", "-c", self.config, namespace="site")
        for _ in range(100):
            if (self.folder / "headscale.sock").exists():
                break
            time.sleep(0.2)
        self.call("users", "create", "pool")

    def call(self, *args):
        return inside("site", self.binary, "-c", self.config, *args)

    def key(self, tag):
        made = json.loads(self.call("preauthkeys", "create", "--user", "1", "--expiration", "2h",
                                    "--tags", tag, "--output", "json"))
        return made["key"]

    def lookups(self, allowed=True):
        """Let the pool's tag use the exits for names and https, or for https alone."""
        ports = "*" if allowed else "443"
        rules = {**POLICY, "acls": [{**POLICY["acls"][0], "dst": ["autogroup:internet:" + ports]}]}
        (self.folder / "policy.json").write_text(json.dumps(rules))
        self.lab.children["control"].send_signal(signal.SIGHUP)
        time.sleep(5)

    def flow_logs(self, wanted):
        """Whether the network asks the pool's machine for logs, as a company's network flow logs do."""
        asked = {"nodeAttrs": [{"target": ["tag:pool"], "attr": ["https://tailscale.com/cap/data-plane-audit-logs"]}]}
        (self.folder / "policy.json").write_text(json.dumps({**POLICY, **(asked if wanted else {})}))
        self.lab.children["control"].send_signal(signal.SIGHUP)

    def nodes(self):
        return json.loads(self.call("nodes", "list", "--output", "json")) or []


class Exit:
    """An office's exit machine: the released tailscaled, with its own address and nothing else."""

    def __init__(self, lab, name, base, ca):
        self.lab, self.name, self.base = lab, name, base
        self.namespace, self.address = EXITS[name]
        self.state = lab.work / name
        self.state.mkdir(mode=0o700)
        self.socket = self.state / "tailscaled.sock"
        self.env = {"SSL_CERT_FILE": str(ca / "ca.crt"), "TS_NO_LOGS_NO_SUPPORT": "true"}

    def up(self):
        self.lab.start(self.name, self.base / "tailscaled", "--tun=userspace-networking", "--statedir=" + str(self.state),
                       "--socket=" + str(self.socket), f"--port={WIREGUARD}", namespace=self.namespace, env=self.env)
        for _ in range(100):
            if self.socket.exists():
                return
            time.sleep(0.1)
        raise TimeoutError("An exit's program never started")

    def tailscale(self, *args, **kwargs):
        return inside(self.namespace, self.base / "tailscale", "--socket=" + str(self.socket), *args, **kwargs)

    def join(self, control):
        self.up()
        self.tailscale("up", "--auth-key=" + control.key("tag:exit"), "--hostname=" + self.name,
                       "--advertise-exit-node", "--accept-dns=false", "--timeout=60s")

    def die(self):
        self.lab.stop(self.name, signal.SIGKILL)
        self.socket.unlink(missing_ok=True)


class Site:
    """The address page and the provider. Files in `state` steer them, one line per connection is their evidence."""

    def __init__(self, lab, usage, state, address_authority, page):
        self.state = state
        self.log = lab.work / "connections.jsonl"
        self.log.touch()
        folder = lab.work / "site"
        folder.mkdir(mode=0o700)
        cert, key = leaf(folder, page, address_authority, "address.site.example", "api.ipify.org")
        text = usage.read_text()
        for old, new in (
            ('const state = "/run/pool/state";', "const state = process.env.LAB_STATE;"),
            # The rehearsal's provider sits behind its own SOCKS listener. This one is a machine of its own.
            ('usage.emit("connection", socket);', "socket.destroy();"),
            ('}).listen(port, "127.0.0.1");', "});\n  return usage;"),
            ('          response.writeHead(200, { "content-type": "text/event-stream" });\n',
             (HERE / "slow-answer.mjs.in").read_text()),
        ):
            assert text.count(old) == 1, ("The rehearsal's provider changed", old)
            text = text.replace(old, new)
        (folder / "usage.mjs").write_text(text)
        # A template: it is complete only beside the provider written above.
        shutil.copyfile(HERE / "site.mjs.in", folder / "site.mjs")
        lab.start("site", shutil.which("node"), folder / "site.mjs", namespace="site", env={
            "LAB_STATE": str(state), "LAB_LOG": str(self.log), "LAB_ADDRESS": ADDRESS, "LAB_PROVIDER": PROVIDER,
            "LAB_CERT": str(cert), "LAB_KEY": str(key)})
        for _ in range(100):
            if any(row["what"] == "listening" for row in self.rows()):
                return
            time.sleep(0.1)
        raise TimeoutError("The made-up site never listened")

    def rows(self, what=None, since=0.0):
        rows = [json.loads(line) for line in self.log.read_text().splitlines()]
        return [row for row in rows if (what is None or row["what"] == what) and row["at"] >= since]

    def switch(self, name, on):
        path = self.state / name
        path.touch(mode=0o644) if on else path.unlink(missing_ok=True)
