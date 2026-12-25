"""Use the published provisioning port as a directory connector on the host would."""
from http.client import HTTPConnection
import json
import secrets
import subprocess
import sys
from urllib.parse import quote

import gateway_cases
import host_observer
import inside
import inside_calls
import inside_replacements
import observe

PORT = 18372
PUBLISHED = {"39872/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(PORT)}]}
CORE = "urn:ietf:params:scim:schemas:core:2.0:"
PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
REFUSED = {"schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"]}
# The issuer signs in this person. The policy maps the first group to a team and the second to administrators.
PERSON, TEAM, ADMINS = "proof-member", "pool-team-proof", "pool-admins"
ELSEWHERE = (("GET", "/"), ("GET", "/scim/v2"), ("GET", "/scim/v2/Other"), ("GET", "/internal/keys"),
             ("GET", "/internal/ready"), ("POST", "/internal/verify"), ("POST", "/internal/keys/revoke"),
             ("POST", "/access/v1/device/start"), ("POST", "/access/v1/keys/issue"))


class Connector:
    def __init__(self, host):
        self.bearer = json.loads((host / "route-probe/input.json").read_bytes())["scim"]

    def send(self, method, path, body=None, *, bearer=True):
        token = self.bearer if bearer is True else bearer
        headers = {"content-type": "application/scim+json", **({"authorization": "Bearer " + token} if token else {})}
        connection = HTTPConnection("127.0.0.1", PORT, timeout=15)
        try:
            connection.request(method, path, None if body is None else json.dumps(body), headers)
            reply = connection.getresponse()
            data = reply.read(131072)
            return reply.status, json.loads(data) if data else None
        finally:
            connection.close()

    def expect(self, status, *request):
        found, body = self.send(*request)
        assert found == status
        return body

    def find(self, resource, external):
        body = self.expect(200, "GET", f"/scim/v2/{resource}?filter=" + quote(f'externalId eq "{external}"'))
        assert body["totalResults"] in (0, 1)
        return body["Resources"][0] if body["Resources"] else None

    def change(self, resource, row, *operations):
        return self.expect(200, "PATCH", f"/scim/v2/{resource}/{row['id']}",
                           {"schemas": [PATCH], "Operations": list(operations)})

    def active(self, person, value):
        assert self.change("Users", person, {"op": "replace", "path": "active", "value": value})["active"] is value

    def boundaries(self):
        for bearer in (None, secrets.token_urlsafe(32), "short"):
            for method, path in (("GET", "/scim/v2/Users"), ("POST", "/scim/v2/Users"), *ELSEWHERE):
                assert self.send(method, path, bearer=bearer) == (401, {**REFUSED, "status": "401"})
        for method, path in ELSEWHERE:
            assert self.send(method, path) == (404, {**REFUSED, "status": "404"})
        print("Provisioning port: 401 without the bearer whatever the path, 404 outside Users and Groups")

    def populate(self):
        """Create the person and their groups anew, then change each."""
        for resource, external in (("Users", PERSON), ("Groups", TEAM), ("Groups", ADMINS)):
            old = self.find(resource, external)
            if old:
                self.expect(204, "DELETE", f"/scim/v2/{resource}/{old['id']}")
                assert self.find(resource, external) is None
        person = {"schemas": [CORE + "User"], "externalId": PERSON, "userName": "proof-new", "active": True}
        created = self.expect(201, "POST", "/scim/v2/Users", person)
        renamed = self.expect(200, "PUT", f"/scim/v2/Users/{created['id']}", {**person, "userName": "proof-renamed"})
        assert renamed["id"] == created["id"] and renamed["userName"] == "proof-renamed"
        for external in (TEAM, ADMINS):
            group = self.expect(201, "POST", "/scim/v2/Groups",
                                {"schemas": [CORE + "Group"], "externalId": external, "displayName": external + "-new"})
            self.change("Groups", group, {"op": "add", "path": "members", "value": [{"value": created["id"]}]},
                        {"op": "replace", "path": "displayName", "value": external + "-renamed"})
            read = self.expect(200, "GET", f"/scim/v2/Groups/{group['id']}")
            assert read["displayName"] == external + "-renamed"
            assert [row["value"] for row in read["members"]] == [created["id"]]
        print("Provisioning port: a person, their team and administrator group created and changed")
        return created


