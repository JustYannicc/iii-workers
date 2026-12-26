"""People with the real pools command, one address for the whole life of the pool, and one sign-in every 11 seconds."""
import json
from pathlib import Path
import ssl
import subprocess
import threading
import time

import gateway_cases
import inside_calls
import inside_provisioning
from gateway_wire import Front, LocalServer

HERE = Path(__file__).resolve().parent
# The members' address. A new host gets the old one, as the guide says.
PORT = 18443
ORIGIN = f"https://127.0.0.1:{PORT}"
ADMINISTRATOR = inside_provisioning.PERSON
_last = [0.0]


def paced():
    """Access allows six sign-ins a minute."""
    time.sleep(max(0, _last[0] + 11 - time.monotonic()))
    _last[0] = time.monotonic()


class Address:
    def __init__(self, host):
        self.issuer = json.loads((host / "issuer-config.json").read_bytes())
        self.subject = Path(str(host / "issuer-config.json") + ".subject")
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(self.issuer["cert"], self.issuer["tlsKey"])
        self.tls = tls

    def pools(self, home, args, *, stored=None, slot=None, subject=ADMINISTRATOR):
        self.subject.write_text(subject)
        with LocalServer(("127.0.0.1", PORT), Front) as server:
            server.error = None
            server.forward = inside_calls.request
            server.socket = self.tls.wrap_socket(server.socket, server_side=True)
            worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            worker.start()
            try:
                data = {"home": str(home), "issuer": self.issuer["origin"], "args": args, "stored": stored, "slot": slot}
                result = subprocess.run(["node", HERE / "pools-cli.mjs"], input=json.dumps(data).encode(),
                                        capture_output=True, timeout=200)
            finally:
                server.shutdown()
                worker.join(timeout=5)
            if server.error:
                raise server.error
        assert result.returncode == 0, "The pools command failed in a way it does not name"
        return json.loads(result.stdout)


class Person:
    """One person's Mac: a keychain that outlives the pool's machine."""

    def __init__(self, address, root, subject):
        self.address, self.subject = address, subject
        self.home = root / ("home-" + subject)
        self.home.mkdir(mode=0o700)
        self.stored = None

    def run(self, *args):
        reply = self.address.pools(self.home, list(args), stored=self.stored, subject=self.subject)
        self.stored = reply["stored"]
        return reply

    def login(self):
        paced()
        self.stored = None
        reply = self.run("login", "--url", ORIGIN)
        return reply["error"] is None and self.stored is not None

    def key(self, *, static=False):
        """A new key from the saved session, or None when the pool refuses."""
        return self.run("key", *(["--static"] if static else []), "--url", ORIGIN)["key"]

    def logout(self):
        reply = self.run("logout")
        assert reply["told"] == ["Session and keys revoked."]


def models(key):
    """Whether a key counts, without any account: 200 or 401."""
    status, _, _ = inside_calls.request("/v1/models", headers=gateway_cases.headers(key))
    assert status in (200, 401)
    return status


def turn(key):
    return inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))[0]


class Administrator:
    def __init__(self, address, root):
        self.address, self.home = address, root / "home-administrator"
        self.home.mkdir(mode=0o700)

    def _run(self, *args, slot=None):
        paced()
        reply = self.address.pools(self.home, [*args, "--url", ORIGIN], slot=slot)
        assert reply["error"] is None, "An administrator's command was refused"
        return reply["told"][-1]

    def status(self, slot):
        said = self._run("admin", "status", slot)
        for word, text in (("admin_disconnected", "Account disconnected by an administrator."),
                           *((name, f"Account {name}.") for name in
                             ("connected", "disconnected", "disconnecting", "pending", "uncertain"))):
            if said.startswith(text):
                return word
        raise AssertionError("Unknown status")

    def disconnect(self, slot):
        assert self._run("admin", "disconnect", slot).startswith("Account disconnected. Routing has stopped")

    def sign_in(self, slot):
        said = self._run("sign-in", slot, slot=slot)
        assert said.startswith(("Account connected.", "Sign-in stored."))
        for reads in range(1, 8):
            if self.status(slot) == "connected":
                print("Signed in", slot, "and connected at read", reads)
                return
        raise AssertionError("The new sign-in was never confirmed")


def join(connector, external):
    """What Okta sends when somebody joins."""
    person = connector.expect(201, "POST", "/scim/v2/Users", {
        "schemas": [inside_provisioning.CORE + "User"], "externalId": external, "userName": external, "active": True})
    team = connector.find("Groups", inside_provisioning.TEAM)
    connector.change("Groups", team, {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    return person["id"]


def push(connector, ids):
    """Okta's "Push now": the whole member list of the group replaces the pool's."""
    team = connector.find("Groups", inside_provisioning.TEAM)
    status, _ = connector.send("PUT", f"/scim/v2/Groups/{team['id']}", {
        "schemas": [inside_provisioning.CORE + "Group"], "externalId": team["externalId"],
        "displayName": team["displayName"], "members": [{"value": ident} for ident in ids]})
    return status


def listed(connector):
    """Everybody the pool lets in, as the host can read them."""
    found = connector.expect(200, "GET", "/scim/v2/Users?count=200")
    assert found["totalResults"] == len(found["Resources"])
    return {row["externalId"]: row["id"] for row in found["Resources"] if row["active"]}


def active(connector, external, value):
    connector.active(connector.find("Users", external), value)