def ports(project, expected):
    """The exact published ports, and what a process on the host can open."""
    engine = observe.processes(project)["engine"]
    assert (engine["HostConfig"]["PortBindings"] or {}) == expected
    assert {key: rows for key, rows in engine["NetworkSettings"]["Ports"].items() if rows} == expected
    opened = "39872/tcp" in expected
    assert inside.reachable("127.0.0.1", PORT) is opened
    assert not inside.reachable("127.0.0.1", 39872)
    for network in engine["NetworkSettings"]["Networks"].values():
        assert network["IPAddress"]
        assert inside.reachable(network["IPAddress"], 39872) is opened
        for address in ("127.0.0.1", network["IPAddress"]):
            assert not inside.reachable(address, 39871)
    print("Published ports", sorted(expected), "and Access's private port closed to the host")


def leaver(host, cluster, connector):
    """A person provisioned through the port works, and loses their key when deactivated there."""
    person = connector.populate()
    key = inside_calls.signed_in_key(host)
    inside_calls.model_turn(host, cluster, key)
    state = host / "engine/state"
    turns = gateway_cases.quota(cluster, state)[0]

    def refused():
        status, _, _ = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
        assert status == 401

    connector.active(person, False)
    refused()
    connector.active(person, True)
    refused()
    assert gateway_cases.quota(cluster, state)[0] == turns
    print("Deactivated through the port: the key is refused before any turn, and stays refused after a return")


def combined(host, tasks, release, previous, cluster, supervise, wait_ready, connector):
    reader = host_observer.HostObserver(release)
    task = tasks / "provisioning"
    published = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}],
                 "39875/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18375"}], **PUBLISHED}

    def serve(task, project, token):
        assert inside.wait_front(child, token)["available"]
        return inside_calls.exercise(host, cluster)

    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, console=True, provisioning=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside.private_only(project, child, token, console=True, provisioning=True)
        for replaced in (False, True):
            if replaced:
                inside_replacements.active_generation(reader, task, project, token, 0, serve)
                task, project, token = inside_replacements.replacement(
                    child, reader, cluster, task, project, token, 0, 81, serve)
            ports(project, published)
            connector.boundaries()
            leaver(host, cluster, connector)
        print("The replaced pool answers at the same address with the same bearer")


def alone(host, tasks, candidate, supervise, wait_ready, connector, check):
    task = tasks / "provisioning-alone"
    with supervise(host, candidate.directory, task, "--sampling-inputs", provisioning=True) as (child, log):
        project, _ = wait_ready(child, task, log)
        observe.verify(project, candidate.images, task, 2, host / "engine", True, published=PUBLISHED)
        ports(project, PUBLISHED)
        connector.boundaries()
        person = connector.populate()
        check(project, candidate.images)
        connector.active(person, False)
        try:
            check(project, candidate.images)
        except subprocess.CalledProcessError as error:
            assert error.returncode == 4
            print("Six services alone: the deactivated person cannot sign in")
        else:
            raise AssertionError("A deactivated person signed in")
        connector.active(person, True)
        check(project, candidate.images)


def closed(host, tasks, name, release, supervise, wait_ready):
    task = tasks / name
    with supervise(host, release, task, "--sampling-inputs") as (child, log):
        project, _ = wait_ready(child, task, log)
        ports(project, {})


def option_known(release):
    result = subprocess.run([sys.executable, "-IBS", "managed/installed.py", "start", "--help"], cwd=release,
                            capture_output=True, text=True, timeout=30, check=True)
    return "--provisioning" in result.stdout


def exercise(host, tasks, candidate, previous, cluster, supervise, wait_ready, rollback, check):
    connector = Connector(host)
    combined(host, tasks, candidate.directory, previous, cluster, supervise, wait_ready, connector)
    alone(host, tasks, candidate, supervise, wait_ready, connector, check)
    # The option belongs to one start.
    closed(host, tasks, "without-provisioning", candidate.directory, supervise, wait_ready)
    earlier = rollback().directory
    closed(host, tasks, "earlier-release", earlier, supervise, wait_ready)
    print("Without the option, and in the earlier release, nothing is published")
    # Only a pair around the change itself proves a rollback to a release without the option.
    print("The earlier release knows the option:", option_known(earlier))
